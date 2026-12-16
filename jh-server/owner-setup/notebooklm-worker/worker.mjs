import {createRequire} from 'node:module';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {lstatSync,realpathSync,readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {credential, checkProfile, digest, localSettings, MAX_PDF, pdfText, reserve, validJob} from './local.mjs';
import {checkPdfReader, readPdf} from './pdf-reader.mjs';
import {activeAccount, executeOnNotebook, notebookId, verifyOwnerPages} from './session.mjs';
import {bindPrivateDriveTransport,createPrivateDriveReader,REUSE_TRANSPORT,validSource} from './drive-handoff.mjs';
import {diagnoseDriveOAuthHealth,enrollDriveOAuth,hasDriveOAuth,loadEnrolledDriveClient} from './drive-oauth.mjs';
import {acquireWatchLock} from './watch-lock.mjs';
import {buildNotebookUrlForSlot,inspectNotebookUiCompatibility,resolveOwnerAccount} from './account-resolver.mjs';
import {
  askExistingNotebookSource,
  classifyLiveSource,
  discoverOwnerNotebooks,
  inspectNotebookSources,
  readExistingNotebookAnswers,
  readSourceLedger,
  recordSourceReceipt,
  verifyNotebookTargetAndSharing,
} from './notebook-reuse.mjs';

const require=createRequire(import.meta.url);
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const publicReasons=new Set(['owner_profile_not_initialized','credential_unavailable','credential_origin_mismatch',
  'notebook_not_configured','original_digest_unverified','original_text_unavailable','existing_source_identity_unverified',
  'owner_account_unverified','sharing_unverified','private_owner_unverified','notebook_title_unverified','credential_protection_unavailable',
  'source_citation_unverified','owner_page_unverified','invalid_settings','invalid_station_origin','duplicate_job','server_unauthorized',
  'google_account_selection_required','google_sign_in_required','notebook_home','other_provider_page',
  'profile_busy','worker_response_unavailable','pdf_reader_unavailable','unsafe_worker_state',
  'worker_probe_rejected','worker_probe_unverified','worker_poll_rejected','worker_poll_unverified',
  'worker_claim_reconciliation_required','provider_timeout','verification_incomplete',
  'worker_already_running','worker_lock_unverified','drive_metadata_unverified','drive_bytes_unverified','drive_claim_unverified','drive_owner_unverified','drive_read_unavailable',
  'drive_oauth_not_enrolled','invalid_drive_oauth_config','drive_oauth_cancelled',
  'existing_source_not_found','existing_answer_not_found','latest_answer_unverified','candidate_selection_stale','duplicate_question_detected',
  'question_submission_failed','question_submission_unverified','answer_generation_timeout',
  'notebooklm_ui_changed','invalid_existing_source_job']);
const safeReason=error=>publicReasons.has(error?.message)?error.message:'verification_incomplete';

// Local last observation, not a process-liveness assertion. Store only fixed
// codes and time, never job IDs, browser content, settings or credentials.
const phases=new Set(['startup','probe','owner_check','ready_poll','claim','job','receipt']);
const watchStates=new Set(['starting','working','idle','server_waiting','provider_waiting','profile_busy','completed','unverified','worker_unavailable','stopping']);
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

export async function runOne({settings, post, ready, run, runReuse, extract=pdfText, claim=reserve,onPhase=()=>{},shouldStop=()=>false}) {
  // Only an authenticated, owner-verified session advertises readiness.
  onPhase('owner_check');await ready();
  if(shouldStop())return {status:'stopped'};
  onPhase('claim');
  if(shouldStop())return {status:'stopped'};
  const job=await post({operation:'claim'});
  if (job?.status==='idle') return {status:'idle'};
  if (job?.status!=='claimed' || !uuid.test(job.jobId) || !/^[a-f0-9]{64}$/.test(job.lease)) throw Error('worker_response_unavailable');
  onPhase('job');
  let bytes, outcome={outcome:'unverified'}, reason;
  try {
    if (job.reuseOperation) {
      if (typeof runReuse!=='function') throw Error('verification_incomplete');
      if (job.driveVerificationError) throw Error(job.driveVerificationError);
      let originalText=null;
      if (typeof job.pdfBase64==='string') {
        bytes=Buffer.from(job.pdfBase64,'base64');
        delete job.pdfBase64;
        if(!validSource(job.driveSource)||bytes.length!==job.driveSource.byteLength||digest(bytes)!==job.driveSource.sha256)
          throw Error('original_digest_unverified');
        originalText=await extract(bytes,settings.pdfTextExecutable);
      }
      if (job.reuseOperation==='ask_existing_source' && !claim(settings.dir,job.jobId)) throw Error('duplicate_job');
      outcome=await runReuse(job,originalText);
    } else {
      bytes=validJob(job,settings);
      delete job.pdfBase64;
      const original=await extract(bytes,settings.pdfTextExecutable);
      if (!original?.trim()) throw Error('original_text_unavailable');
      if (!claim(settings.dir,job.jobId)) throw Error('duplicate_job');
      outcome=await run(job,bytes,original);
      if (outcome?.outcome==='completed' && outcome.sourceId) {
        try {
          recordSourceReceipt(settings.dir,{
            ownerEmail:settings.ownerEmail,
            notebookUrl:outcome.notebookUrl??settings.notebookUrl,
            sourceId:outcome.sourceId??null,
            driveFileId:job.driveSource?.fileId??null,
            fileName:job.fileName,
            byteLength:job.byteLength,
            sha256:job.sha256,
            jobId:job.jobId,
          });
        } catch {}
      }
    }
  } catch (error) {reason=safeReason(error);if(job.reuseOperation)outcome={outcome:'unverified',reason};}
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
    if (/ProcessSingleton|profile.*in use|profile.*lock|existing browser session|directory is already in use|Target page, context or browser has been closed|exitCode=21/i.test(error.message)) throw Error('profile_busy');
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

export async function executeReuseJob(notebook, gemini, settings, job, originalText, driveClient = null) {
  if (job.reuseOperation === 'find_notebook') {
    return discoverOwnerNotebooks(notebook, {
      ownerEmail: settings.ownerEmail,
      driveClient,
      query: job.query ?? null,
      title: job.notebook?.title ?? null,
      url: job.notebook?.url ?? null,
    });
  }
  const targetUrl = job.notebook?.url ?? settings.notebookUrl;
  const targetTitle = job.notebook?.title ?? (job.notebook?.url ? null : settings.notebookTitle);
  const account = await resolveOwnerAccount(notebook, {
    ownerEmail: settings.ownerEmail,
    targetUrl,
    driveClient,
  });
  if (!account.ownerMatched) return {outcome: 'unverified', reason: account.status};

  if (job.reuseOperation === 'find_source') {
    // Verify active owner, exact target URL ID, visible title, and restricted single-owner sharing
    // BEFORE reading or returning any source list. Never return existingSources on failure.
    let verifiedTarget;
    try {
      verifiedTarget = await verifyNotebookTargetAndSharing(notebook, {
        ownerEmail: settings.ownerEmail,
        expectedNotebookUrl: targetUrl,
        expectedNotebookTitle: targetTitle,
        requirePrivateShare: true,
      });
    } catch (error) {
      return {outcome: 'unverified', reason: safeReason(error)};
    }
    const sources = await inspectNotebookSources(notebook);
    try {
      await activeAccount(notebook, settings.ownerEmail);
      if (notebookId(notebook.url()) !== verifiedTarget.notebookId) throw Error('other_provider_page');
    } catch (error) {
      return {outcome: 'unverified', reason: safeReason(error)};
    }
    const receipts = settings?.dir ? readSourceLedger(settings.dir, {strict:true}) : [];
    const classification = await classifyLiveSource(notebook, {
      ownerEmail: settings.ownerEmail,
      notebookId: verifiedTarget.notebookId,
      existingSources: sources,
      candidate: job.driveSource ?? {fileName: job.sourceTitle ?? job.fileName, sourceId: job.sourceId ?? null},
      receipts,
      driveVerified: !!originalText,
    });
    if (classification.checks?.liveBytesMatched) {
      await verifyNotebookTargetAndSharing(notebook, {ownerEmail:settings.ownerEmail,
        expectedNotebookUrl:targetUrl, expectedNotebookTitle:targetTitle, requirePrivateShare:true});
      if (JSON.stringify(await inspectNotebookSources(notebook)) !== JSON.stringify(sources))
        throw Error('existing_source_identity_unverified');
    }
    return {
      outcome: 'completed',
      ownerMatched: true,
      restricted: true,
      notebookId: verifiedTarget.notebookId,
      notebookUrl: verifiedTarget.notebookUrl,
      notebookTitle: verifiedTarget.notebookTitle,
      existingSources: sources,
      classification,
    };
  }
  if (job.reuseOperation === 'read_existing_answer') {
    return readExistingNotebookAnswers(notebook, {
      ownerEmail: settings.ownerEmail,
      expectedNotebookUrl: targetUrl,
      expectedNotebookTitle: targetTitle,
      targetSourceTitle: job.sourceTitle ?? job.driveSource?.fileName ?? null,
      originalText,
      questionQuery: job.questionQuery ?? null,
      selectedTurnIndex: Number.isSafeInteger(job.selectedTurnIndex) ? job.selectedTurnIndex : null,
      expectedQuestion: job.expectedQuestion ?? null,
      requirePrivateShare: true,
    });
  }
  if (job.reuseOperation === 'ask_existing_source') {
    const effectiveSettings = {
      ...settings,
      notebookUrl: buildNotebookUrlForSlot(targetUrl, {
        origin: account.resolvedOrigin ?? 'https://notebook.google.com',
        authUser: account.resolvedAuthUser,
      }),
      ...(targetTitle ? {notebookTitle: targetTitle} : {}),
    };
    return askExistingNotebookSource(notebook, gemini, effectiveSettings, {
      fileName: job.sourceTitle ?? job.fileName,
      question: job.question,
      confirmReuse: job.confirmReuse === true,
      driveSource: job.driveSource ?? null,
      sourceId: job.sourceId ?? null,
      sha256: job.driveSource?.sha256 ?? job.sha256 ?? null,
      byteLength: job.driveSource?.byteLength ?? job.byteLength ?? null,
    }, originalText);
  }
  throw Error('invalid_existing_source_job');
}

// A readiness observation can cover one idle poll. Never keep the browser profile
// open between polls; every actual job reopens the profile and rechecks both owners.
export function watchPoll(settings,post,visit,{now=Date.now,delay=pause,extract=bytes=>readPdf(bytes,settings),drive=null,onPhase=()=>{},shouldStop=()=>false}={}) {
  let observed=-Infinity;
  return async ()=>{
    if(shouldStop())return {status:'stopped'};
    // Recover only before any claim has been sent. Once a claim or receipt
    // becomes uncertain, retain the old stop/identical-receipt retry boundary.
    onPhase('probe');
    try {await probeServer(post);}
    catch(error){
      observed=-Infinity;
      if(error.message!=='worker_response_unavailable')throw error;
      return {status:'server_waiting',reason:'worker_response_unavailable'};
    }
    if(shouldStop())return {status:'stopped'};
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
    if(shouldStop())return {status:'stopped'};
    onPhase('ready_poll');
    let availability;
    try{availability=await observeWorkerReady(post);}
    catch(error){
      observed=-Infinity;
      if(error?.message==='worker_response_unavailable')return {status:'server_waiting',reason:'worker_response_unavailable'};
      throw error;
    }
    if(shouldStop())return {status:'stopped'};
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
    const runReuse=async(job,originalText)=>{
      for (let attempt=0; ;attempt++) {
        try {
          return await visit((notebook,gemini)=>executeReuseJob(notebook,gemini,settings,job,originalText,drive));
        } catch(error) {
          if (error.message!=='profile_busy' || attempt>=5) throw error;
          await delay(20000);
        }
      }
    };
    // Only after a verified work_available observation may the original
    // claim/receipt protocol run. Unknown claim or completion never retries
    // as new work. Preserve the existing identical-receipt retry.
    return runOne({settings,post,ready:async()=>{},run,runReuse,extract,onPhase,shouldStop});
  };
}

async function visitPages(settings,background,use) {
  const {context,notebook,gemini}=await openPages(settings,background);
  try {return await use(notebook,gemini);}
  finally {await context.close();}
}

// One lifecycle for the CLI and a reviewed in-process host. Dependencies here
// are trusted code objects, never values deserialized from an MCP request.
// A stopped or failed instance cannot start a new loop. After a claim is sent,
// stop drains its original receipt; it never aborts or replays provider actions.
export function createWatchRuntime({settings,post,visit,drive,extract=bytes=>readPdf(bytes,settings),log=value=>console.log(JSON.stringify(value))}){
  if(!settings||typeof post!=='function'||typeof visit!=='function'||typeof log!=='function')throw Error('invalid_settings');
  const driveClientBound=drive!==undefined;
  const reader=driveClientBound?createPrivateDriveReader(drive,settings.ownerEmail):null;
  const sleeping=new AbortController();
  let state='created',phase='startup',lastOutcome=null,reason=null,stopRequested=false;
  let running=null,checking=null,needsReconciliation=false;
  let driveReadiness={ownerVerified:false,receiverReady:false,transport:null,observedAt:0};
  const onReadiness=value=>{
    // A delayed server ACK must not refresh the earlier Drive owner check.
    const observedAt=value.ownerVerified&&driveReadiness.ownerVerified?driveReadiness.observedAt:Date.now();
    driveReadiness={...value,observedAt};
  };
  const workerPost=driveClientBound?bindPrivateDriveTransport({post,drive,settings,onReadiness,transport:REUSE_TRANSPORT}):post;
  const emit=value=>{try{log(value);}catch{}};
  const report=(status,detail=null)=>{
    try{writeWatchObservation(settings.dir,phase,status,detail);}
    catch{emit({status:'watch_observation_write_failed'});}
  };
  const onPhase=value=>{phase=value;if(['claim','job','receipt'].includes(value))report('working');};
  const status=()=>{
    const age=Date.now()-driveReadiness.observedAt,fresh=age>=0&&age<60000;
    return {status:state,phase,lastOutcome,reason,stopRequested,needsReconciliation,driveClientBound,
      driveOwnerVerified:fresh&&driveReadiness.ownerVerified,
      privateDriveReceiverReady:state==='running'&&!stopRequested&&fresh&&driveReadiness.receiverReady,
      reuseReceiverReady:state==='running'&&!stopRequested&&fresh&&driveReadiness.receiverReady&&driveReadiness.transport===REUSE_TRANSPORT};
  };
  const stopped=()=>({status:'stopped',lastOutcome,needsReconciliation});
  async function loop(){
    let release,failed;
    try{
      release=acquireWatchLock(settings.dir);
      state='running';report('starting');
      const poll=watchPoll(settings,workerPost,visit,{extract,drive,onPhase,shouldStop:()=>stopRequested});
      let lastStatus,waits=0;
      while(!stopRequested){
        const result=await poll();
        if(result.status==='stopped')break;
        lastOutcome=result.status;report(result.status,result.reason??null);
        if(result.status!==lastStatus||!['idle','profile_busy','server_waiting','provider_waiting'].includes(result.status))emit(result);
        lastStatus=result.status;
        waits=['server_waiting','provider_waiting','profile_busy'].includes(result.status)?Math.min(waits+1,3):0;
        if(stopRequested)break;
        try{await pause(waits?Math.min(60000,20000*2**(waits-1)):20000,undefined,{signal:sleeping.signal});}
        catch(error){if(!stopRequested||error?.name!=='AbortError')throw error;}
      }
    }catch(error){
      failed=Error(safeReason(error));reason=failed.message;
      needsReconciliation=['claim','job','receipt'].includes(phase)||reason==='worker_claim_reconciliation_required';
    }finally{
      onReadiness({ownerVerified:false,receiverReady:false});
      state=failed?'failed':'stopped';
      // This last disk observation precedes lock release, so it cannot certify
      // cleanup success. Never overwrite a subsequent owner's observation.
      if(release)report(failed?'worker_unavailable':'stopping',failed?reason:null);
      try{release?.();}catch(error){
        failed??=Error(safeReason(error));reason=failed.message;state='failed';
        emit({status:'worker_unavailable',reason});
      }
    }
    if(failed)throw failed;
    return stopped();
  }
  const host={
    status,
    check(source){
      // Distinct source requests must never share a successful check result.
      if(checking)return Promise.reject(Error('worker_already_running'));
      if(source!==undefined){
        if(!reader)return Promise.reject(Error('drive_owner_unverified'));
        source=Object.freeze({...source});
        if(!validSource(source))return Promise.reject(Error('drive_claim_unverified'));
      }
      if(running||stopRequested)return Promise.reject(Error('worker_already_running'));

      checking=(async()=>{
        state='checking';onReadiness({ownerVerified:false,receiverReady:false});
        try{
          phase='probe';
          await probeServer(post);
          if(stopRequested)return {status:'stopped',readOnly:true,startsNewWork:false};
          phase='owner_check';
          const titleObservation=await visit(async(notebook,gemini)=>{
            await verifyOwnerPages(notebook,gemini,settings);
            if(!source||stopRequested)return;
            const count=await notebook.getByRole('button',{name:source.fileName,exact:true}).count();
            if(count!==0)throw Error('existing_source_identity_unverified');
            return 'no_exact_title_observed';
          });
          if(stopRequested)return {status:'stopped',readOnly:true,startsNewWork:false};
          if(source){
            if(titleObservation!=='no_exact_title_observed')throw Error('verification_incomplete');
            const bytes=await reader.read(source);
            try{
              if(stopRequested)return {status:'stopped',readOnly:true,startsNewWork:false};
              onReadiness({ownerVerified:true,receiverReady:false});
              if(!(await extract(bytes,settings.pdfTextExecutable))?.trim())throw Error('original_text_unavailable');
            }finally{bytes.fill(0);}
          }else if(reader){await reader.verifyAccount();onReadiness({ownerVerified:true,receiverReady:false});}
          if(stopRequested)return {status:'stopped',readOnly:true,startsNewWork:false};
          reason=null;
          return {status:source?'source_check_verified':'host_check_verified',readOnly:true,startsNewWork:false,
            ...(source?{originalBytesVerified:true,textReadable:true,titleObservation,importVerified:false}:{}),
            providerOwnerVerified:true,driveClientBound,driveOwnerVerified:!!reader,privateDriveReceiverReady:false};
        }catch(error){reason=safeReason(error);throw Error(reason);}
        finally{
          state=stopRequested?'stopped':'created';checking=null;
          if(stopRequested)onReadiness({ownerVerified:false,receiverReady:false});
        }
      })();
      return checking;
    },
    start(){
      if(running)return running;
      if(checking)return Promise.reject(Error('worker_already_running'));
      if(stopRequested)return Promise.resolve(stopped());
      running=loop();return running;
    },
    stop(){
      stopRequested=true;sleeping.abort();
      if(running)return running;
      if(checking)return checking.then(stopped,stopped);
      state='stopped';onReadiness({ownerVerified:false,receiverReady:false});
      return Promise.resolve(stopped());
    }
  };
  return Object.freeze(host);
}

// This is the only convenience entry point for an existing authorized local
// Drive host. No dynamic module path, credential, OAuth or SDK installation is
// accepted. Initialization requires the already-enrolled private worker state.
export function createNotebookWorkerHost(options){
  if(!options||typeof options!=='object'||Array.isArray(options)||
      Object.keys(options).some(key=>!['settingsPath','drive'].includes(key))||
      typeof options.settingsPath!=='string')throw Error('invalid_settings');
  const {settingsPath,drive}=options;
  let runtime,stopped=false;
  const get=()=>{
    if(!runtime){
      const settings=localSettings(settingsPath,{createState:false});
      checkPdfReader(settings);
      runtime=createWatchRuntime({settings,post:transport(settings,credential(settings)),
        visit:use=>visitPages(settings,true,use),...(drive===undefined?{}:{drive})});
    }
    return runtime;
  };
  return Object.freeze({
    status:()=>runtime?runtime.status():{status:stopped?'stopped':'created',phase:'startup',lastOutcome:null,
      reason:null,stopRequested:stopped,needsReconciliation:false,driveClientBound:drive!==undefined,
      driveOwnerVerified:false,privateDriveReceiverReady:false},
    check:async source=>{if(stopped)throw Error('worker_already_running');return get().check(source);},
    start:async()=>runtime?runtime.start():stopped?{status:'stopped',lastOutcome:null,needsReconciliation:false}:get().start(),
    stop:()=>{stopped=true;return runtime?runtime.stop():Promise.resolve({status:'stopped',lastOutcome:null,needsReconciliation:false});}
  });
}

export function createEnrolledDriveWorkerHost(options,{loadClient=loadEnrolledDriveClient,createHost=createNotebookWorkerHost}={}){
  if(!options||typeof options!=='object'||Array.isArray(options)||
      Object.keys(options).some(key=>key!=='settingsPath')||
      typeof options.settingsPath!=='string')throw Error('invalid_settings');
  const {settingsPath}=options;
  const settings=localSettings(settingsPath,{createState:false});
  const enrolled=loadClient(settings);
  if(!enrolled?.drive)throw Error('drive_oauth_not_enrolled');
  const inner=createHost({settingsPath,drive:enrolled.drive});
  let closed=false;
  const closeClient=()=>{if(!closed){closed=true;try{enrolled.close?.();}catch{}}};
  return Object.freeze({
    status:()=>inner.status(),
    check:source=>inner.check(source),
    start:()=>inner.start().finally(closeClient),
    stop:()=>inner.stop().finally(closeClient),
  });
}

function readSourceDescriptorFile(filePath){
  if(typeof filePath!=='string'||!resolve(filePath)||filePath!==resolve(filePath))throw Error('drive_claim_unverified');
  const st=lstatSync(filePath,{throwIfNoEntry:false});
  if(!st?.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>4096||realpathSync(filePath)!==resolve(filePath))
    throw Error('drive_claim_unverified');
  let raw;
  try{raw=JSON.parse(readFileSync(filePath,'utf8').replace(/^\uFEFF/u,''));}
  catch{throw Error('drive_claim_unverified');}
  if(!validSource(raw))throw Error('drive_claim_unverified');
  return Object.freeze({...raw});
}

export async function main(command,path,extraPath) {
  if (!['--enroll','--check','--once','--watch','--probe','--watch-status','--drive-enroll','--drive-check','--drive-source-check','--diagnose-recovery','--read-existing'].includes(command)) throw Error('invalid_settings');
  if (command==='--diagnose-recovery') {
    const settings=localSettings(path,{createState:false});
    const observation=readWatchObservation(settings.dir);
    const oauth=diagnoseDriveOAuthHealth(settings);
    const ledgerCount=readSourceLedger(settings.dir).length;
    return {status:'recovery_diagnostics',readOnly:true,startsNewWork:false,observation,oauth,ledgerCount};
  }
  if (command==='--read-existing') {
    const settings=localSettings(path,{createState:false});
    checkPdfReader(settings);
    const enrolled=hasDriveOAuth(settings.dir)?loadEnrolledDriveClient(settings):null;
    try{
      return await visitPages(settings,true,async notebook=>{
        const discovery=await discoverOwnerNotebooks(notebook,{ownerEmail:settings.ownerEmail,driveClient:enrolled?.drive??null,title:settings.notebookTitle,url:settings.notebookUrl});
        const ui=await inspectNotebookUiCompatibility(notebook);
        const resolvedUrl=discovery.selected?.url??settings.notebookUrl;
        await notebook.goto(resolvedUrl,{waitUntil:'domcontentloaded',timeout:25000});
        const readback=await readExistingNotebookAnswers(notebook,{
          ownerEmail:settings.ownerEmail,
          expectedNotebookUrl:resolvedUrl,
          expectedNotebookTitle:settings.notebookTitle,
          targetSourceTitle:extraPath||null,
          requirePrivateShare:true,
        });
        const notebookUi=await inspectNotebookUiCompatibility(notebook);
        return {status:'existing_readback_verified',readOnly:true,startsNewWork:false,discovery,homeUi:ui,notebookUi,readback};
      });
    }finally{enrolled?.close?.();}
  }
  if (command==='--watch') {
    const settings=localSettings(path,{createState:false});
    const host=hasDriveOAuth(settings.dir)?createEnrolledDriveWorkerHost({settingsPath:path}):createNotebookWorkerHost({settingsPath:path});
    const onStop=()=>{host.stop().catch(()=>{});};
    process.once('SIGINT',onStop);process.once('SIGTERM',onStop);
    try{return await host.start();}
    finally{process.removeListener('SIGINT',onStop);process.removeListener('SIGTERM',onStop);}
  }
  if (command==='--drive-enroll') {
    if (typeof extraPath!=='string'||!extraPath) throw Error('invalid_drive_oauth_config');
    const settings=localSettings(path,{createState:false});
    return enrollDriveOAuth({settings,clientConfigPath:extraPath});
  }
  if (command==='--drive-check') {
    const host=createEnrolledDriveWorkerHost({settingsPath:path});
    try{return await host.check();}finally{await host.stop();}
  }
  if (command==='--drive-source-check') {
    if (typeof extraPath!=='string'||!extraPath) throw Error('drive_claim_unverified');
    const source=readSourceDescriptorFile(extraPath);
    const host=createEnrolledDriveWorkerHost({settingsPath:path});
    try{return await host.check(source);}finally{await host.stop();}
  }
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
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const cmd=process.argv[2];
    const expectsFive=['--drive-enroll','--drive-source-check'].includes(cmd);
    const optionalFive=cmd==='--read-existing';
    if (optionalFive?![4,5].includes(process.argv.length):process.argv.length!==(expectsFive?5:4)) throw Error('invalid_settings');
    const status=await main(cmd,process.argv[3],process.argv[4]);
    console.log(JSON.stringify(status));
    if (status.status==='unverified') process.exitCode=2;
  } catch(error) {console.error(JSON.stringify({status:'worker_unavailable',reason:safeReason(error)}));process.exitCode=1;}
}
