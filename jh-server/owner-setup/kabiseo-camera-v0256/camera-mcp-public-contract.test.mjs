import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {AsyncLocalStorage} from 'node:async_hooks';
import {z} from 'zod';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createCameraHostIntegration} from './camera-host-integration.mjs';
import {BASE_CATALOG_DIGEST,CAMERA_TOOL,CAMERA_TOOL_V2,BINDING_JOB,CONFIG_JOB} from './camera-contract.mjs';
import {GOAL_TOOL} from './camera-goal.mjs';

// Build the real isolated Stage25 -> audio -> camera runtime first. Read its
// actual wrapper and command fence without importing or starting the server.
const runtimeFile=path.resolve(process.env.JH_CAMERA_METADATA_RUNTIME_PATH||
  path.join(import.meta.dirname,'../server-integration/server-kabiseo-camera-v0256-candidate.mjs'));
const runtime=readFileSync(runtimeFile,'utf8');
function section(start,end){
  assert.equal(runtime.split(start).length,2,`one generated ${start}`);
  const a=runtime.indexOf(start),b=runtime.indexOf(end,a);
  assert.ok(b>a,`generated boundary ${end}`);
  return runtime.slice(a,b);
}
const fenceSource=section('function jhRequireCommand56(','function jhCommandTool56(');
const wrapperSource=section('function jhCommandTool56(','const jhWorkflowTtl56=');
const commandId='b'.repeat(32),taskDigest='a'.repeat(64),device='fixture-camera-device';
const textResult=value=>({content:[{type:'text',text:JSON.stringify(value)}]});
const decode=result=>JSON.parse(result.content.find(x=>x.type==='text').text);
const baseArgs={command_id:commandId,camera_command_id:commandId,task_digest:taskDigest};

function commandWrapper(){
  const versions=new Map([[device,commandId]]),blocked=new Set();
  const context=new AsyncLocalStorage();
  const sandbox={z,Error,Map,Set,textResult,
    chooseDevice:()=>device,
    jhCommandVersion56:id=>versions.get(id)||null,
    jhCommandContext56:context,jhBlockedCommands56:blocked,jhMcpWorkflows56:new Map(),
    jhCommandCause41:()=> 'FIXTURE_COMMAND_CHANGED'};
  vm.createContext(sandbox);
  const api=vm.runInContext(`(()=>{${fenceSource}\n${wrapperSource}\nreturn {wrap:jhCommandTool56,require:jhRequireCommand56};})()`,sandbox);
  return {...api,versions,blocked};
}

async function fixture(t,answer=async()=>({result:{ok:false,code:'FIXTURE_SETTINGS_UNCONFIRMED'}})){
  const fence=commandWrapper(),secureCalls=[],handlerCalls=[],frameCalls=[];
  const server=new McpServer({name:'camera-contract-offline-fixture',version:'1'});
  const registerOAuthTool=(name,config,handler)=>{
    const scoped=fence.wrap(name,config,async(...args)=>{handlerCalls.push(name);return handler(...args);});
    server.registerTool(name,scoped.config,scoped.handler);
  };
  createCameraHostIntegration({getCatalogDigest:()=>BASE_CATALOG_DIGEST,now:()=>1000,
    runSecure:async request=>{
      const current=fence.require(device);
      secureCalls.push(request);
      return answer(request,current);
    },
    runSecureFrame:async request=>{frameCalls.push(request);return textResult({ok:false,code:'FIXTURE_FRAME_DISABLED'});}
  }).register({z,registerOAuthTool,textResult});
  registerOAuthTool('fixture_non_camera',{description:'Non-camera fixture.',inputSchema:{}},async()=>textResult({ok:false,code:'FIXTURE_ONLY'}));
  const client=new Client({name:'camera-contract-offline-client',version:'1'});
  const [clientTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async()=>{await client.close();await server.close();});
  return {client,fence,secureCalls,handlerCalls,frameCalls};
}

test('real generated runtime registers the reviewed camera modules without starting a listener',()=>{
  assert.ok(runtime.includes('jhCameraHost56.register({z,registerOAuthTool,textResult});'));
  assert.ok(runtime.includes('const scoped=jhCommandTool56(name,config,jhLearningHandler56(name,handler));'));
  assert.ok(runtime.includes('server.registerTool(name,{...scoped.config,securitySchemes:oauthSchemes56'));
  const moduleDir=path.resolve(path.dirname(runtimeFile),'../kabiseo-camera-v0256');
  for(const name of ['camera-goal.mjs','camera-host-integration.mjs'])
    assert.equal(readFileSync(path.join(moduleDir,name),'utf8'),readFileSync(path.join(import.meta.dirname,name),'utf8'));
  assert.ok(wrapperSource.includes('Start a NEW authorized camera device operation'));
  assert.ok(fenceSource.includes("throw Error('new_command_binding_required_or_discarded')"));
});

test('MCP tools/list exposes exact hexadecimal contracts and camera-only guidance semantics',async t=>{
  const {client,secureCalls,handlerCalls}=await fixture(t);
  const {tools}=await client.listTools();
  for(const name of [GOAL_TOOL,CAMERA_TOOL_V2]){
    const tool=tools.find(x=>x.name===name),properties=tool.inputSchema.properties;
    assert.equal(properties.task_digest.pattern,'^[a-f0-9]{64}$');
    assert.equal(properties.task_digest.minLength,64);
    assert.equal(properties.task_digest.maxLength,64);
    assert.match(properties.task_digest.description,/SHA-256/);
    assert.equal(properties.camera_command_id.pattern,'^[a-f0-9]{32}$');
    assert.equal(properties.camera_command_id.minLength,32);
    assert.equal(properties.camera_command_id.maxLength,32);
    assert.match(properties.camera_command_id.description,/actual current BEGIN_COMMAND commandId/);
    assert.ok(tool.inputSchema.required.includes('task_digest'));
    assert.ok(tool.inputSchema.required.includes('camera_command_id'));
    assert.equal(tool.inputSchema.required.includes('device_id'),false);
    assert.match(tool.description,/three physical movement lines in the final reply/);
    assert.match(tool.description,/unconfirmed/);
  }
  const goal=tools.find(x=>x.name===GOAL_TOOL);
  assert.equal(goal.title,'카비서 설정 상태·크기 전용 줌·세 줄 안내 연동');
  assert.deepEqual(goal.inputSchema.properties.action.enum,['frame','status','apply','start','stop']);
  assert.match(goal.description,/use action=status for signed settings metadata only/);
  assert.match(goal.description,/do not request frame, screenshot, OCR or image transfer/);
  assert.match(goal.description,/A status read alone does not apply settings/);
  assert.match(goal.description,/verified SUBJECT_SIZE_ONLY zoom apply under the existing zoom safety, AUTO\/manual-zoom and before\/after status readback checks/);
  assert.match(goal.inputSchema.properties.action.description,/verified SUBJECT_SIZE_ONLY zoom apply/);
  assert.match(goal.description,/frame or full-scene apply requires a separately explicit live-scene request/);
  for(const name of [GOAL_TOOL,CAMERA_TOOL,CAMERA_TOOL_V2]){
    const description=tools.find(x=>x.name===name).description;
    assert.match(description,/Repeating existing guidance/);
    assert.match(description,/explanation, development and completion reports are not new camera device operations/);
    assert.doesNotMatch(description,/Start each NEW user instruction/);
  }
  assert.equal(tools.find(x=>x.name==='fixture_non_camera').description,
    'Non-camera fixture. Start each NEW user instruction with life_android_workflow_link BEGIN_COMMAND; reuse command_id within that instruction.');
  assert.equal(secureCalls.length,0);
  assert.equal(handlerCalls.length,0);
});

test('direct MCP calls reject labels, uppercase and malformed IDs before any handler or device delegate',async t=>{
  const {client,secureCalls,handlerCalls,frameCalls}=await fixture(t);
  const invalid=[
    {task_digest:'example-task'},
    {task_digest:'A'.repeat(64)},
    {task_digest:'a'.repeat(63)},
    {task_digest:'g'.repeat(64)},
    {camera_command_id:'B'.repeat(32)},
    {camera_command_id:'b'.repeat(31)},
    {camera_command_id:'z'.repeat(32)}
  ];
  for(const name of [GOAL_TOOL,CAMERA_TOOL_V2]){
    const specific=name===GOAL_TOOL?{action:'status'}:{request_text:'일반 촬영 모드'};
    for(const change of invalid){
      const reply=await client.callTool({name,arguments:{...baseArgs,...specific,...change}});
      assert.equal(reply.isError,true,`${name} ${Object.keys(change)[0]}`);
      assert.match(reply.content[0].text,/Input validation error/);
    }
  }
  assert.equal(handlerCalls.length,0);
  assert.equal(secureCalls.length,0);
  assert.equal(frameCalls.length,0);
});

test('valid status keeps exact task binding and explicit failure without frame reads or replay',async t=>{
  const {client,secureCalls,frameCalls}=await fixture(t);
  const result=decode(await client.callTool({name:GOAL_TOOL,arguments:{...baseArgs,action:'status'}}));
  assert.deepEqual(result,{ok:false,code:'FIXTURE_SETTINGS_UNCONFIRMED'});
  assert.equal(secureCalls.length,1);
  assert.equal(frameCalls.length,0);
  assert.equal(secureCalls[0].jobType,'kabiseo_goal_status');
  assert.equal(secureCalls[0].effect,'READ_ONLY');
  assert.equal(secureCalls[0].args.task_digest,taskDigest);
  assert.equal(secureCalls[0].args.command_id,commandId);
  assert.equal(secureCalls[0].extra.commandId,commandId);
  assert.equal(secureCalls[0].args.device_id,undefined);
});

test('valid settings v2 retains binding preflight and never promotes an unconfirmed setting',async t=>{
  const {client,secureCalls,frameCalls}=await fixture(t,async request=>request.jobType===BINDING_JOB
    ?{targetDeviceId:device,result:{ok:true,sessionId:'fixture-session',rightWindowId:1}}
    :{targetDeviceId:device,result:{ok:false,resultVerified:false}});
  const result=decode(await client.callTool({name:CAMERA_TOOL_V2,arguments:{...baseArgs,request_text:'일반 촬영 모드'}}));
  assert.equal(result.ok,false);
  assert.equal(result.code,'CAMERA_SETTINGS_NOT_CONFIRMED');
  assert.deepEqual(secureCalls.map(x=>x.jobType),[BINDING_JOB,CONFIG_JOB]);
  assert.deepEqual(secureCalls.map(x=>x.effect),['READ_ONLY','WRITE_REVERSIBLE']);
  for(const request of secureCalls){
    assert.equal(request.args.task_digest,taskDigest);
    assert.equal(request.args.command_id,commandId);
  }
  assert.equal(frameCalls.length,0);
});

test('real MCP v2 success preserves the reference-first acceptance contract and legacy response',async t=>{
  const {client,secureCalls,frameCalls}=await fixture(t,async request=>request.jobType===BINDING_JOB
    ?{targetDeviceId:device,result:{ok:true,sessionId:'fixture-private-session',rightWindowId:7}}
    :{targetDeviceId:device,result:{ok:true,resultVerified:true,
      sessionId:'fixture-private-session',rightWindowId:7,mode:'fixture-private-mode',
      photoBytes:'fixture-private-photo'}});
  const reply=await client.callTool({name:CAMERA_TOOL_V2,
    arguments:{...baseArgs,request_text:'일반 촬영 모드'}});
  assert.notEqual(reply.isError,true);
  const receipt=decode(reply);
  // Public wire contract consumed by reference-first clients before they may
  // request an independent signed status. Do not derive it from server output.
  assert.deepEqual(receipt,{
    ok:true,accepted:true,code:'CAMERA_SETTINGS_ACCEPTED',
    userVisibleResult:false,automaticReplayAllowed:false,protocol:'kabiseo_camera_settings_v1'
  });
  assert.equal(Object.hasOwn(receipt,'resultVerified'),false);
  assert.equal(JSON.stringify(receipt).includes('fixture-private'),false);
  assert.deepEqual(secureCalls.map(x=>x.jobType),[BINDING_JOB,CONFIG_JOB]);
  assert.deepEqual(secureCalls.map(x=>x.effect),['READ_ONLY','WRITE_REVERSIBLE']);
  for(const request of secureCalls){
    assert.equal(request.args.task_digest,taskDigest);
    assert.equal(request.args.command_id,commandId);
  }
  assert.equal(frameCalls.length,0);

  const legacy=decode(await client.callTool({name:CAMERA_TOOL,
    arguments:{...baseArgs,request_text:'일반 촬영 모드'}}));
  assert.deepEqual(legacy,{ok:true,protocol:'kabiseo_camera_settings_v1'});
  assert.deepEqual(secureCalls.map(x=>x.jobType),[BINDING_JOB,CONFIG_JOB,BINDING_JOB,CONFIG_JOB]);
  assert.equal(frameCalls.length,0);
});

test('native ok without verified application never becomes a v2 acceptance receipt',async t=>{
  const {client,secureCalls,frameCalls}=await fixture(t,async request=>request.jobType===BINDING_JOB
    ?{targetDeviceId:device,result:{ok:true,sessionId:'fixture-session',rightWindowId:1}}
    :{targetDeviceId:device,result:{ok:true,accepted:true,code:'CAMERA_SETTINGS_ACCEPTED'}});
  const receipt=decode(await client.callTool({name:CAMERA_TOOL_V2,
    arguments:{...baseArgs,request_text:'일반 촬영 모드'}}));
  assert.deepEqual(receipt,{
    ok:false,code:'CAMERA_SETTINGS_NOT_CONFIRMED',protocol:'kabiseo_camera_settings_v1'
  });
  assert.equal(Object.hasOwn(receipt,'accepted'),false);
  assert.deepEqual(secureCalls.map(x=>x.jobType),[BINDING_JOB,CONFIG_JOB]);
  assert.equal(frameCalls.length,0);
});

test('generated command fence still rejects stale, absent and post-dispatch changed versions',async()=>{
  const fence=commandWrapper();let effects=0;
  const handler=async()=>{fence.require(device);effects++;return textResult({ok:false,code:'FIXTURE_ONLY'});};
  const {handler:wrapped}=fence.wrap(GOAL_TOOL,{inputSchema:{},description:''},handler);
  const stale=decode(await wrapped({command_id:'c'.repeat(32)}));
  assert.equal(stale.ok,false);
  assert.equal(stale.code,'new_command_binding_required_or_discarded');
  assert.equal(effects,0);
  fence.versions.clear();
  const absent=decode(await wrapped({command_id:commandId}));
  assert.equal(absent.code,'new_command_binding_required_or_discarded');
  assert.equal(effects,0);
  fence.versions.set(device,commandId);
  const afterDispatch=fence.wrap(GOAL_TOOL,{inputSchema:{},description:''},async()=>{
    fence.require(device);effects++;
    fence.versions.set(device,'d'.repeat(32));
    return textResult({ok:false,code:'FIXTURE_ONLY'});
  });
  const changed=decode(await afterDispatch.handler({command_id:commandId}));
  assert.equal(changed.code,'new_command_binding_required_or_discarded');
  assert.equal(changed.replayAllowed,false);
  assert.equal(effects,1);
});
