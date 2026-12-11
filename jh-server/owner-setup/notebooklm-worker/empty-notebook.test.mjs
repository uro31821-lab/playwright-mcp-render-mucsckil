import {strict as assert} from 'node:assert';
import test from 'node:test';
import {notebookId, providerPage, verifyOwnerPages} from './session.mjs';

const base='https://notebook.google.com/notebook/00112233-4455-4677-8899-aabbccddeeff';
const target=base+'?authuser=1';
const transient=target+'&addSource=true';
const settings={ownerEmail:'test@example.invalid',notebookTitle:'Fixture',notebookUrl:target};

test('transient state is distinct; configured notebook parser stays canonical',()=>{
  assert.equal(providerPage(transient,'notebook',target),'target_source_picker');
  assert.equal(notebookId(transient),null);
  assert.equal(providerPage(transient,'notebook',transient),'other');
});

test('wrong UUID, host, duplicate flag, nonliteral flag and unrelated parameters stay rejected',()=>{
  for(const raw of [transient.replace('00112233','10112233'),transient.replace('notebook.google.com','example.invalid'),
    transient+'&addSource=true',transient.replace('=true','=1'),transient+'&x=1',transient+'#x']) {
    assert.equal(providerPage(raw,'notebook',target),'other');
  }
});

// In-memory view only: this fixture never opens a browser or invokes a provider.
function fixture({initial=transient,account=settings.ownerEmail,title='Fixture',privateShare=true,
    autoOpen=false,knownPicker=true,afterClose=target,geminiAccount=settings.ownerEmail}={}) {
  let url=initial,shareOpen=false;
  const events=[];
  const position=name=>({position:name});
  function accountControl(email,race=false) {
    return {or(){return this;},async waitFor() {
      if (race && autoOpen && !events.includes('dismiss')) {url=transient;throw Error('account_hidden');}
      if (race && url===transient) throw Error('account_hidden');
    },async count(){return 1;},async evaluate(read){
      // Execute the real account evidence reader against the fixture's legacy
      // control, rather than returning a fabricated verification result.
      return read({isConnected:true,getAttribute(name){
        return name==='aria-label'?'Google Account: Test ('+email+')':null;
      }});
    }};
  }
  const gemini={url:()=>'https://gemini.google.com/u/1/app',getByRole:()=>accountControl(geminiAccount)};
  const notebook={
    url:()=>url,async waitForURL(matches){if(!matches(new URL(url)))throw Error('wrong_return');},
    async waitForFunction(_predicate,args,options){
      assert.equal(args.url,url);assert.equal(args.title,settings.notebookTitle);
      assert.equal(options.timeout,12000);assert.equal(options.polling,200);
      if(title!==args.title)throw Object.assign(Error('synthetic title timeout'),{name:'TimeoutError'});
      return {async dispose(){}};
    },
    getByRole(role,{name}) {
      if(role==='link'||name.test('Google Account: Test')) return accountControl(account,true);
      if(name.test('파일 업로드'))return position('upload');
      if(name.test('복사된 텍스트')) return position('pasted');
      if(name.test('노트북 공유'))return {async waitFor(options){
        assert.equal(options.state,'visible');assert.equal(options.timeout,12000);
      },async click(){assert.equal(url,target);shareOpen=true;events.push('share');}};
      throw Error('unexpected_control');
    },
    locator(sel){
      if(sel==='mat-dialog-container:visible'){
        const markers=[];
        return {filter({has}){markers.push(has.position);return this;},getByRole(role,{name}){
          assert.equal(role,'button');assert.ok(name.test('닫기'));
          return {async waitFor(){assert.deepEqual(markers,['upload','pasted']);if(!knownPicker)throw Error('unidentified_picker');},
            async click(){events.push('dismiss');url=afterClose;}};
        }};
      }
      if(sel==='input:visible')return {async evaluateAll(){return [title];}};
      if(sel==='.recipient-email')return position('recipient');
      if(sel.startsWith('mat-dialog-container:visible,'))return {
        filter(){return this;},last(){return this;},locator(){return {
          first(){return this;},async waitFor(){assert.ok(shareOpen);},async count(){return 1;},async innerText(){return settings.ownerEmail;}
        };},getByRole(role){return role==='combobox'?
          {async allInnerTexts(){return ['Owner',privateShare?'Restricted':'Anyone'];}}:
          {async click(){shareOpen=false;events.push('close_share');}};}
      };
      throw Error('unexpected_selector');
    }
  };
  return {run:()=>verifyOwnerPages(notebook,gemini,settings),events};
}

test('known chooser closes once, then identity/title/private sharing run',async()=>{
  const f=fixture();await f.run();assert.deepEqual(f.events,['dismiss','share','close_share']);
});
test('chooser arriving after page load is handled once',async()=>{
  const f=fixture({initial:target,autoOpen:true});await f.run();assert.deepEqual(f.events,['dismiss','share','close_share']);
});
test('canonical page does not click a source picker',async()=>{
  const f=fixture({initial:target});await f.run();assert.deepEqual(f.events,['share','close_share']);
});
test('unidentified dialog stays untouched; wrong post-close destination never reaches sharing',async()=>{
  const unrecognized=fixture({knownPicker:false});await assert.rejects(unrecognized.run,/unidentified_picker/);
  assert.deepEqual(unrecognized.events,[]);
  const moved=fixture({afterClose:base.replace('00112233','10112233')});
  await assert.rejects(moved.run,/wrong_return/);assert.deepEqual(moved.events,['dismiss']);
});
test('owner on either service, exact title, and restricted access remain mandatory',async()=>{
  for(const [options,reason] of [[{account:'other@example.invalid'},/owner_account_unverified/],
    [{geminiAccount:'other@example.invalid'},/owner_account_unverified/],
    [{title:'Other'},/notebook_title_unverified/],[{privateShare:false},/sharing_unverified/]]) {
    await assert.rejects(fixture(options).run,reason);
  }
});
