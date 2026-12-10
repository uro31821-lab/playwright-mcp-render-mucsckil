import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {taskDigest} from '../station-web/contract.mjs';
import {searchUrl} from './browser.mjs';
import {executeInteractiveGoogle} from './interactive-google.mjs';
import {createPublicPhoneClient} from './public-phone-client.mjs';
import {runOne} from './worker.mjs';

function fixture(t,{challenge=true,emptyResults=false,lostResume=false,httpRedirects=false,browserChannel='chrome',gotoError}={}) {
  const now=1900000000000,clock=()=>now,dir=mkdtempSync(join(tmpdir(),'jh-google-flow-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const task={kind:'search',provider:'google',query:'제주 날씨',limit:2};
  const worker={workerId:randomUUID(),hostname:'fixture-pc',adapter:'playwright-public-web-v1'};
  const job={status:'claimed',jobId:randomUUID(),lease:'a'.repeat(64),taskDigest:taskDigest(task),task,worker,
    claimedAt:now,expiresAt:now+120000};
  let url='about:blank',closed=false,epoch=0,offered,privateResult,visits=0,front=0,proxyClosed=0,contextClosed=0;
  const controller=new AbortController(),pending=[],posts=[],inputs=[],routes=[],requests=[];
  const observation=()=>({title:challenge?'Verify':'Search fixture',text:challenge||emptyResults?'':'Public fixture result',challenge,
    links:challenge||emptyResults?[]:[{title:'Allowed',url:'https://www.naver.com/'},{title:'Filtered',url:'https://example.com/'}]});
  const main={evaluate:async()=>({documentId:'fixture',epoch,url,sensitiveFocus:false,width:800,height:600,scrollX:0,scrollY:0,scale:1})};
  async function navigate(target,method,status,location) {
    requests.push({url:target,method});let result;
    await routes[0]({request:()=>({url:()=>target,method:()=>method,isNavigationRequest:()=>true,frame:()=>main}),
      fetch:async options=>{assert.equal(options.maxRedirects,0);assert.equal(options.maxRetries,0);
        return {status:()=>status,url:()=>target,headers:()=>location?{location}:{'content-type':'text/html'},
          body:async()=>Buffer.from('fixture document'),dispose:async()=>{}};},
      fulfill:async value=>{result=value;},abort:async()=>{throw Error('fixture unexpected route rejection');}});
    if(result?.status!==204)url=target;
    return result;
  }
  const page={on(){},off(){},mainFrame:()=>main,frames:()=>[main],isClosed:()=>closed,url:()=>url,
    bringToFront:async()=>{front++;},goto:async target=>{
      visits++;
      if(gotoError)throw gotoError;
      if(httpRedirects) {
        const redirect=challenge&&target===searchUrl(task)?'/sorry/index':null;
        const result=await navigate(target,'GET',redirect?302:challenge?429:200,redirect);
        if(result?.status===204)throw Error('net::ERR_ABORTED');
      } else url=challenge?'https://www.google.com/sorry/index':target;
    },
    evaluate:async()=>observation(),screenshot:async()=>Buffer.from([255,216,challenge?1:2,255,217]),
    mouse:{click:async(...args)=>{inputs.push({kind:'click',args});challenge=false;
      if(httpRedirects)await navigate(url,'POST',302,searchUrl(task));else url=searchUrl(task);epoch++;},wheel:async()=>{}},
    keyboard:{insertText:async()=>{},press:async()=>{}}};
  const context={routeWebSocket:async()=>{},addInitScript:async()=>{},newPage:async()=>page,on(){},
    route:async(pattern,handler)=>{routes.push(handler);},close:async()=>{contextClosed++;closed=true;}};
  const chromium={launch:async options=>{
    assert.equal(options.headless,false);assert.equal(options.channel,browserChannel);
    return {newContext:async()=>context,close:async()=>{closed=true;}};
  }};
  const post=async input=>{
    posts.push(structuredClone(input));
    if(input.operation==='offer') {offered=input;return {status:'offered',jobId:input.jobId,sessionId:input.sessionId,expiresAt:input.expiresAt};}
    if(input.operation==='poll')return pending.shift()??{status:'idle'};
    if(input.operation==='complete'){privateResult=input.result;if(lostResume&&input.result.status==='resumed')throw Error('lost');return {status:'accepted',commandId:input.commandId};}
    if(input.operation==='close')return {status:'closed'};
    assert.fail('unexpected private operation');
  };
  const client=createPublicPhoneClient({worker,post,clock});t.after(()=>client.close());
  const command=action=>({protocol:1,kind:'public_web',commandId:randomUUID(),channelId:'b'.repeat(64),jobId:job.jobId,
    taskDigest:job.taskDigest,sessionId:offered.sessionId,revision:1,expiresAt:now+20000,channelExpiresAt:offered.expiresAt,action});
  const owner=async action=>{pending.push({status:'command',command:command(action)});await client.one();return privateResult;};
  const options={chromium,signal:controller.signal,job,deadlineAt:now+90000,settings:{dir,browserChannel},publicPhone:client,clock,
    proxyFactory:async()=>({url:'http://127.0.0.1:1',close:()=>{proxyClosed++;}})};
  return {task,job,options,controller,owner,posts,inputs,routes,requests,
    get offered(){return offered;},get visits(){return visits;},get front(){return front;},get contextClosed(){return contextClosed;},get proxyClosed(){return proxyClosed;},
    setResults(){challenge=false;url=searchUrl(task);epoch++;}};
}

test('Google challenge goes to the same claimed job, owner solves it, explicit Resume reads once and closes private state',async t=>{
  const f=fixture(t);let step=0,frame;
  const output=await executeInteractiveGoogle(f.task,{...f.options,delayFn:async()=>{
    ++step;
    assert.equal(f.offered.jobId,f.job.jobId);assert.equal(f.offered.taskDigest,f.job.taskDigest);assert.equal(f.offered.lease,f.job.lease);
    if(step===1){frame=(await f.owner({kind:'frame'})).frame;}
    else if(step===2){assert.equal((await f.owner({kind:'click',frameId:frame.frameId,x:10,y:10})).status,'frame');}
    else if(step===3){assert.equal((await f.owner({kind:'resume'})).status,'resumed');}
    else assert.fail('unexpected retry');
  }});
  assert.equal(step,3);assert.equal(f.visits,1);assert.equal(f.front,0);assert.equal(f.inputs.length,1);
  assert.deepEqual(output.pages[0].links,[{title:'Allowed',url:'https://www.naver.com/'}]);
  assert.equal(f.posts.filter(p=>p.operation==='offer').length,1);assert.equal(f.posts.filter(p=>p.operation==='close').length,1);
  assert.equal(f.contextClosed,1);assert.equal(f.proxyClosed,1);
});

test('actual routed /search to /sorry and owner POST to same-query redirect finish on the real search URL only after Resume',async t=>{
  const f=fixture(t,{httpRedirects:true});let step=0,frame,beforeResume;
  const result=await executeInteractiveGoogle(f.task,{...f.options,delayFn:async()=>{
    ++step;
    if(step===1)frame=(await f.owner({kind:'frame'})).frame;
    else if(step===2)assert.equal((await f.owner({kind:'click',frameId:frame.frameId,x:10,y:10})).status,'frame');
    else if(step===3){beforeResume=f.visits;assert.equal((await f.owner({kind:'resume'})).status,'resumed');}
    else assert.fail('unexpected automatic retry');
  }});
  assert.equal(result.pages[0].url,searchUrl(f.task));assert.equal(step,3);assert.equal(f.visits,beforeResume);
  assert.deepEqual(f.requests.map(request=>request.method),['GET','GET','POST','GET']);
  assert.equal(f.requests[0].url,searchUrl(f.task));assert.equal(f.requests[3].url,searchUrl(f.task));
  assert.equal(f.posts.filter(post=>post.operation==='offer').length,1);assert.equal(f.offered.jobId,f.job.jobId);
});

test('spontaneously cleared challenge does not return without explicit owner Resume',async t=>{
  const f=fixture(t);let steps=0;
  await assert.rejects(executeInteractiveGoogle(f.task,{...f.options,delayFn:async()=>{
    ++steps;if(steps===1)f.setResults();else f.controller.abort();
  }}),/web_challenge_required/);
  assert.equal(steps,2);assert.equal(f.visits,1);assert.equal(f.inputs.length,0);
});

test('lost private Resume ACK cannot release results or replay a command',async t=>{
  const f=fixture(t,{lostResume:true});let steps=0;
  await assert.rejects(executeInteractiveGoogle(f.task,{...f.options,delayFn:async()=>{
    ++steps;
    if(steps===1){f.setResults();await f.owner({kind:'resume'});}
    else f.controller.abort();
  }}),/web_challenge_required/);
  assert.equal(steps,2);assert.equal(f.posts.filter(p=>p.operation==='complete').length,1);assert.equal(f.visits,1);
});

test('owner cancellation closes the browser and cannot submit a second search',async t=>{
  const f=fixture(t);
  await assert.rejects(executeInteractiveGoogle(f.task,{...f.options,delayFn:async()=>{
    assert.equal((await f.owner({kind:'cancel'})).status,'cancelled');
  }}),/web_cancelled/);
  assert.equal(f.visits,1);assert.equal(f.inputs.length,0);assert.equal(f.proxyClosed,1);
});

test('receiver without the public phone route reports challenge instead of requiring a workstation action',async t=>{
  const f=fixture(t);
  await assert.rejects(executeInteractiveGoogle(f.task,{...f.options,publicPhone:undefined,delayFn:async()=>assert.fail('no PC wait')}),/web_challenge_required/);
  assert.equal(f.posts.length,0);assert.equal(f.visits,1);
});

test('unchallenged original public query still returns without a phone channel',async t=>{
  const f=fixture(t,{challenge:false});
  const result=await executeInteractiveGoogle(f.task,{...f.options,delayFn:async()=>assert.fail('no wait')});
  assert.equal(result.pages.length,1);assert.equal(f.posts.length,0);assert.equal(f.visits,1);
});

test('Google uses the configured Edge channel for the original search instead of requiring Chrome',async t=>{
  const f=fixture(t,{challenge:false,browserChannel:'msedge'});
  const result=await executeInteractiveGoogle(f.task,{...f.options,delayFn:async()=>assert.fail('no wait')});
  assert.equal(result.pages[0].url,searchUrl(f.task));
  assert.equal(f.visits,1);assert.equal(f.front,0);assert.equal(f.posts.length,0);
});

test('unsupported browser configuration is rejected before starting a proxy or browser',async t=>{
  const f=fixture(t,{challenge:false});
  await assert.rejects(executeInteractiveGoogle(f.task,{...f.options,
    settings:{...f.options.settings,browserChannel:'unsupported'},
    chromium:{launch:async()=>assert.fail('must not launch')},
    proxyFactory:async()=>assert.fail('must not open a proxy')}),{message:'browser_unavailable'});
  assert.equal(f.visits,0);assert.equal(f.posts.length,0);
});

test('a failed browser launch returns a safe reason without a fallback launch or private exception data',async t=>{
  const f=fixture(t,{challenge:false,browserChannel:'msedge'});let launches=0;
  await assert.rejects(executeInteractiveGoogle(f.task,{...f.options,chromium:{launch:async options=>{
    launches++;assert.equal(options.channel,'msedge');throw Error('private executable path and account data');
  }}}),error=>error.message==='browser_unavailable' && error.cause===undefined &&
    !error.stack.includes('private executable path'));
  assert.equal(launches,1);assert.equal(f.visits,0);assert.equal(f.proxyClosed,1);
});

test('missing browser isolation support is reported without opening the search page',async t=>{
  const f=fixture(t,{challenge:false});let browserClosed=0,contextClosed=0;
  await assert.rejects(executeInteractiveGoogle(f.task,{...f.options,chromium:{launch:async()=>({
    newContext:async()=>({close:async()=>{contextClosed++;}}),close:async()=>{browserClosed++;}
  })}}),{message:'browser_policy_unavailable'});
  assert.equal(f.visits,0);assert.equal(contextClosed,1);assert.equal(browserClosed,1);assert.equal(f.proxyClosed,1);
});

test('navigation failures retain safe timeout and policy reasons and hide raw page errors',async t=>{
  for(const [error,reason] of [
    [Error('private navigation address and account data'),'web_page_unavailable'],
    [Object.assign(Error('private timed out URL'),{name:'TimeoutError'}),'web_timeout'],
    [Error('web_navigation_blocked'),'web_navigation_blocked'],
  ]){
    const f=fixture(t,{challenge:false,gotoError:error});
    await assert.rejects(executeInteractiveGoogle(f.task,f.options),{message:reason});
    assert.equal(f.visits,1);assert.equal(f.contextClosed,1);assert.equal(f.proxyClosed,1);assert.equal(f.posts.length,0);
  }
});

test('proxy startup and already cancelled work never launch a browser or create another search',async t=>{
  const f=fixture(t,{challenge:false});
  await assert.rejects(executeInteractiveGoogle(f.task,{...f.options,
    chromium:{launch:async()=>assert.fail('must not launch')},
    proxyFactory:async()=>{throw Error('private local socket details');}}),{message:'web_page_unavailable'});
  f.controller.abort();
  await assert.rejects(executeInteractiveGoogle(f.task,{...f.options,
    proxyFactory:async()=>assert.fail('cancelled work must not open a proxy')}),{message:'web_cancelled'});
  assert.equal(f.visits,0);assert.equal(f.posts.length,0);
});

test('the original job deadline is reported as timeout while waiting for results or an owner challenge',async t=>{
  for(const challenge of [false,true]){
    const f=fixture(t,{challenge,emptyResults:!challenge});let waits=0;
    await assert.rejects(executeInteractiveGoogle(f.task,{...f.options,delayFn:async()=>{
      waits++;f.controller.abort(Object.assign(Error('private timeout details'),{name:'TimeoutError'}));
    }}),{message:'web_timeout'});
    assert.equal(waits,1);assert.equal(f.visits,1);assert.equal(f.contextClosed,1);assert.equal(f.proxyClosed,1);
  }
});

test('runOne passes the original claim and bounded deadline, then stores only public result evidence',async t=>{
  const f=fixture(t,{challenge:false}),records=[],settings={worker:f.job.worker,dir:'/unused'};
  let passed;
  const outbox={list:()=>[],save:record=>records.push(structuredClone(record)),settle:()=>{}};
  const post=async input=>input.operation==='claim'?f.job:{status:input.outcome,jobId:input.jobId,taskDigest:input.taskDigest};
  const result=await runOne({settings,post,outbox,claim:()=>true,clock:f.options.clock,run:async(task,options)=>{
    passed=options;return executeInteractiveGoogle(task,{...f.options,...options,delayFn:async()=>{}});
  }});
  assert.equal(result.status,'completed');assert.equal(passed.job.jobId,f.job.jobId);
  assert.equal(passed.deadlineAt,f.job.claimedAt+90000);assert.equal(records.length,2);
  const receipt=records[1].receipt;assert.equal(receipt.jobId,f.job.jobId);assert.deepEqual(Object.keys(receipt.result).sort(),['execution','pages']);
  for(const key of ['frame','channelId','sessionId','text'])assert(!Object.hasOwn(receipt.result,key));
});
