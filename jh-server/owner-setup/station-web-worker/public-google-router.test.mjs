import test from 'node:test';
import assert from 'node:assert/strict';
import {createPublicGoogleRouter} from './public-google-session.mjs';

function fixture({replies=[],manual=true}={}) {
  let now=1900000000000,url='about:blank';
  const controller=new AbortController(),main={},fetches=[],gotos=[],fulfills=[],aborts=[],cookies=[],disposed=[],buffers=[];
  const task={kind:'search',provider:'google',query:'test',limit:1},search='https://www.google.com/search?q=test';
  let router;
  async function dispatch(target,method='GET') {
    const request={url:()=>target,method:()=>method,isNavigationRequest:()=>true,frame:()=>main};
    let fulfilled;
    const route={request:()=>request,fetch:async options=>{
      fetches.push({url:target,method,options,cookies:[...cookies]});
      const response=replies.shift();assert(response,'fixture response required');await response.wait?.();
      if(response.headers?.['set-cookie'])cookies.push(response.headers['set-cookie']);
      return {status:()=>response.status??200,headers:()=>response.headers??{'content-type':'text/html'},url:()=>response.url??target,
        body:async()=>{const bytes=Buffer.from(response.body??'fixture');buffers.push(bytes);return bytes;},dispose:async()=>{disposed.push(target);}};
    },fulfill:async value=>{fulfilled=value;fulfills.push({...value,...(Buffer.isBuffer(value.body)?{body:Buffer.from(value.body)}:{})});},
      abort:async reason=>{aborts.push({url:target,reason});}};
    await router.route(route);
    if(fulfilled?.status===204)throw Error('net::ERR_ABORTED');
    if(fulfilled)url=target;
  }
  const page={mainFrame:()=>main,url:()=>url,goto:async(target,options)=>{gotos.push({url:target,options});await dispatch(target);}};
  router=createPublicGoogleRouter({page,task,signal:controller.signal,deadlineAt:now+90000,clock:()=>now,manualInput:()=>manual});
  return {router,page,search,dispatch,fetches,gotos,fulfills,aborts,cookies,disposed,buffers,controller,advance:ms=>{now+=ms;}};
}
const start=async(f,url=f.search,method='GET')=>{try{await f.dispatch(url,method);}catch(error){assert.match(error.message,/ERR_ABORTED/);}};

test('validated relative /search to /sorry redirect preserves page URL and cookies without passing a raw 30x to Chromium',async()=>{
  const f=fixture({replies:[{status:302,headers:{location:'/sorry/index?continue='+encodeURIComponent('https://www.google.com/search?q=test'),
    'set-cookie':'fixture=one; Secure; HttpOnly'}},{status:429,body:'CAPTCHA fixture'}]});
  await start(f);assert.equal(f.fetches.length,1);assert.equal(f.gotos.length,0);
  await f.router.settle();
  assert.equal(f.fetches.length,2);assert.equal(f.gotos.length,1);assert.match(f.page.url(),/^https:\/\/www.google.com\/sorry\/index/);
  assert.deepEqual(f.fetches[1].cookies,['fixture=one; Secure; HttpOnly']);
  assert.equal(f.fulfills[0].status,204);assert(!Object.hasOwn(f.fulfills[0].headers,'location'));
  assert(f.fetches.every(call=>call.options.maxRedirects===0&&call.options.maxRetries===0&&call.options.timeout<=10000));
  assert.equal(f.disposed.length,2);assert(f.buffers.every(bytes=>bytes.every(value=>value===0)));
});

for(const status of [301,302,303])test('owner challenge POST '+status+' becomes a single validated GET without replaying POST content',async()=>{
  const f=fixture({replies:[{status,headers:{location:'/search?q=test','set-cookie':'captcha=done; Secure'}},{status:200}]});
  await start(f,'https://www.google.com/sorry/index','POST');await f.router.settle();
  assert.deepEqual(f.fetches.map(call=>call.method),['POST','GET']);assert.equal(f.page.url(),f.search);
  assert.equal(f.gotos.length,1);assert.equal(f.disposed.length,2);
});

for(const status of [307,308])test('challenge POST '+status+' cannot replay its body to another request',async()=>{
  const f=fixture({replies:[{status,headers:{location:'/search?q=test'}}]});
  await start(f,'https://www.google.com/sorry/index','POST');await assert.rejects(f.router.settle(),/web_navigation_blocked/);
  assert.equal(f.fetches.length,1);assert.equal(f.gotos.length,0);assert.equal(f.disposed.length,1);
});

for(const location of ['https://example.com/checkout','/accounts/delete','/search?q=different','../accounts/login',
  '/sorry/index?continue='+encodeURIComponent('https://www.google.com/search?q=different')])
test('unsafe redirect is blocked before the next request: '+location,async()=>{
  const f=fixture({replies:[{status:302,headers:{location}}]});await start(f);
  await assert.rejects(f.router.settle(),/web_navigation_blocked/);assert.equal(f.fetches.length,1);assert.equal(f.gotos.length,0);
  assert.equal(f.aborts.length,1);assert.equal(f.disposed.length,1);
});

test('at most four observed redirect hops are followed and concurrent readback cannot replay a navigation',async()=>{
  const f=fixture({replies:Array.from({length:5},()=>({status:302,headers:{location:'/sorry/index'}}))});await start(f);
  const results=await Promise.allSettled([f.router.settle(),f.router.settle()]);
  assert(results.every(result=>result.status==='rejected'));assert.equal(f.gotos.length,4);assert.equal(f.fetches.length,5);
});

test('readback waits for an in-flight original response before following its validated redirect',async()=>{
  let release;const wait=new Promise(resolve=>{release=resolve;});
  const f=fixture({replies:[{status:302,headers:{location:'/sorry/index'},wait:()=>wait},{status:200}]});
  const first=start(f),settled=f.router.settle();assert.equal(f.gotos.length,0);release();await first;await settled;
  assert.equal(f.gotos.length,1);assert.equal(f.page.url(),'https://www.google.com/sorry/index');
});

test('cancellation or expired deadline during fetch prevents redirect, fulfillment and any further request',async()=>{
  for(const cancelled of [true,false]) {
    let f;f=fixture({replies:[{status:302,headers:{location:'/sorry/index'},wait:async()=>cancelled?f.controller.abort():f.advance(90000)}]});
    await start(f);await assert.rejects(f.router.settle(),cancelled?/web_cancelled/:/web_timeout/);
    assert.equal(f.fetches.length,1);assert.equal(f.gotos.length,0);assert.equal(f.fulfills.length,0);assert.equal(f.disposed.length,1);
  }
});

test('unexpected auto-follow evidence, oversized body and HTTP authentication are rejected and disposed',async()=>{
  for(const response of [{status:200,url:'https://www.google.com/accounts/login'},
    {status:200,headers:{'content-length':String(4*1024*1024+1)}},{status:401}]) {
    const f=fixture({replies:[response]});await start(f);await assert.rejects(f.router.settle(),/web_navigation_blocked|web_page_unavailable|web_authentication_required/);
    assert.equal(f.fetches.length,1);assert.equal(f.fulfills.length,0);assert.equal(f.disposed.length,1);
  }
});
