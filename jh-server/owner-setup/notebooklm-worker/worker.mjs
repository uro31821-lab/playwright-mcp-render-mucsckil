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
  'google_account_selection_required','google_sign_in_required','notebook_home','other_provider_page',
  'profile_busy','worker_response_unavailable','pdf_reader_unavailable','unsafe_worker_state',
  'worker_probe_rejected','worker_probe_unverified']);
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
      if(response.status===401)throw Error('server_unauthorized');
      if(payload.operation==='probe'&&response.status>=400&&response.status<500&&
        ![408,429].includes(response.status))throw Error('worker_probe_rejected');
      throw Error('worker_response_unavailable');
    }
    return boundedJson(response,payload.operation==='claim'?Math.ceil(MAX_PDF/3)*4+32768:32768);
  };
}

// This operation is safe to repeat: it cannot claim work. Do not confuse
// the result with a verified Google account, notebook, or worker readiness.
export async function probeServer(post) {
  let value;
  try {value=await post({operation:'probe'});}
  catch(error){
    if(['server_unauthorized','worker_probe_rejected'].includes(error?.message))throw error;
    throw Error('worker_response_unavailable');
  }
  if(!value||Object.keys(value).length!==3||value.status!=='server_reachable'||
    value.readOnly!==true||value.startsNewWork!==false)throw Error('worker_probe_unverified');
  return {status:'server_reachable',readOnly:true,startsNewWork:false};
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

async function openPages(settings,background=false) {
  checkProfile(settings);
  const {chromium}=require('playwright');
  let context;
  try {context=await chromium.launchPersistentContext(settings.profile,{headless:background,acceptDownloads:false,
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

// A readiness observation can cover one idle poll. Never keep the browser profile
// open between polls; every actual job reopens the profile and rechecks both owners.
export function watchPoll(settings,post,visit,{now=Date.now,delay=pause,extract=bytes=>readPdf(bytes,settings)}={}) {
  let observed=-Infinity;
  return async ()=>{
    // Recover only before any claim has been sent. Once a claim or receipt
    // becomes uncertain, retain the old stop/identical-receipt retry boundary.
    try {await probeServer(post);}
    catch(error){
      observed=-Infinity;
      if(error.message!=='worker_response_unavailable')throw error;
      return {status:'server_waiting',reason:'worker_response_unavailable'};
    }
    const ready=async()=>{
      if (now()-observed>=40000 || now()<observed) {
        await visit((notebook,gemini)=>verifyOwnerPages(notebook,gemini,settings));
        observed=now();
      }
    };
    const run=async(job,bytes,text)=>{
      for (let attempt=0; ;attempt++) {
        try {
          return await visit((notebook,gemini)=>executeOnNotebook(notebook,gemini,settings,job,bytes,text));
        } catch(error) {
          // Only launchPersistentContext's explicit pre-launch profile ownership error
          // is eligible. No action inside NotebookLM is retried.
          if (error.message!=='profile_busy' || attempt>=5) throw error;
          await delay(20000);
        }
      }
    };
    try {return await runOne({settings,post,ready,run,extract});}
    catch(error) {
      if (error.message!=='profile_busy') throw error;
      observed=-Infinity;
      return {status:'profile_busy'};
    }
  };
}

async function visitPages(settings,background,use) {
  const {context,notebook,gemini}=await openPages(settings,background);
  try {return await use(notebook,gemini);}
  finally {await context.close();}
}

export async function main(command,path) {
  if (!['--enroll','--check','--once','--watch','--probe'].includes(command)) throw Error('invalid_settings');
  const settings=localSettings(path,{createState:command!=='--probe'});
  if (command==='--enroll') return {status:'credential_enrolled',sha256:digest(credential(settings,true))};
  if (command==='--probe')return probeServer(transport(settings,credential(settings)));
  checkPdfReader(settings);
  if (command==='--check') return visitPages(settings,false,async(notebook,gemini)=>{
    await verifyOwnerPages(notebook,gemini,settings);
    return {status:'private_owner_verified',readerReady:true};
  });
  const post=transport(settings,credential(settings));
  if (command==='--once') return visitPages(settings,false,(notebook,gemini)=>runOne({
    settings,post,ready:()=>verifyOwnerPages(notebook,gemini,settings),extract:bytes=>readPdf(bytes,settings),
    run:(job,bytes,text)=>executeOnNotebook(notebook,gemini,settings,job,bytes,text)
  }));
  const poll=watchPoll(settings,post,use=>visitPages(settings,true,use));
  let lastStatus,serverWaits=0;
  for (;;) {
    const result=await poll();
    if (result.status!==lastStatus || !['idle','profile_busy','server_waiting'].includes(result.status))
      console.log(JSON.stringify(result));
    lastStatus=result.status;
    serverWaits=result.status==='server_waiting'?Math.min(serverWaits+1,3):0;
    await pause(serverWaits?Math.min(60000,20000*2**(serverWaits-1)):20000);
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length!==4) throw Error('invalid_settings');
    const status=await main(process.argv[2],process.argv[3]);
    console.log(JSON.stringify(status));
    if (status.status==='unverified') process.exitCode=2;
  } catch(error) {console.error(JSON.stringify({status:'worker_unavailable',reason:safeReason(error)}));process.exitCode=1;}
}
