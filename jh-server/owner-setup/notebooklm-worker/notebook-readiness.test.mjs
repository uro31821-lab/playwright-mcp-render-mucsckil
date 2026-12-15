import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as pause} from 'node:timers/promises';
import {createWatchRuntime} from './worker.mjs';
import {verifyOwnerPages} from './session.mjs';

const owner='owner@example.test';
const target='https://notebook.google.com/notebook/00112233-4455-4677-8899-aabbccddeeff?authuser=1';
const wrong=target.replace('00112233','10112233');
const geminiUrl='https://gemini.google.com/app';
const settings={ownerEmail:owner,notebookTitle:'Synthetic exact notebook',notebookUrl:target};
const runBrowser=process.env.CI==='true'||!!process.env.CHROME_BIN;
const account='<button id="account" aria-label="Google Account: Synthetic Owner ('+owner+')">Account</button>';
const pageHtml=account+String.raw`
<script>
window.shareClicks=0;
window.mountTitle=(value,hidden=false)=>{
  let input=document.getElementById('title');
  if(!input){input=document.createElement('input');input.id='title';document.body.append(input);}
  input.value=value;input.hidden=hidden;
};
window.mountShare=(recipient,restricted=true)=>{
  const button=document.createElement('button');button.textContent='Share notebook';
  button.addEventListener('click',()=>{
    window.shareClicks++;
    const dialog=document.createElement('mat-dialog-container');
    dialog.innerHTML='<div class="recipient-email"></div><div role="combobox"></div>'+
      '<div role="combobox">Owner</div><button>Close</button>';
    dialog.querySelector('.recipient-email').textContent=recipient;
    dialog.querySelector('[role="combobox"]').textContent=restricted?'Restricted':'Anyone';
    dialog.querySelector('button').onclick=()=>dialog.remove();
    document.body.append(dialog);
  });
  document.body.append(button);
};
</script>`;

test('NotebookLM waits for delayed exact visible title and share control, preserving owner, destination and sharing gates',
  {skip:!runBrowser?'Actual Chromium NOT_RUN locally; required in CI':false,timeout:90000},async t=>{
  const {chromium}=await import('playwright');
  const browser=await chromium.launch({headless:true,
    ...(process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{channel:'chrome'}),
    args:['--disable-background-networking','--disable-component-update']});
  t.after(()=>browser.close());
  async function fixture(){
    const context=await browser.newContext();
    await context.route('**/*',async route=>{
      const url=route.request().url();
      if([target,wrong,geminiUrl].includes(url))return route.fulfill({
        status:200,contentType:'text/html; charset=utf-8',body:url===geminiUrl?account:pageHtml});
      return route.abort();
    });
    const [notebook,gemini]=await Promise.all([context.newPage(),context.newPage()]);
    await Promise.all([notebook.goto(target),gemini.goto(geminiUrl)]);
    return {context,notebook,gemini,verify:()=>verifyOwnerPages(notebook,gemini,settings),
      title:(value=settings.notebookTitle,hidden=false)=>notebook.evaluate(([value,hidden])=>window.mountTitle(value,hidden),[value,hidden]),
      share:(recipient=owner,restricted=true)=>notebook.evaluate(([recipient,restricted])=>window.mountShare(recipient,restricted),[recipient,restricted]),
      clicks:()=>notebook.evaluate(()=>window.shareClicks)};
  }
  await t.test('a matching source blocks the no-work check before a Drive read',async()=>{
    const f=await fixture();
    try{
      await f.title();await f.share();
      await f.notebook.evaluate(()=>{const b=document.createElement('button');b.textContent='Already.pdf';document.body.append(b);});
      const calls=[];
      const read=()=>{calls.push('unexpected');throw Error('unexpected');};
      const host=createWatchRuntime({settings,drive:{about:{get:read},files:{get:read},permissions:{list:read}},
        post:async msg=>{calls.push(msg.operation);return {status:'server_reachable',readOnly:true,startsNewWork:false};},
        visit:use=>use(f.notebook,f.gemini)});
      await assert.rejects(host.check({fileId:'fixture',fileName:'Already.pdf',sha256:'a'.repeat(64),byteLength:12}),
        /existing_source_identity_unverified/);
      assert.deepEqual(calls,['probe']);
    }finally{await f.context.close();}
  });
  await t.test('initial empty body and hidden title are not enough; waits until title then share becomes visible',async()=>{
    const f=await fixture();
    try{
      assert.equal(await f.notebook.locator('input:visible').count(),0);
      const pending=f.verify();pending.catch(()=>{});
      await pause(300);assert.equal(await f.clicks(),0);
      await f.title(settings.notebookTitle,true);
      await pause(350);assert.equal(await f.clicks(),0);
      await f.title();
      await pause(350);assert.equal(await f.clicks(),0);
      await f.share();
      await pending;
      assert.equal(await f.clicks(),1);
      assert.equal(await f.notebook.locator('mat-dialog-container').count(),0);
    }finally{await f.context.close();}
  });
  await t.test('wrong exact title remains blocked even with ready share control',async()=>{
    const f=await fixture();
    try{
      await f.title(settings.notebookTitle+' suffix');
      await f.share();
      await assert.rejects(f.verify(),/notebook_title_unverified/);
      assert.equal(await f.clicks(),0);
    }finally{await f.context.close();}
  });
  await t.test('destination changes during render wait: do not share even if replacement has same title',async()=>{
    const f=await fixture();
    try{
      const pending=f.verify();pending.catch(()=>{});
      await pause(300);await f.notebook.goto(wrong);
      await f.title();await f.share();
      await assert.rejects(pending,/other_provider_page/);
      assert.equal(await f.clicks(),0);
    }finally{await f.context.close();}
  });
  await t.test('account changes while body is rendering: final owner check blocks sharing',async()=>{
    const f=await fixture();
    try{
      const pending=f.verify();pending.catch(()=>{});
      await pause(300);
      await f.notebook.locator('#account').evaluate(el=>el.setAttribute('aria-label','Google Account: Other (other@example.test)'));
      await f.title();await f.share();
      await assert.rejects(pending,/owner_account_unverified/);
      assert.equal(await f.clicks(),0);
    }finally{await f.context.close();}
  });
  await t.test('title changes after initial readiness while waiting for share: reject final value',async()=>{
    const f=await fixture();
    try{
      await f.title();
      const pending=f.verify();pending.catch(()=>{});
      await pause(800);await f.title('Wrong notebook');await f.share();
      await assert.rejects(pending,/notebook_title_unverified/);
      assert.equal(await f.clicks(),0);
    }finally{await f.context.close();}
  });
  await t.test('private sharing remains mandatory after body becomes ready',async()=>{
    const f=await fixture();
    try{
      await f.title();await f.share(owner,false);
      await assert.rejects(f.verify(),/sharing_unverified/);
      assert.equal(await f.clicks(),1);
      assert.equal(await f.notebook.locator('mat-dialog-container').count(),0);
    }finally{await f.context.close();}
  });
});
