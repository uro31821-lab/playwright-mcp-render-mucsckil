import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync, realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname} from 'node:path';
import {setupReader} from './setup-reader.mjs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {credential,digest,localSettings,pdfText,validJob} from './local.mjs';
import {notebookId,originalQuote,providerPage} from './session.mjs';
import {probeServer,observeWorkerReady,runOne,transport,watchPoll,readWatchObservation,writeWatchObservation} from './worker.mjs';

const targetId='00000000-0000-4000-8000-000000000001';
const notebookUrl='https://notebooklm.google.com/notebook/'+targetId;
const owner={notebookUrl, notebookTitle:'Sample notebook',ownerEmail:'reader@example.test',stationOrigin:'https://station.example.test'};
function folder(t) {
  const dir=mkdtempSync(join(tmpdir(),'notebook-worker-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;
}
function originalPdf() {
  const stream='BT /F1 12 Tf 72 720 Td (Sample source sentence.) Tj ET';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream'];
  let text='%PDF-1.4\n';const offsets=[0];
  objects.forEach((object,i)=>{offsets.push(text.length);text+=(i+1)+' 0 obj\n'+object+'\nendobj\n';});
  const pos=text.length;text+='xref\n0 6\n0000000000 65535 f \n';
  text+=offsets.slice(1).map(i=>String(i).padStart(10,'0')+' 00000 n \n').join('');
  return Buffer.from(text+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+pos+'\n%%EOF');
}
function makeJob() {
  const b=originalPdf();
  return {status:'claimed',jobId:randomUUID(),lease:'a'.repeat(64),notebook:{url:notebookUrl},
    question:'Which sentence appears in the sample?',fileName:'Sample.pdf',sha256:digest(b),byteLength:b.length,pdfBase64:b.toString('base64')};
}
function fixture(t) {
  const dir=folder(t),settings={...owner,dir},job=makeJob(),receipts=[];
  let actions=0;
  const pipeline={settings,ready:async()=>{},extract:()=> 'Sample source sentence.',
    post:async payload=>{
      if (payload.operation==='claim') return {...job};
      receipts.push(payload); return {status:payload.outcome};
    },
    run:async (_job,bytes,body)=>{
      actions++;assert.equal(digest(bytes),job.sha256);assert.equal(body,'Sample source sentence.');
      return {outcome:'completed',ownerMatched:true,restricted:true,notebookUrl,notebookTitle:owner.notebookTitle,
        question:job.question,sourceSha256:job.sha256,sourceTitle:job.fileName,answer:body,citations:[{title:job.fileName,quote:body}]};
    }};
  return {pipeline,job,receipts,actions:()=>actions};
}

test('canonical Google notebook whitelist and a configured title or UUID',()=>{
  assert.equal(notebookId(notebookUrl),targetId);
  assert.equal(notebookId('https://notebook.google.com/u/1/notebook/'+targetId+'?authuser=1'),targetId);
  for (const other of [notebookUrl+'?track=1',notebookUrl+'#x',notebookUrl.replace('.com/','.com.attacker.test/'),
    notebookUrl.replace('https:','http:'),notebookUrl.replace('https://','https://x@')]) assert.equal(notebookId(other),null);
  const job=makeJob();
  assert.throws(()=>validJob({...job,notebook:{title:'A different notebook'}},owner),/notebook_not_configured/);
  assert.throws(()=>validJob({...job,pdfBase64:Buffer.alloc(job.byteLength).toString('base64')},owner),/unverified/);
  assert.throws(()=>validJob({...job,fileName:'../other.pdf'},owner),/invalid_pdf_job/);
});

test('one job sends one receipt and cannot repeat the browser action',async t=>{
  const f=fixture(t);
  assert.equal((await runOne(f.pipeline)).status,'completed');
  assert.equal((await runOne(f.pipeline)).reason,'duplicate_job');
  assert.equal(f.actions(),1);assert.deepEqual(f.receipts.map(x=>x.outcome),['completed','unverified']);
});

test('no heartbeat without a verified owner; no upload for unreadable attachments',async t=>{
  const f=fixture(t);
  let contacted=false;
  await assert.rejects(runOne({...f.pipeline,ready:async()=>{throw Error('owner_account_unverified');},
    post:async()=>{contacted=true;}}),/owner_account_unverified/);
  assert.equal(contacted,false);
  await runOne({...f.pipeline,extract:()=>''});
  assert.equal(f.actions(),0);assert.equal(f.receipts[0].outcome,'unverified');
});

test('a missing receipt retries delivery of the identical evidence only',async t=>{
  const f=fixture(t);
  let lost=true;
  const post=async payload=>{
    const r=await f.pipeline.post(payload);
    if (payload.operation==='complete' && lost) {lost=false;throw Error('connection interrupted');}
    return r;
  };
  assert.equal((await runOne({...f.pipeline,post})).status,'completed');
  assert.equal(f.actions(),1);assert.deepEqual(f.receipts[0],f.receipts[1]);
});

test('unknown outcome never sends another NotebookLM question',async t=>{
  const f=fixture(t);
  let attempts=0;
  const run=async()=>{attempts++;throw Error('ambiguous_after_send');};
  assert.equal((await runOne({...f.pipeline,run})).status,'unverified');
  assert.equal((await runOne({...f.pipeline,run})).reason,'duplicate_job');assert.equal(attempts,1);
});

test('uploaded PDF bytes and clicked citation text are checked independently',()=>{
  const text=pdfText(originalPdf());
  assert.equal(originalQuote('Sample  source sentence.',text),'Sample source sentence.');
  assert.equal(originalQuote('An invented sentence.',text),null);
  assert.equal(originalQuote('Heading\nSample source sentence.\nEnd.', 'Heading '+text+' End.',
    'The answer quotes: '+text),text);
  assert.equal(originalQuote('Toolbar\nSample source sentence.',text),'Sample source sentence.');
  assert.throws(()=>pdfText(Buffer.from('%PDF-no text')),/original_text_unavailable/);
});

test('a page number cannot verify a mismatched citation',()=>{
  for (const marker of ['1','[12]','(4)','3.','Page 18','p. 2','페이지 3','9쪽','1 / 6','2 of 4','Page 2 of 4']) {
    const original = marker+' 등재된 실제 자료입니다.';
    assert.equal(originalQuote(marker+'\n관련 없는 문장입니다.',original,marker),null);
    assert.equal(originalQuote(marker,original),null);
  }
  assert.equal(originalQuote('7\n없는 설명입니다.','선반 번호는 17입니다.'),null);
});

test('real short sentences and source identifiers survive citation marker filtering',()=>{
  for (const quote of ['네.','가능.','Go!','B7','선반 7.','2026-12-04']) {
    assert.equal(originalQuote('1\n'+quote,'1 원문 '+quote+' 끝.',quote),quote);
  }
  assert.equal(originalQuote('자료는\n 이곳에   있습니다.','자료는 이곳에 있습니다.'),'자료는 이곳에 있습니다.');
  assert.equal(originalQuote('Shelf\n seven.','Shelf seven.'),'Shelf seven.');
});

test('the original must contain the source passage before truncation for display',()=>{
  const common = 'a'.repeat(2048);
  assert.equal(originalQuote(common+'x',common+'y'),null);
  assert.equal(originalQuote(common+'x',common+'x'),common);
});

test('reassemble wrapped source evidence after removing page labels',()=>{
  assert.equal(originalQuote('1\n자료는\n이곳에 있습니다.','자료는 이곳에 있습니다.'),'자료는 이곳에 있습니다.');
  assert.equal(originalQuote('Page 2\nThe shelf\n is seven.','The shelf is seven.'),'The shelf is seven.');
});

test('incidental words or substrings cannot corroborate unrelated citation text',()=>{
  assert.equal(originalQuote('1\nThe\nwrong sentence.','The shelf is seven.'),null);
  assert.equal(originalQuote('1\n자료는\n없는 내용입니다.','자료는 별도입니다.'),null);
  assert.equal(originalQuote('at','catalog.'),null);
  assert.equal(originalQuote('자료','보조자료를 참고합니다.','자료'),null);
  assert.equal(originalQuote('Toolbar\nat.','The category is combat.','at.'),null);
  assert.equal(originalQuote('7\n틀린 문장입니다.','선반은 17번입니다.','7'),null);
});

test('enrollment reuses an origin-bound private credential and keeps only its public digest in output',t=>{
  const dir=folder(t),file=join(dir,'owner.json');
  writeFileSync(file,JSON.stringify({...owner,stateDirectory:dir}));
  const cfg=localSettings(file),token=credential(cfg,true);
  assert.equal(token,credential(cfg,true));
  assert.match(digest(token),/^[a-f0-9]{64}$/);
  assert.throws(()=>credential({...cfg,stationOrigin:'https://other.example.test'}),/origin_mismatch/);
  assert.notEqual(digest(token),token);
});

test('fixed authenticated POST rejects redirects and never uses a job-supplied callback',async()=>{
  const called=[];
  const post=transport(owner,'test-token',async(url,request)=>{
    called.push({url,request});return Response.json({status:'idle'});
  });
  assert.deepEqual(await post({operation:'claim'}),{status:'idle'});
  assert.equal(called.length,1);
  assert.equal(called[0].url,owner.stationOrigin+'/station/notebooklm/worker');
  assert.equal(called[0].request.redirect,'error');
  assert.equal(called[0].request.headers.Authorization,'Bearer test-token');
});

test('optional PDF.js is staged only from exact pinned package files including its license',t=>{
  const require=createRequire(import.meta.url);
  let pkg;
  try {pkg=dirname(require.resolve('pdfjs-dist/package.json'));} catch {return t.skip('optional pinned PDF.js not installed');}
  const out=join(folder(t),'pdfjs');
  assert.equal(setupReader(pkg,out).status,'reader_verified');
  assert.equal(setupReader(pkg,out).status,'reader_verified');
  writeFileSync(join(out,'pdf.mjs'),'modified');
  assert.throws(()=>setupReader(pkg,out),/mismatch/);
});

test('watch releases its owner profile before every idle wait and retries a busy profile in the next cycle',async()=>{
  let clock=1000,checks=0,posts=0,busy=true,open=false;
  const visit=async()=>{
    if (busy) throw Error('profile_busy');
    open=true;checks++;open=false;
  };
  const poll=watchPoll(owner,async payload=>{
    assert.equal(open,false);
    if(payload.operation==='probe')return {status:'server_reachable',readOnly:true,startsNewWork:false};
    assert.equal(payload.operation,'ready_poll');posts++;return {status:'idle',claimPerformed:false,startsNewWork:false};
  },visit,{now:()=>clock});
  assert.equal((await poll()).status,'profile_busy');assert.equal(posts,0);
  busy=false;
  assert.equal((await poll()).status,'idle');assert.equal(checks,1);
  clock+=20000;assert.equal((await poll()).status,'idle');assert.equal(checks,1);
  clock+=20000;assert.equal((await poll()).status,'idle');assert.equal(checks,2);
  assert.equal(posts,3);
});

test('offline probe configuration does not initialize missing local worker state',t=>{
  const dir=folder(t),file=join(dir,'owner.json');
  writeFileSync(file,JSON.stringify({...owner,stateDirectory:dir}));
  assert.throws(()=>localSettings(file,{createState:false}),/unsafe_worker_state/);
  assert.equal(existsSync(join(dir,'notebooklm-worker')),false);
  const initialized=localSettings(file);
  assert.equal(localSettings(file,{createState:false}).dir,initialized.dir);
  assert.equal(existsSync(join(initialized.dir,'credential.local')),false);
});

test('probe recognizes only the exact no-work receipt and rejects credentials or unsupported endpoints',async()=>{
  const safe={status:'server_reachable',readOnly:true,startsNewWork:false};
  assert.deepEqual(await probeServer(async payload=>{
    assert.deepEqual(payload,{operation:'probe'});return safe;
  }),safe);
  for(const value of [null,{status:'idle'},{...safe,startsNewWork:true},{...safe,jobId:randomUUID()}])
    await assert.rejects(probeServer(async()=>value),/worker_probe_unverified/);
  for(const [status,reason] of [[401,'server_unauthorized'],[400,'worker_probe_rejected'],
    [404,'worker_probe_rejected'],[429,'worker_response_unavailable'],[503,'worker_response_unavailable']]){
    const post=transport(owner,'synthetic-token',async()=>Response.json({}, {status}));
    await assert.rejects(probeServer(post),new RegExp(reason));
  }
});

test('watch retries only pre-claim failures and never sends a claim during an idle or uncertain readiness poll',async()=>{
  const safe={status:'server_reachable',readOnly:true,startsNewWork:false};
  const observation=status=>({status,claimPerformed:false,startsNewWork:false});
  let calls=[],visits=0,phase='normal',clock=1000,visitedPhase=[];
  const post=async payload=>{
    calls.push(payload.operation);
    if(payload.operation==='probe'){
      if(phase==='offline')throw Error('Synthetic network outage');
      if(phase==='unauthorized')throw Error('server_unauthorized');
      return safe;
    }
    if(payload.operation==='ready_poll'){
      if(phase==='lost_poll')throw Error('Synthetic lost readiness reply');
      if(phase==='unknown_poll')return {status:'idle'};
      if(phase==='unresolved')return observation('reconciliation_required');
      return observation(phase==='lost_claim'?'work_available':'idle');
    }
    assert.equal(payload.operation,'claim');
    assert.equal(phase,'lost_claim');
    throw Error('Synthetic unknown claim outcome');
  };
  const poll=watchPoll(owner,post,async()=>{
    visits++;
    if(phase==='timeout')throw Object.assign(Error('synthetic timeout'),{name:'TimeoutError'});
    if(phase==='identity')throw Error('owner_account_unverified');
  },{now:()=>clock,onPhase:value=>visitedPhase.push(value)});
  phase='offline';
  assert.deepEqual(await poll(),{status:'server_waiting',reason:'worker_response_unavailable'});
  assert.deepEqual(await poll(),{status:'server_waiting',reason:'worker_response_unavailable'});
  assert.deepEqual(calls,['probe','probe']);assert.equal(visits,0);
  phase='normal';
  assert.equal((await poll()).status,'idle');
  assert.deepEqual(calls,['probe','probe','probe','ready_poll']);assert.equal(visits,1);
  phase='lost_poll';clock+=20000;
  assert.equal((await poll()).status,'server_waiting');
  assert.deepEqual(calls.slice(-2),['probe','ready_poll']);
  phase='normal';
  assert.equal((await poll()).status,'idle');assert.equal(visits,2);
  phase='timeout';clock+=40000;
  assert.deepEqual(await poll(),{status:'provider_waiting',reason:'provider_timeout'});
  assert.equal(calls.at(-1),'probe');
  phase='normal';
  assert.equal((await poll()).status,'idle');assert.equal(visits,4);
  phase='identity';clock+=40000;
  await assert.rejects(poll(),/owner_account_unverified/);
  assert.equal(calls.at(-1),'probe');
  phase='unknown_poll';
  await assert.rejects(poll(),/worker_poll_unverified/);
  assert.deepEqual(calls.slice(-2),['probe','ready_poll']);
  phase='unresolved';
  await assert.rejects(poll(),/worker_claim_reconciliation_required/);
  assert.deepEqual(calls.slice(-2),['probe','ready_poll']);
  phase='lost_claim';const before=calls.length;
  await assert.rejects(poll(),/Synthetic unknown claim outcome/);
  assert.deepEqual(calls.slice(before),['probe','ready_poll','claim']);
  assert.equal(visitedPhase.at(-1),'claim');
  phase='unauthorized';const denied=calls.length;
  await assert.rejects(poll(),/server_unauthorized/);
  assert.deepEqual(calls.slice(denied),['probe']);
  assert.equal(calls.filter(op=>op==='claim').length,1);
});

test('ready poll replies cannot include a lease or payload, and unsupported/auth failures stop',async()=>{
  for(const status of ['idle','work_available']){
    assert.equal(await observeWorkerReady(async payload=>{
      assert.deepEqual(payload,{operation:'ready_poll'});
      return {status,claimPerformed:false,startsNewWork:false};
    }),status);
  }
  for(const value of [null,{status:'idle'}, {status:'idle',claimPerformed:true,startsNewWork:false},
    {status:'idle',claimPerformed:false,startsNewWork:true},
    {status:'idle',claimPerformed:false,startsNewWork:false,jobId:randomUUID()}])
    await assert.rejects(observeWorkerReady(async()=>value),/worker_poll_unverified/);
  await assert.rejects(observeWorkerReady(async()=>({status:'reconciliation_required',claimPerformed:false,startsNewWork:false})),
    /worker_claim_reconciliation_required/);
  for(const [status,reason] of [[401,'server_unauthorized'],[400,'worker_poll_rejected'],
    [404,'worker_poll_rejected'],[429,'worker_response_unavailable'],[503,'worker_response_unavailable']]){
    const post=transport(owner,'synthetic-token',async()=>Response.json({}, {status}));
    await assert.rejects(observeWorkerReady(post),new RegExp(reason));
  }
});

test('local watch observation is bounded, fixed-code only and never certifies a running process',t=>{
  const dir=realpathSync(folder(t)),file=join(dir,'watch-observation.json');
  assert.deepEqual(readWatchObservation(dir),{status:'watch_observation_unavailable',readOnly:true,processVerified:false,startsNewWork:false});
  assert.equal(existsSync(file),false);
  writeWatchObservation(dir,'ready_poll','server_waiting','worker_response_unavailable',1000);
  assert.deepEqual(readWatchObservation(dir),{status:'watch_observation',readOnly:true,processVerified:false,startsNewWork:false,
    observation:{version:1,phase:'ready_poll',status:'server_waiting',reason:'worker_response_unavailable',observedAt:1000}});
  writeWatchObservation(dir,'claim','worker_unavailable','verification_incomplete',2000);
  const before=readFileSync(file);
  assert.throws(()=>writeWatchObservation(dir,'claim','worker_unavailable','SECRET_PROVIDER_URL',3000),/unsafe_worker_state/);
  assert.deepEqual(readFileSync(file),before);
  const report=readWatchObservation(dir);
  assert.equal(report.observation.phase,'claim');assert.equal(report.processVerified,false);
  assert.deepEqual(readFileSync(file),before);
  writeFileSync(file,JSON.stringify({...report.observation,extra:'SECRET_PROVIDER_URL'}));
  assert.equal(readWatchObservation(dir).status,'watch_observation_unavailable');
  assert(!JSON.stringify(readWatchObservation(dir)).includes('SECRET_PROVIDER_URL'));
});

test('page diagnostics expose a category without disclosing any Google URL or its parameters',()=>{
  const signin='https://accounts.google.com/v3/signin/identifier?continue=https%3A%2F%2Fexample.test';
  const choose='https://accounts.google.com/v3/signin/accountchooser?test=opaque';
  assert.equal(providerPage(signin,'notebook',notebookUrl),'google_sign_in_required');
  assert.equal(providerPage(choose,'notebook',notebookUrl),'google_account_selection_required');
  assert.equal(providerPage('https://notebook.google.com/u/1/?authuser=1','notebook',notebookUrl),'notebook_home');
  assert.equal(providerPage(notebookUrl,'notebook',notebookUrl),'target_notebook');
  assert.equal(providerPage('https://accounts.google.com.example.test/AccountChooser','notebook',notebookUrl),'other');
});
