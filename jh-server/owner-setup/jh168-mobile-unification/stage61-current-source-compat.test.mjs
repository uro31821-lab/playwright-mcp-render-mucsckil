import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildCleanRestartRelease56} from '../deployment/durable-clean-restart-news-review-entry.mjs';
import {patchStage61MobileRuntime56,reverseStage61MobileRuntime56} from './stage61-mobile-runtime-patch.mjs';
import {buildStage25PendingOperatorEntrypoint56} from './stage25-live-operator-followup-entry.mjs';

const ROOT=path.resolve(import.meta.dirname,'..');
const raw=readFileSync(new URL('../../server.mjs',import.meta.url),'utf8');
const oldEnv={...process.env};

async function withSyntheticEnv(fn){
  process.env.CI='true';
  process.env.NODE_ENV='test';
  process.env.JH_OWNER_DEFER_LISTEN='1';
  process.env.JH_MOBILE_WEB_13_MODE='EXPLICIT_SIGNED_ANDROID_RIGHT_13_V1';
  try{return await fn();}
  finally{
    for(const key of Object.keys(process.env))if(!(key in oldEnv))delete process.env[key];
    for(const [key,value] of Object.entries(oldEnv))process.env[key]=value;
  }
}

async function buildCurrentMobileRuntime(){
  return withSyntheticEnv(async()=>{
    const generated=buildCleanRestartRelease56();
    const release=await import(pathToFileURL(generated.file).href+'?stage61base='+generated.sha256);
    const built=release.buildDurableRoutedOperationalEntrypoint(ROOT);
    const syntax=spawnSync(process.execPath,['--check',built.runtimeFile],{encoding:'utf8'});
    assert.equal(syntax.status,0,syntax.stderr||syntax.stdout||'base generated runtime syntax failed');
    await import(pathToFileURL(built.runtimeFile).href+'?stage61baseimport='+built.candidateSha256);
    return readFileSync(built.runtimeFile,'utf8');
  });
}

const current=await buildCurrentMobileRuntime();

test('current reviewed base runtime remains compatible and does not pre-apply Stage61',()=>{
  for(const marker of [
    'async function jhMobileWebFollow56(',
    'async function jhMobileWebRead56(',
    'function secureCall56(',
    'const cuSchema56={',
    'MOBILE_REQUEST_ID_REQUIRED',
    'automaticReplay:false'
  ]) assert.ok(current.includes(marker),marker);
  assert.equal(current.includes('const jhStage61Host56=createStage61HostAdapter('),false);
});

test('Stage61 final overlay applies and reverses byte-for-byte on current reviewed base runtime',()=>{
  const patched=patchStage61MobileRuntime56(current);
  assert.notEqual(patched,current);
  assert.equal(reverseStage61MobileRuntime56(patched),current);
  assert.equal((patched.match(/stage61_route_token/g)||[]).length>=2,true);
  assert.equal((patched.match(/createStage61HostAdapter/g)||[]).length,2);
  assert.ok(patched.includes('stage61NextProvider'));
  assert.ok(patched.includes('ACTION_APPROVAL_REQUEST'));
  assert.ok(patched.includes('SCREEN_CONSENT_STATUS'));
});

test('Stage61 final overlay changes only bounded mobile and Computer Use routing anchors',()=>{
  const patched=patchStage61MobileRuntime56(current);
  assert.ok(patched.startsWith('import {createStage61HostAdapter}'));
  assert.equal(patched.split('registerOAuthTool("life_web_navigate"').length-1,1);
  assert.equal(patched.split('registerOAuthTool("life_android_execute_computer_action"').length-1,1);
  assert.equal(patched.split('jhStage61BeforeWeb56').length-1,2);
  assert.equal(patched.split('jhStage61PrepareComputer56').length-1,3); // definition, generic route, dedicated voice admission
  assert.throws(()=>patchStage61MobileRuntime56(patched));
});

test('Stage61 refuses raw server before reviewed mobile composition',()=>{
  assert.throws(()=>patchStage61MobileRuntime56(raw),/STAGE61_MOBILE_RUNTIME_PREREQUISITES_MISSING/);
});

test('full pending-approval and Stage25 production overlay chain ends with exactly one Stage61 layer',async()=>{
  await withSyntheticEnv(async()=>{
  const env={
    CI:'true',
    NODE_ENV:'test',
    JH_OWNER_DEFER_LISTEN:'1',
    JH_MOBILE_WEB_13_MODE:'EXPLICIT_SIGNED_ANDROID_RIGHT_13_V1',
    JH_STAGE26_SIGNED_COMPLETION_ACK:'EXPLICIT_IDENTICAL_SIGNED_RESULT_V1',
    JH_STAGE40_OWNER_ADMISSION_DIAGNOSTICS:'EXPLICIT_ORIGINAL_OWNER_REASON_V1',
    JH_STAGE41_COMMAND_LIFECYCLE_DIAGNOSTICS:'EXPLICIT_SIGNED_COMMAND_CAUSE_V1',
    JH_STAGE44_DEVICE_FOCUS:'EXPLICIT_SIGNED_WORKFLOW_FOCUS_V1',
    JH_MOBILE13_COMMAND_DIAGNOSTICS:'EXPLICIT_OWNER_DEVICE_READ_ONLY_V1'
  };
  const built=await buildStage25PendingOperatorEntrypoint56(ROOT,env);
  const runtime=readFileSync(built.runtimeFile,'utf8');
  assert.equal(built.stamp.stage61ApprovalRouting,true);
  assert.equal(runtime.split('const jhStage61Host56=createStage61HostAdapter(').length-1,1);
  assert.equal(runtime.split('stage61_route_token:z.string().optional()').length-1,1);
  assert.equal(runtime.split('const jhStage61TaskRoute56=new Map();').length-1,1);
  assert.ok(runtime.includes('STAGE61_ROUTE_TASK_BINDING_MISMATCH'));
  assert.ok(runtime.indexOf('const jhStage61Host56=createStage61HostAdapter(') < runtime.indexOf('function secureCall56('));
  for(const marker of [
    'pendingApprovalReceipts56',
    'jhSplitFollowupReceipts56',
    'computerExecutionReceipts56',
    'jhOwnerAdmissionNote40',
    'jhCommandCauses41',
    'jhFocus44',
    'commandDiagnostics'
  ]) assert.ok(runtime.includes(marker),marker);
  const syntax=spawnSync(process.execPath,['--check',built.runtimeFile],{encoding:'utf8'});
  assert.equal(syntax.status,0,syntax.stderr||syntax.stdout||'full Stage25 runtime syntax failed');
  await import(pathToFileURL(built.runtimeFile).href+'?stage61final='+built.stamp.runtimeSha256);
  });
});

import {createHash,randomBytes} from 'node:crypto';
import {runInNewContext} from 'node:vm';
test('JHV1 requires a bound command and an exact phone workflow receipt, never replays',async()=>{
  const host=patchStage61MobileRuntime56(current);
  const handler=host.split('registerOAuthTool("life_android_screen_consent_request",')[1].split('},async(args)=>')[1].split('600000)}));')[0]+'600000)})';
  const source=name=>{
    const start=host.indexOf('function '+name+'(');
    assert.ok(start>=0);
    const indent=host.slice(host.lastIndexOf('\n',start)+1,start).match(/^ */)[0];
    const end=host.indexOf('\n'+indent+'}',start);
    return host.slice(start,end)+ '\n}';
  };
  const sha56=s=>createHash('sha256').update(s).digest('hex');
  const device='test',task=sha56('task'),stamp='000000000123';
  const auth={sessionId:'test-session',deviceDigest:sha56(device),ownerDigest:sha56('owner'),trustId:'t'.repeat(32)};
  const scope=['JH256/VOICE/SCREEN_PROMPT/v1',auth.sessionId,auth.deviceDigest,task,stamp].join('|');
  const args={device_id:device,task_digest:task,run_digest:'4a485631'+stamp+sha56(scope).slice(0,44),ttl_ms:60000};
  let count=0,command='a'.repeat(32),tamper=false,allowed=true;
  const workflows=new Map();
  const ctx={sha56,randomBytes,devices:new Map([[device,{...auth,secureBridgeVersion:56}]]),
    chooseDevice:()=>device,active56:()=>auth,SECURE56_JOB_MS:30000,
    textResult:v=>v,jhVoiceLastCommand56:new Map(),jhMcpWorkflows56:workflows,
    jhStage61PrepareComputer56:()=>allowed?{ok:true}:{ok:false,result:{code:'DENIED'}},
    jhRequireCommand56:()=>command,jhPersistWorkflows56:()=>{},jhWorkflowRuntimeDigest56:'test',
    secureCall56:()=>({code:'ordinary'}),mk:(type,p,targetDeviceId)=>{
      count++;
      assert.equal(type,'computer_use_screen_consent_request');
      assert.equal(p.secureRequestedEffect,'REVERSIBLE_WRITE');
      assert.equal(p.runDigest,args.run_digest);
      assert.equal(workflows.get(p.workflowId).commandId,command);
      return {...p,id:'test-job',status:'queued',secureSessionId:auth.sessionId,targetDeviceId};
    },waitJob:async j=>({status:'complete',result:{ok:true,code:'VOICE_LAUNCH_REQUESTED',
      jhMcpWorkflow:{...j,jobId:tamper?'other':j.id}}})};
  const invoke=runInNewContext([source('jhTrustedBindingMatches56'),source('computerPayload56'),
    host.split('\n').find(l=>l.startsWith('function jhRequireWorkflow56(')),
    'async '+source('jhWorkflowStep56'),'async(args)=>'+handler].join('\n'),ctx);
  assert.equal((await invoke({...args,run_digest:sha56('normal')})).code,'ordinary');
  assert.equal((await invoke({...args,task_digest:sha56('other')})).code,'VOICE_SCOPE_REJECTED');
  assert.equal((await invoke({...args,ttl_ms:90000})).code,'VOICE_SCOPE_REJECTED');
  allowed=false;
  assert.equal((await invoke(args)).code,'DENIED');
  assert.equal(count,0);
  allowed=true;
  const response=await invoke(args);
  assert.equal(response.code,'VOICE_LAUNCH_REQUESTED');
  assert.equal(response.androidConsentRequired,true);
  assert.equal(response.sessionStartVerified,false);
  assert.equal((await invoke(args)).code,'VOICE_DUPLICATE');
  assert.equal(count,1);
  tamper=true;command='b'.repeat(32);
  assert.equal((await invoke(args)).code,'VOICE_DISPATCH_UNCONFIRMED');
  assert.equal((await invoke(args)).code,'VOICE_DUPLICATE');
  assert.equal(workflows.size,0);
  assert.equal(count,2);
});
