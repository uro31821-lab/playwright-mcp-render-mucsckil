import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {credential, checkProfile, digest, localSettings, MAX_PDF, pdfText, reserve, validJob} from './local.mjs';
import {checkPdfReader, readPdf} from './pdf-reader.mjs';
import {executeOnNotebook, verifyOwnerPages} from './session.mjs';

const require=createRequire(import.meta.url);
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const publicReasons=new Set(['owner_profile_not_initialized','credential_unavailable','credential_origin_mismatch',
  'notebook_not_configured','original_digest_unverified','original_text_unavailable','existing_source_identity_unverified',
  'owner_account_unverified','sharing_unverified','private_owner_unverified','notebook_title_unverified','credential_protection_unavailable',
  'source_citation_unverified','owner_page_unverified','invalid_settings','invalid_station_origin','duplicate_job','server_unauthorized',
  'profile_busy','worker_response_unavailable','pdf_reader_unavailable']);
const safeReason=error=>publicReasons.has(error?.message)?error.message:'verification_incomplete';

async function boundedJson(response, limit) {
  const reader=response.body?.getReader();
  if (!reader) throw Error('worker_response_unavailable');
  let size=0;
  const chunks=[];
  try {
    while (true) {
      const {done,value}=await reader.read();
      if (done) break;
      size+=value.byteLength;
      if (size>limit) {await reader.cancel();throw Error('worker_response_unavailable');}
      chunks.push(Buffer.from(value));
    }
    const body=Buffer.concat(chunks);
    try {return JSON.parse(body.toString('utf8'));} finally {body.fill(0);}
  } finally {reader.releaseLock();for (const chunk of chunks) chunk.fill(0);}
}

export function transport(settings, token, http=fetch) {
  const endpoint=settings.stationOrigin+'/station/notebooklm/worker';
  return async payload=>{
    const response=await http(endpoint,{method:'POST',redirect:'error',credentials:'omit',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
      body:JSON.stringify(payload),signal:AbortSignal.timeout(45000)});
    if (!response.ok || response.redirected || !response.headers.get('content-type')?.includes('application/json')) {
      await response.body?.cancel();
      throw Error(response.status===401?'server_unauthorized':'worker_response_unavailable');
    }
    return boundedJson(response,payload.operation==='claim'?Math.ceil(MAX_PDF/3)*4+32768:32768);
  };
}

export async function runOne({settings, post, ready, run, extract=pdfText, claim=reserve}) {
  // Only an authenticated, owner-verified session advertises readiness.
  await ready();
  const job=await post({operation:'claim'});
  if (job?.status==='idle') return {status:'idle'};
  if (job?.status!=='claimed' || !uuid.test(job.jobId) || !/^[a-f0-9]{64}$/.test(job.lease)) throw Error('worker_response_unavailable');
  let bytes, outcome={outcome:'unverified'}, reason;
  try {
    bytes=validJob(job,settings);
    delete job.pdfBase64;
    const original=await extract(bytes,settings.pdfTextExecutable);
    if (!original?.trim()) throw Error('original_text_unavailable');
    if (!claim(settings.dir,job.jobId)) throw Error('duplicate_job');
    outcome=await run(job,bytes,original);
  } catch (error) {reason=safeReason(error);}
  finally {bytes?.fill(0);delete job.pdfBase64;}
  const receipt={operation:'complete',jobId:job.jobId,lease:job.lease,...outcome};
  let response;
  try {response=await post(receipt);}
  catch {response=await post(receipt);} // Same receipt, never repeat browser actions.
  if (response?.status!==outcome.outcome) throw Error('worker_response_unavailable');
  return {status:response.status,...(reason?{reason}:{})};
}

async function openPages(settings) {
  checkProfile(settings);
  const {chromium}=require('playwright');
  let context;
  try {context=await chromium.launchPersistentContext(settings.profile,{headless:false,acceptDownloads:false,
    ...(settings.browserChannel?{channel:settings.browserChannel}:{})});}
  catch(error) {
    if (/ProcessSingleton|profile.*in use|existing browser session|directory is already in use/i.test(error.message)) throw Error('profile_busy');
    throw error;
  }
  try {
    const [notebook,gemini]=await Promise.all([context.newPage(),context.newPage()]);
    for (const tab of [notebook,gemini]) tab.setDefaultTimeout(10000);
    const geminiUrl='https://gemini.google.com'+(settings.accountSlot==null?'':'/u/'+settings.accountSlot)+'/app';
    await Promise.all([notebook.goto(settings.notebookUrl,{waitUntil:'domcontentloaded',timeout:30000}),
      gemini.goto(geminiUrl,{waitUntil:'domcontentloaded',timeout:30000})]);
    return {context,notebook,gemini};
  } catch(error) {await context.close();throw error;}
}

export async function main(command,path) {
  if (!['--enroll','--check','--once','--watch'].includes(command)) throw Error('invalid_settings');
  const settings=localSettings(path);
  if (command==='--enroll') return {status:'credential_enrolled',sha256:digest(credential(settings,true))};
  checkPdfReader(settings);
  const post=command==='--check'?null:transport(settings,credential(settings));
  const {context,notebook,gemini}=await openPages(settings);
  try {
    const ready=()=>verifyOwnerPages(notebook,gemini,settings);
    if (command==='--check') {await ready();return {status:'private_owner_verified',readerReady:true};}
    const run=(job,bytes,text)=>executeOnNotebook(notebook,gemini,settings,job,bytes,text);
    do {
      const result=await runOne({settings,post,ready,run,extract:bytes=>readPdf(bytes,settings)});
      if (command==='--once') return result;
      if (result.status!=='idle') console.log(JSON.stringify(result));
      await pause(20000);
    } while (!context.browser() || context.browser().isConnected());
    return {status:'browser_closed'};
  } finally {await context.close();}
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length!==4) throw Error('invalid_settings');
    const status=await main(process.argv[2],process.argv[3]);
    console.log(JSON.stringify(status));
    if (status.status==='unverified') process.exitCode=2;
  } catch(error) {console.error(JSON.stringify({status:'worker_unavailable',reason:safeReason(error)}));process.exitCode=1;}
}
