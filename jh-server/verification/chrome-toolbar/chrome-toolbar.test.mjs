// Run with node --test jh-server/verification/chrome-toolbar/chrome-toolbar.test.mjs. All inputs are synthetic.
import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';

// Review only. Verify the exact base and diffs before allowing Git to apply either
// change to a disposable copy. No deployment code imports this test.
const source=new URL('../../owner-setup/deployment/jh-screen-understanding/',import.meta.url);
const originals={
  "engine.mjs": "f18bcc9d67732620f3d8fd75afda647795fa1e9b7ebb7c7376911347d3954bbf",
  "jh-screen-mcp-patch.mjs": "dc236167de97c743e210dd52b79d49832c0cb7a10ab944abc47b6a9c57a07291",
  "normalize.mjs": "d42c7324b605634adae846d63f455e104bf27b7742149c3362eb34f954a48c72",
  "ocr-port.mjs": "02493fb96063d18865a14c4f1d84fa350d80642acfde822c5bdf3fc659c86f97"
};
const proposals={
  "engine.mjs": [
    "993f2d1d08ac79bf4b573ea1849e3bc1946f3bb2ede855c6635e7b823af361ee",
    "85c0db4fb9867571cbb17d6bb03b2eb55869e90f606eb95adbc2e67712086f70"
  ],
  "jh-screen-mcp-patch.mjs": [
    "c0bbb9dda11e0a4a96dcfe9794a804a557eda0eb5fa92c3b097e74c8287ac957",
    "13e333a7900f2a42eebb3324194ea6a261ddf0d763df226698d965a16c198bf8"
  ]
};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const work=await mkdtemp(join(tmpdir(),'jh-toolbar-review-'));
after(()=>rm(work,{recursive:true,force:true}));
const here=pathToFileURL(join(work,'engine.mjs'));
const temporary=new URL('./',here);
for(const [name,expected] of Object.entries(originals)){
  const body=await readFile(new URL(name,source));
  assert.equal(digest(body),expected,'Base changed. Review the new '+name);
  await writeFile(join(work,name),body,{flag:'wx',mode:0o600});
}
for(const [name,[patchHash,resultHash]] of Object.entries(proposals)){
  const patch=await readFile(new URL(name+'.patch',import.meta.url));
  assert.equal(digest(patch),patchHash,'Review diff changed for '+name);
  const env={...process.env};
  for(const key of Object.keys(env))if(/^GIT_/i.test(key))delete env[key];
  const nullFile=process.platform==='win32'?'NUL':'/dev/null';
  Object.assign(env,{GIT_CONFIG_GLOBAL:nullFile,GIT_CONFIG_NOSYSTEM:'1',
    GIT_ALLOW_PROTOCOL:'',GIT_CEILING_DIRECTORIES:tmpdir()});
  const options={cwd:work,env,input:patch,timeout:10000,windowsHide:true};
  execFileSync('git',['apply','--check','--whitespace=error','-'],options);
  execFileSync('git',['apply','--whitespace=error','-'],options);
  assert.equal(digest(await readFile(join(work,name))),resultHash,'Unexpected result for '+name);
}
const {ScreenUnderstandingEngine}=await import(here);
const {patchScreenUnderstandMcp56}=await import(new URL('jh-screen-mcp-patch.mjs',temporary));

const pkg='com.android.chrome';
const scope={kind:'screen_scope',package:pkg,windowId:'2',placement:'RIGHT',verifiedRightPane:true,
  workPaneSide:'RIGHT',verifiedWorkPane:true,workBounds:'500 0 1000 900',displayId:'0'};
const status={kind:'snapshot_status',code:'bounded_native_snapshot',restricted:'false'};
const bar={package:pkg,windowId:'2',displayId:'0',viewId:pkg+':id/url_bar',className:'android.widget.EditText',
  focused:'false',editable:'true',filled:'true',sensitive:'false',controlRole:'textbox',
  bounds:'520 40 970 100',text:'example.com'};
const page={...bar,viewId:'title',text:'Example Domain',editable:'false',bounds:'530 145 970 250'};
const rows=(node=bar,info=status,pane=scope)=>[pane,info,page,node];
function analyze(input=rows(),options={},engine=new ScreenUnderstandingEngine()){
  return engine.analyze({mode:'EVIDENCE',commandId:'e'.repeat(32),deviceKey:'fixture-device',
    trustKey:'fixture-trust',rows:input,...options});
}

test('a literal toolbar host references only a quote that the user requested',()=>{
  for(const text of ['example.com','https://sub.example.org/']){
    const reply=analyze(rows({...bar,text}),{query:text});
    assert.equal(reply.data.chromeAddressBarStatus,'VISIBLE_HOST_TEXT');
    assert.equal(reply.data.chromeOriginVerified,false);
    assert.ok(reply.references.includes(reply.data.chromeAddressBarRef));
    assert.equal(reply.observed.length,1);
    assert.equal(reply.observed[0].id,reply.data.chromeAddressBarRef);
    assert.equal(reply.observed[0].quote,text);
    assert.doesNotMatch(JSON.stringify(reply.data),/example/);
    assert.equal(reply.readOnly,true);
    assert.equal(reply.automaticClick,false);
    assert.equal(reply.automaticOcr,false);
  }
});

test('a query for only the title cannot return the toolbar host or a reference',()=>{
  const reply=analyze(rows(),{query:page.text});
  assert.equal(reply.data.chromeAddressBarRef,null);
  assert.doesNotMatch(JSON.stringify(reply),/example\.com/);
});

test('a fresh page cannot reuse the last reference, even if the body repeats the host',()=>{
  const engine=new ScreenUnderstandingEngine();
  const first=analyze(rows(),{},engine);
  assert.ok(first.data.chromeAddressBarRef);
  const next=analyze([scope,status,{...page,text:bar.text}],{},engine);
  assert.equal(next.data.chromeAddressBarRef,null);
});

const inaccessible=[
  ['other window',{windowId:'3'}],['other display',{displayId:'1'}],['other app',{package:'org.example.app'}],
  ['missing position',{bounds:''}],['outside pane',{bounds:'1 30 200 60'}],['editing',{focused:true}],
  ['unspecified focus',{focused:undefined}],['unspecified sensitivity',{sensitive:undefined}],
  ['unknown control',{kind:'other'}],['web content',{className:'android.webkit.WebView'}],
  ['typed web content',{kind:'accessibility',className:'android.webkit.WebView'}],
  ['not an editable native control',{editable:'false'}],
];
for(const [name,change] of inaccessible){
  test('no toolbar reference for '+name,()=>{
    const result=analyze(rows({...bar,...change}));
    assert.equal(result.data.chromeAddressBarRef,null);
    assert.equal(result.data.chromeOriginVerified,false);
  });
}

test('a sensitive address is absent from the complete reply',()=>{
  const reply=analyze(rows({...bar,sensitive:'true',text:'private.example'}));
  assert.equal(reply.data.chromeAddressBarRef,null);
  assert.doesNotMatch(JSON.stringify(reply),/private\.example/);
});

test('partial, restricted, conflicting or missing snapshot markers do not prove the address',()=>{
  for(const markers of [[],[status,status],[{...status,restricted:true}],[{...status,restricted:'unknown'}],
      [{...status,code:'accessibility_node_budget_reached'}]]){
    const {data}=analyze([scope,...markers,page,bar]);
    assert.equal(data.chromeAddressBarStatus,'INCOMPLETE');
    assert.equal(data.chromeAddressBarRef,null);
  }
});

test('a guided control label cannot serve as a host even when the label looks like one',()=>{
  for(const node of [bar,{...bar,kind:'accessibility',editable:false}]){
    const {data}=analyze(rows(node,{...status,code:'bounded_browser_snapshot'}));
    assert.equal(data.chromeAddressBarStatus,'CONTROL_LABEL_ONLY');
    assert.equal(data.chromeAddressBarRef,null);
  }
  assert.equal(analyze(rows({...bar,filled:false})).data.chromeAddressBarStatus,'CONTROL_LABEL_ONLY');
});

test('no host extraction from paths, hints, extra text, emails or query strings',()=>{
  for(const text of ['example.com/page','Search or type web address','example.com '+bar.viewId,
      'user@example.com','https://example.com/?q=1','example.com:8080','example.com#part']){
    const {data}=analyze(rows({...bar,text}));
    assert.equal(data.chromeAddressBarStatus,'NO_LITERAL_HOST');
    assert.equal(data.chromeAddressBarRef,null);
  }
});

test('reject other panes and ambiguous addresses, skip metadata outside Chrome evidence',()=>{
  assert.equal(analyze(rows(bar,status,{...scope,placement:'LEFT'})).ok,false);
  assert.equal(analyze([...rows(),bar]).data.chromeAddressBarRef,null);
  assert.equal(analyze(rows(bar,status,{...scope,workPaneSide:'LEFT'})).data.chromeAddressBarRef,null);
  assert.equal(analyze(rows(),{mode:'SUMMARY'}).data?.chromeAddressBarStatus,undefined);
  const other=rows().map(r=>r.package?{...r,package:'org.example.app'}:r);
  assert.equal(analyze(other).data?.chromeAddressBarStatus,undefined);
});

// Exercise the production source generator on a fixed stub. No server or phone is started.
const stub=`
import {createHash} from 'node:crypto';
const sha56=x=>createHash('sha256').update(x).digest('hex');
const z={enum:()=>null,string:()=>({max:()=>({optional:()=>null})})};
const textResult=x=>x;
const jobs=new Map();
let handler,request;
const registerOAuthTool=(name,_,fn)=>{if(typeof fn==='function')handler=fn};
const chooseDevice=()=>request.device;
const active56=()=>request.trust;
function jhRequireCommand56(){return request.command}
function mk(type,params,device){request.calls.push({type,params,device});return {}}
async function waitJob(){
  request.change(request);
  return request.done;
}
function createMcp(){
  registerOAuthTool("life_android_snapshot",{})
}
createMcp();
export function run(input){request=input;return handler({mode:'EVIDENCE'})}
`;

test('a read is bound to the original device, command, trust and session, without retries',async t=>{
  const generated=patchScreenUnderstandMcp56(stub);
  assert.throws(()=>patchScreenUnderstandMcp56(generated));
  const scratch=await mkdtemp(join(tmpdir(),'jh-screen-test-'));
  t.after(()=>rm(scratch,{recursive:true,force:true}));
  const module=join(scratch,'fixture.mjs');
  const local=generated.replaceAll('../deployment/jh-screen-understanding/',()=>temporary.href);
  await writeFile(module,local,{flag:'wx',mode:0o600});
  const {run}=await import(pathToFileURL(module));
  const changes=[
    ['unchanged',()=>{},null],
    ['selected device',r=>r.device='different','binding_changed'],
    ['target device',r=>r.done.targetDeviceId='different','binding_changed'],
    ['command',r=>r.command='f'.repeat(32),'binding_changed'],
    ['trust',r=>r.trust.trustId='different','binding_changed'],
    ['session',r=>r.trust.sessionId='different','binding_changed'],
    ['expired trust',r=>r.trust=null,'binding_changed'],
    ['wrong response session',r=>r.done.secureSessionId='different','session_unconfirmed'],
    ['missing result',r=>r.done=null,'completion_unavailable'],
    ['failure',r=>r.done.result.ok=false,'device_reported_failure'],
  ];
  for(const [label,change,reason] of changes){
    const input={calls:[],device:'fixture-device',trust:{trustId:'fixture-trust',sessionId:'fixture-session'},
      command:'e'.repeat(32),change,done:{status:'complete',targetDeviceId:'fixture-device',
        secureSessionId:'fixture-session',result:{ok:true,url:JSON.stringify(rows())}}};
    const reply=await run(input);
    assert.deepEqual(input.calls,[{type:'agent_snapshot',params:{},device:'fixture-device'}],label);
    if(reason===null)assert.equal(reply.data.chromeAddressBarStatus,'VISIBLE_HOST_TEXT');
    else{
      assert.equal(reply.ok,false,label);
      assert.equal(reply.reason,reason,label);
      assert.doesNotMatch(JSON.stringify(reply),/example|fixture|different/i,label);
    }
  }
});
