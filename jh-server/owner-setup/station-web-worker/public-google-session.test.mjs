import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {taskDigest} from '../station-web/contract.mjs';
import {searchUrl} from './browser.mjs';
import {createPublicGoogleSession,publicGoogleRequestAllowed,reservePublicPhoneInput} from './public-google-session.mjs';

function fixture(t,{cancelFails=false}={}) {
  let now = 1900000000000, url = 'https://www.google.com/sorry/index', epoch = 0, pixel = 1, sensitive = false;
  let width = 800, screenshotHook, actionHook;
  const calls = [], buffers = [], markers = new Set(), listeners = new Map();
  const task = {kind:'search',provider:'google',query:'서울 날씨',limit:2};
  const worker = {workerId:randomUUID(),hostname:'fixture-pc',adapter:'playwright-public-web-v1'};
  const job = {jobId:randomUUID(),lease:'a'.repeat(64),taskDigest:taskDigest(task),worker,expiresAt:now+120000};
  const expiresAt = now+60000, sessionId = randomUUID();
  const state = () => ({documentId:'fixture-document',epoch,url,sensitiveFocus:sensitive,width,height:600,scrollX:0,scrollY:0,scale:1});
  const main = {evaluate:async () => state()};
  const action = async(kind,...args) => {calls.push({kind,args}); await actionHook?.();};
  const page = {on:(name,fn) => listeners.set(name,fn),off:(name) => listeners.delete(name),mainFrame:() => main,frames:() => [main],
    url:() => url,screenshot:async () => {await screenshotHook?.(); const bytes = Buffer.from([255,216,pixel,255,217]); buffers.push(bytes); return bytes;},
    mouse:{click:(...args) => action('click',...args),wheel:(...args) => action('scroll',...args)},
    keyboard:{insertText:(...args) => action('text',...args),press:(...args) => action('key',...args)}};
  const observe = async () => ({url,challenge:url.includes('/sorry/'),text:url.includes('/search')?'Fixture results':'',
    links:url.includes('/search')?[{title:'Fixture',url:'https://www.naver.com/'}]:[]});
  const reserveInput = id => {if(markers.has(id))throw Error('phone_action_already_used');markers.add(id);};
  const session = createPublicGoogleSession({page,task,job,expiresAt,sessionId,trackerKey:'fixture-tracker',observe,clock:() => now,
    reserveInput,onCancel:async () => {calls.push({kind:'cancel'});if(cancelFails)throw Error('fixture close failed');}});
  t.after(() => session.close());
  const command = (action,override={}) => ({protocol:1,kind:'public_web',commandId:randomUUID(),channelId:'b'.repeat(64),
    jobId:job.jobId,taskDigest:job.taskDigest,sessionId,revision:1,expiresAt:now+20000,channelExpiresAt:expiresAt,action,...override});
  const frame = async () => {const result=await session.human(command({kind:'frame'}));assert.equal(result.status,'frame');return result.frame;};
  return {session,command,frame,task,job,calls,buffers,markers,
    setUrl:value => {url=value;},results:() => {url=searchUrl(task);},advance:value => {now+=value;},
    mutate:() => {epoch++;},pixel:() => {pixel++;},sensitive:() => {sensitive=true;},viewport:() => {width++;},
    screenshot:fn => {screenshotHook=fn;},action:fn => {actionHook=fn;},navigate:() => listeners.get('framenavigated')?.()};
}

test('public phone frames are private JPEG results and original search bindings are mandatory',async t => {
  const f=fixture(t), frame=await f.frame();
  assert.deepEqual(Object.keys(frame).sort(),['capturedAt','data','frameId','height','mimeType','width']);
  assert.equal(f.calls.length,0);assert(f.buffers.every(bytes => bytes.every(value => value===0)));
  for (const override of [{jobId:randomUUID()},{sessionId:randomUUID()},{taskDigest:'c'.repeat(64)},{revision:2},
    {channelExpiresAt:f.job.expiresAt},{expiresAt:f.job.expiresAt}]) {
    const result=await f.session.human(f.command({kind:'frame'},override));
    assert(['phone_session_changed','phone_input_rejected'].includes(result.reason));
  }
  assert.equal(f.calls.length,0);
});

for (const [name,change] of [
  ['old frame age',f=>f.advance(10001)],['hidden DOM generation',f=>f.mutate()],['changed pixels',f=>f.pixel()],
  ['viewport change',f=>f.viewport()],['frame navigation',f=>f.navigate()],
]) test('input rejects ' + name + ' before any effect',async t => {
  const f=fixture(t),frame=await f.frame();change(f);
  const result=await f.session.human(f.command({kind:'click',frameId:frame.frameId,x:10,y:10}));
  assert.equal(result.reason,'phone_stale_frame');assert.equal(f.calls.length,0);assert.equal(f.markers.size,0);
});

test('input requires its latest frame, stays in challenge mode and executes a command once',async t => {
  const f=fixture(t);
  assert.equal((await f.session.human(f.command({kind:'click',frameId:'c'.repeat(64),x:1,y:1}))).reason,'phone_not_in_user_control');
  const frame=await f.frame(),command=f.command({kind:'click',frameId:frame.frameId,x:10,y:10});
  const result=await f.session.human(command);assert.equal(result.status,'frame');
  assert.equal(f.calls.length,1);assert.equal(f.markers.size,1);
  assert.equal((await f.session.human(command)).reason,'phone_action_already_used');
  assert.equal((await f.session.human(f.command({kind:'click',frameId:frame.frameId,x:10,y:10}))).reason,'phone_stale_frame');
  assert.equal(f.calls.length,1);
});

test('password/OTP/card focus rejects typed input even inside a challenge page',async t => {
  const f=fixture(t);f.sensitive();const frame=await f.frame();
  const result=await f.session.human(f.command({kind:'text',frameId:frame.frameId,text:'private-never-echo'}));
  assert.equal(result.reason,'phone_input_rejected');assert.equal(f.calls.length,0);
  assert(!JSON.stringify(result).includes('private-never-echo'));
});

test('a fresh result page is view-only until an explicit acknowledged Resume',async t => {
  const f=fixture(t);await f.frame();
  assert.equal((await f.session.human(f.command({kind:'resume'}))).reason,'phone_not_in_user_control');
  f.results();const frame=await f.frame();
  assert.equal(f.session.decision,null);
  assert.equal((await f.session.human(f.command({kind:'click',frameId:frame.frameId,x:10,y:10}))).reason,'phone_not_in_user_control');
  const result=await f.session.human(f.command({kind:'resume'}));assert.equal(result.status,'resumed');
  assert.equal(f.session.decision,'resume_pending');assert.equal(f.calls.length,0);
  f.session.accepted(result);assert.equal(f.session.decision,'resumed');
});

test('a different query, login route or external page never resumes or accepts input',async t => {
  const f=fixture(t);
  for (const url of ['https://www.google.com/search?q=different','https://accounts.google.com/signin',
    'https://www.google.com/accounts/delete','https://merchant.example/checkout']) {
    f.setUrl(url);
    assert.equal((await f.session.human(f.command({kind:'resume'}))).reason,'phone_not_in_user_control');
  }
  assert.equal(f.calls.length,0);
});

test('expiry, closed session, abort and different phone channel fail closed',async t => {
  const f=fixture(t);await f.frame();
  assert.equal((await f.session.human(f.command({kind:'frame'},{channelId:'d'.repeat(64)}))).reason,'phone_busy');
  const stop=new AbortController();stop.abort();
  assert.equal((await f.session.human(f.command({kind:'frame'}),{signal:stop.signal})).reason,'phone_command_expired');
  f.advance(60000);
  assert.equal((await f.session.human(f.command({kind:'frame'},{channelExpiresAt:f.job.expiresAt}))).reason,'phone_expired');
  f.session.close();assert.equal(f.calls.length,0);
});

test('owner cancel revokes local input and cannot be followed by Resume',async t => {
  const f=fixture(t),result=await f.session.human(f.command({kind:'cancel'}));
  assert.equal(result.status,'cancelled');assert.equal(f.session.decision,'cancelled');
  f.results();assert.equal((await f.session.human(f.command({kind:'resume'}))).reason,'phone_not_in_user_control');
  assert.deepEqual(f.calls,[{kind:'cancel'}]);
});

test('owner Cancel supersedes an unacknowledged Resume and a late ACK cannot revive it',async t => {
  const f=fixture(t);f.results();const resume=f.command({kind:'resume'});
  const result=await f.session.human(resume);assert.equal(result.status,'resumed');assert.equal(f.session.decision,'resume_pending');
  assert.equal((await f.session.human(resume)).reason,'phone_not_in_user_control');
  const cancel=f.command({kind:'cancel'});assert.equal((await f.session.human(cancel)).status,'cancelled');
  f.session.accepted(result);assert.equal(f.session.decision,'cancelled');
  assert.equal((await f.session.human(cancel)).reason,'phone_not_in_user_control');
  assert.equal((await f.session.human(f.command({kind:'cancel'}))).reason,'phone_not_in_user_control');
  assert.deepEqual(f.calls,[{kind:'cancel'}]);assert.equal(f.markers.size,0);assert.equal(f.session.manualInput,false);
});

test('a saved Resume ACK cannot extend an expired or closed Google session',async t => {
  for(const end of ['expired','closed']) {
    const f=fixture(t);f.results();const result=await f.session.human(f.command({kind:'resume'}));
    if(end==='expired')f.advance(60000);else f.session.close();
    f.session.accepted(result);assert.equal(f.session.decision,'resume_pending');assert.equal(f.calls.length,0);
  }
});

test('post-input observation failure latches uncertainty and never replays the effect',async t => {
  const f=fixture(t),frame=await f.frame();f.action(() => {throw Error('fixture-disconnect');});
  const result=await f.session.human(f.command({kind:'click',frameId:frame.frameId,x:1,y:1}));
  assert.deepEqual(result,{status:'outcome_unknown',reason:'phone_outcome_unknown'});
  assert.equal((await f.session.human(f.command({kind:'resume'}))).reason,'phone_outcome_unknown');
  assert.equal(f.calls.length,1);assert.equal(f.session.manualInput,false);
  assert.equal((await f.session.human(f.command({kind:'cancel'}))).status,'cancelled');
});

test('cancel revokes input immediately but reports unknown when browser closure cannot be confirmed',async t=>{
  const f=fixture(t,{cancelFails:true});await f.frame();
  assert.deepEqual(await f.session.human(f.command({kind:'cancel'})),{status:'outcome_unknown',reason:'phone_outcome_unknown'});
  assert.equal(f.session.decision,'cancelled');assert.equal(f.session.manualInput,false);
  assert.equal((await f.session.human(f.command({kind:'resume'}))).reason,'phone_not_in_user_control');
  assert.deepEqual(f.calls,[{kind:'cancel'}]);
});

test('unstable captures and pixel changes during input check are not silently refreshed',async t => {
  const f=fixture(t);f.screenshot(() => f.pixel());
  assert.equal((await f.session.human(f.command({kind:'frame'}))).reason,'phone_stale_frame');
  assert.equal(f.calls.length,0);
});

test('public request guard preserves exact query and existing hosts without checkout/auth/POST authority',() => {
  const task={kind:'search',provider:'google',query:'test',limit:1},search=searchUrl(task);
  assert(publicGoogleRequestAllowed(search,task,{navigation:true,mainFrame:true}));
  assert(!publicGoogleRequestAllowed(search.replace('q=test','q=other'),task,{navigation:true,mainFrame:true}));
  for (const url of ['https://accounts.google.com/signin','https://www.google.com/accounts/delete',
    'https://www.google.com/sorry/accounts/delete','https://consent.google.com/login',
    'https://www.google.com/sorry/index?continue='+encodeURIComponent('https://www.google.com/search?q=other'),
    'https://merchant.example/checkout','http://www.google.com/sorry/index','https://127.0.0.1/sorry/index'])
    assert(!publicGoogleRequestAllowed(url,task,{navigation:true,mainFrame:true,manualInput:true}));
  assert(!publicGoogleRequestAllowed(search,task,{method:'POST',manualInput:true}));
  const challenge='https://www.google.com/sorry/index',captcha='https://www.google.com/recaptcha/api2/reload';
  assert(!publicGoogleRequestAllowed(challenge,task,{method:'POST',navigation:true,mainFrame:true}));
  assert(publicGoogleRequestAllowed(challenge,task,{method:'POST',navigation:true,mainFrame:true,manualInput:true}));
  assert(publicGoogleRequestAllowed(captcha,task,{method:'POST',manualInput:true}));
  assert(!publicGoogleRequestAllowed(captcha,task,{method:'DELETE',manualInput:true}));
});

test('durable input markers contain only the command ID and reject reuse across process instances',t => {
  const directory=mkdtempSync(join(tmpdir(),'jh-public-phone-'));t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const id=randomUUID();reservePublicPhoneInput(directory,id);
  const path=join(directory,'public-phone-inputs');assert.deepEqual(readdirSync(path),[id+'.json']);
  assert.deepEqual(JSON.parse(readFileSync(join(path,id+'.json'),'utf8')),{version:1,commandId:id});
  assert.throws(()=>reservePublicPhoneInput(directory,id),/phone_action_already_used/);
});
