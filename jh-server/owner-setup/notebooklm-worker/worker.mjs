import {createRequire} from 'node:module';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {lstatSync,realpathSync,readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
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
  'worker_probe_rejected','worker_probe_unverified','worker_poll_rejected','worker_poll_unverified',
  'worker_claim_reconciliation_required','provider_timeout','verification_incomplete']);
const safeReason=error=>publicReasons.has(error?.message)?error.message:'verification_incomplete';

// Local last observation, not a process-liveness assertion. Store only fixed
// codes and time, never job IDs, browser content, settings or credentials.
const phases=new Set(['startup','probe','owner_check','ready_poll','claim','job','receipt']);
const watchStates=new Set(['starting','working','idle','server_waiting','provider_waiting','profile_busy','completed','unverified','worker_unavailable']);
function watchFile(dir){
  const st=lstatSync(dir);
  if(!st.isDirectory()||st.isSymbolicLink()||realpathSync(dir)!==resolve(dir)||
      (process.platform!=='win32'&&(st.mode&0o077)))throw Error('unsafe_worker_state');
  const path=join(dir,'watch-observation.json'),entry=lstatSync(path,{throwIfNoEntry:false});
  if(entry&&(!entry.isFile()||entry.isSymbolicLink()||entry.nlink!==1||entry.size>4096||
      (process.platform!=='win32'&&(entry.mode&0o077))))throw Error('unsafe_worker_state');
  return path;
}
function validObservation(v){
  return v&&Object.keys(v).length===5&&v.version===1&&phases.has(v.phase)&&watchStates.has(v.status)&&
    (v.reason===null||publicReasons.has(v.reason))&&Number.isSafeInteger(v.observedAt)&&v.observedAt>=0;
}
export function writeWatchObservation(dir,phase,status,reason=null,observedAt=Date.now()){
  const value={version:1,phase,status,reason,observedAt};
  if(!validObservation(value))throw Error('unsafe_worker_state');
  const path=watchFile(dir),temp=path+'.'+randomUUID()+'.tmp';
  let created=false;
  try{
    writeFileSync(temp,JSON.stringify(value),{flag:'wx',mode:0o600});created=true;
    watchFile(dir);
    renameSync(temp,path);created=false;
  }finally{if(created)try{unlinkSync(temp);}catch{}}
}
export function readWatchObservation(dir){
  const base={readOnly:true,processVerified:false,startsNewWork:false};
  try{
    const value=JSON.parse(readFileSync(watchFile(dir),'utf8'));
    if(validObservation(value))return {status:'watch_observation',...base,observation:value};
  }catch{}
  return {status:'watch_observation_unavailable',...base};
}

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
      if(['probe','ready_poll'].includes(payload.operation)&&response.status>=400&&response.status<500&&
        ![408,429].includes(response.status))
        throw Error(payload.operation==='probe'?'worker_probe_rejected':'worker_poll_rejected');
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

// This reply cannot contain a lease or source. A lost response may be
// retried only because the server's ready_poll never claims work.
export async function observeWorkerReady(post){
  let value;
  try{value=await post({operation:'ready_poll'});}
  catch(error){
    if(['server_unauthorized','worker_poll_rejected'].includes(error?.message))throw error;
    throw Error('worker_response_unavailable');
  }
  if(!value||Object.keys(value).length!==3||!['idle','work_available','reconciliation_required'].includes(value.status)||
    value.claimPerformed!==false||value.startsNewWork!==false)throw Error('worker_poll_unverified');
  if(value.status==='reconciliation_required')throw Error('worker_claim_reconciliation_required');
  return value.status;
}

export async function runOne({settings, post, ready, run, extract=pdfText, claim=reserve,onPhase=()=>{}}) {
  // Only an authenticated, owner-verified session advertises readiness.
  onPhase('owner_check');await ready();
  onPhase('claim');const job=await post({operation:'claim'});
  if (job?.status==='idle') return {status:'idle'};
  if (job?.status!=='claimed' || !uuid.test(job.jobId) || !/^[a-f0-9]{64}$/.test(job.lease)) throw Error('worker_response_unavailable');
  onPhase('job');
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
  onPhase('receipt');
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
export function watchPoll(settings,post,visit,{now=Date.now,delay=pause,extract=bytes=>readPdf(bytes,settings),onPhase=()=>{}}={}) {
  let observed=-Infinity;
  return async ()=>{
    // Recover only before any claim has been sent. Once a claim or receipt
    // becomes uncertain, retain the old stop/identical-receipt retry boundary.
    onPhase('probe');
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
    // Retry only an explicit pre-claim timeout or a busy browser. An
    // ownership, title or sharing failure is still a hard stop.
    onPhase('owner_check');
    try{await ready();}
    catch(error){
      observed=-Infinity;
      if(error?.message==='profile_busy')return {status:'profile_busy'};
      if(error?.name==='TimeoutError')return {status:'provider_waiting',reason:'provider_timeout'};
      throw error;
    }
    onPhase('ready_poll');
    let availability;
    try{availability=await observeWorkerReady(post);}
    catch(error){
      observed=-Infinity;
      if(error?.message==='worker_response_unavailable')return {status:'server_waiting',reason:'worker_response_unavailable'};
      throw error;
    }
    if(availability==='idle')return {status:'idle'};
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
    // Only after a verified work_available observation may the original
    // claim/receipt protocol run. Unknown claim or completion never retries
    // as new work. Preserve the existing identical-receipt retry.
    return runOne({settings,post,ready:async()=>{},run,extract,onPhase});
  };
}

async function visitPages(settings,background,use) {
  const {context,notebook,gemini}=await openPages(settings,background);
  try {return await use(notebook,gemini);}
  finally {await context.close();}
}

export async function main(command,path) {
  if (!['--enroll','--check','--once','--watch','--probe','--watch-status'].includes(command)) throw Error('invalid_settings');
  const settings=localSettings(path,{createState:!['--probe','--watch-status'].includes(command)});
  if(command==='--watch-status')return readWatchObservation(settings.dir);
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
  let phase='startup',lastStatus,waits=0;
  const report=(status,reason=null)=>{
    try{writeWatchObservation(settings.dir,phase,status,reason);}
    catch{console.error(JSON.stringify({status:'watch_observation_write_failed'}));}
  };
  const onPhase=value=>{
    phase=value;
    if(['claim','job','receipt'].includes(value))report('working');
  };
  report('starting');
  const poll=watchPoll(settings,post,use=>visitPages(settings,true,use),{onPhase});
  try{
    for (;;) {
      const result=await poll();
      report(result.status,result.reason??null);
      if (result.status!==lastStatus || !['idle','profile_busy','server_waiting','provider_waiting'].includes(result.status))
        console.log(JSON.stringify(result));
      lastStatus=result.status;
      waits=['server_waiting','provider_waiting','profile_busy'].includes(result.status)?Math.min(waits+1,3):0;
      await pause(waits?Math.min(60000,20000*2**(waits-1)):20000);
    }
  }catch(error){report('worker_unavailable',safeReason(error));throw error;}
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length!==4) throw Error('invalid_settings');
    const status=await main(process.argv[2],process.argv[3]);
    console.log(JSON.stringify(status));
    if (status.status==='unverified') process.exitCode=2;
  } catch(error) {console.error(JSON.stringify({status:'worker_unavailable',reason:safeReason(error)}));process.exitCode=1;}
}
