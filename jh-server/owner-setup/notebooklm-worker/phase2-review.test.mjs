import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectNotebookSources, classifyExistingSource, ownerDigest, readExistingNotebookAnswers} from './notebook-reuse.mjs';
const ownerEmail='test@example.invalid', notebookId='11111111-1111-4111-8111-111111111111';
const fileName='sample.pdf', candidate={fileName,sha256:'a'.repeat(64),byteLength:100,fileId:'drive-a'};
const receipt={...candidate,ownerHash:ownerDigest(ownerEmail),notebookId,driveFileId:candidate.fileId,sourceId:'s1'};
const classify=(r,src='s1')=>classifyExistingSource({ownerEmail,notebookId,candidate,receipts:[r],existingSources:[{title:fileName,sourceId:src}],driveVerified:true});
test('receipt with stable source ID',()=>assert.equal(classify(receipt).reuseAllowed,true));
test('missing receipt source ID',()=>assert.equal(classify({...receipt,sourceId:null}).reuseAllowed,false));
test('missing current source ID',()=>assert.equal(classify(receipt,null).reuseAllowed,false));
test('missing Drive ID on receipt',()=>assert.equal(classify({...receipt,driveFileId:null}).reuseAllowed,false));
test('different version',()=>assert.equal(classify({...receipt,sha256:'b'.repeat(64)}).reuseAllowed,false));
const fixed={first(){return this},waitFor:async()=>{},or(){return this},count:async()=>1,evaluate:async()=>({label:'Google Account: Test ('+ownerEmail+')'})};
test('DOM preserves separate rows of same name',async()=>{
 const rows=['s1','s2'].map(id=>({getAttribute:key=>key==='data-source-id'?id:null,querySelector:q=>q.startsWith('button')?{getAttribute:()=>fileName}:null}));
 const page={locator:()=>fixed,evaluate:fn=>{globalThis.document={querySelectorAll:()=>rows};try{return fn()}finally{delete globalThis.document}}};
 assert.deepEqual((await inspectNotebookSources(page)).map(s=>s.sourceId),['s1','s2']);
});
async function read(titles,opts={}){
 const node={...fixed,locator(){return this},innerText:async()=> 'test question'};
 const btn={click:async()=>{},innerText:async()=> '1'};
 const buttons={count:async()=>titles.length,nth:i=>({...btn,click:async()=>{current=i}})};
 let current=0;
 const response={...node,first(){return this},getByRole:()=>buttons,innerText:async()=> 'test answer'};
 const last={...response,getByRole:()=>({count:async()=>0})};
 const messages={count:async()=>opts.uncitedLatest?4:2,nth:i=>({locator:()=>i===3?last:i%2?response:node})};
 const panel={...fixed,locator:q=>({innerText:async()=>q.endsWith('title')?titles[current]:'different citation text'})};
 let count=0;
 const page={url:()=> 'https://notebook.google.com/notebook/'+notebookId,getByRole:()=>fixed,
 evaluate:async()=>count++?[{title:fileName,sourceId:'s1'}]:'test',
 locator:q=>q==='chat-message'?messages:q.startsWith('nb-popover')?panel:{...fixed,isVisible:async()=>false},keyboard:{press:async()=>{}}};
 return (await readExistingNotebookAnswers(page,{ownerEmail,requirePrivateShare:false,targetSourceTitle:fileName,...opts})).outcome;
}
test('single citation readback',async()=>assert.equal(await read([fileName]),'completed'));
test('mixed citations',async()=>assert.equal(await read([fileName,'other.pdf']),'unverified'));
test('incomplete evidence',async()=>assert.equal(await read([fileName,'other.pdf'],{maxCitationsPerTurn:1}),'unverified'));
test('unmatched supplied original',async()=>assert.equal(await read([fileName],{originalText:'Original content with unrelated data.'}),'unverified'));

test('conflicting receipt cannot be hidden by an exact match',()=>{
 const x=classifyExistingSource({ownerEmail,notebookId,candidate,existingSources:[{title:fileName,sourceId:'s1'}],
  receipts:[receipt,{...receipt,sha256:'b'.repeat(64)}],driveVerified:true});
 assert.equal(x.reuseAllowed,false);
});
test('temporary DOM ids are never original source ids',async()=>{
 const row={getAttribute:k=>k==='id'?'temp':null,querySelector:q=>q.startsWith('button')?{getAttribute:()=>fileName}:null};
 const page={locator:()=>fixed,evaluate:fn=>{globalThis.document={querySelectorAll:()=>[row]};try{return fn()}finally{delete globalThis.document}}};
 assert.equal((await inspectNotebookSources(page))[0].sourceId,null);
});

test('selected index must still match requested question',async()=>{
 assert.equal(await read([fileName],{selectedTurnIndex:0,questionQuery:'another question'}),'unverified');
});
test('selected index matching partial query works',async()=>{
 assert.equal(await read([fileName],{selectedTurnIndex:0,questionQuery:'test'}),'completed');
});
test('uncited latest must not silently return earlier answer',async()=>{
 assert.equal(await read([fileName],{uncitedLatest:true}),'unverified');
});

import {runInNewContext} from 'node:vm';
import {verifyNotebookTargetAndSharing} from './notebook-reuse.mjs';
function titleFixture(frames, switchPage=false) {
  const url='https://notebook.google.com/notebook/'+notebookId;
  let reads=0;
  const page={getByRole:()=>fixed,url:()=>switchPage&&reads?url.replace('11111111-', '22222222-'):url,
    evaluate:async(fn,arg)=>{
      const inputs=frames[Math.min(reads++,frames.length-1)].map(([value,type='text',visibility='visible'])=>({
        type,value,visibility,getBoundingClientRect:()=>({width:180,height:24}),
      }));
      return runInNewContext('('+fn.toString()+')(arg)',{arg,document:{querySelectorAll:()=>inputs},
        getComputedStyle:el=>({visibility:el.visibility})});
    }};
  return verifyNotebookTargetAndSharing(page,{ownerEmail,expectedNotebookTitle:'Target',expectedNotebookUrl:url,requirePrivateShare:false});
}
test('reuse waits for late title after account mounts',async()=>{
  assert.equal((await titleFixture([[],[['Target']]])).notebookTitle,'Target');
});
test('reuse ignores search field before title',async()=>{
  assert.equal((await titleFixture([[['Other','search'],['Target']]])).notebookTitle,'Target');
});
test('reuse rejects target switch while title loads',async()=>{
  await assert.rejects(titleFixture([[],[['Target']]],true),/other_provider_page/);
});
test('reuse cannot accept a hidden or search-only match',async()=>{
  await assert.rejects(titleFixture([[['Target','text','hidden'],['Target','search']]]),/notebook_title_unverified/);
});

import {classifyLiveSource, readSourceLedger} from './notebook-reuse.mjs';
import {mkdtempSync, writeFileSync, rmSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('ambiguous nested IDs and repeated sibling IDs never establish identity',async()=>{
  const row = (id, child) => ({
    getAttribute:k=>k==='data-source-id'?id:null,
    querySelector:q=>q.startsWith('button')?{getAttribute:()=>fileName}:null,
    querySelectorAll:()=>child?[{getAttribute:()=>child}]:[],
  });
  const page={locator:()=>fixed,evaluate:fn=>{
    globalThis.document={querySelectorAll:()=>[row('s1','s2'),row('s3'),row('s3'),row(null,'s4')]};
    try{return fn()}finally{delete globalThis.document}
  }};
  assert.deepEqual((await inspectNotebookSources(page)).map(s=>s.sourceId),[null,null,null,'s4']);
});

test('a receipt with a different name and Drive ID cannot alias the same stable ID',()=>{
  const conflict={...receipt,fileName:'other.pdf',driveFileId:'other'};
  assert.equal(classifyExistingSource({ownerEmail,notebookId,candidate,driveVerified:true,
    existingSources:[{title:fileName,sourceId:'s1'}],receipts:[receipt,conflict]}).reuseAllowed,false);
});

test('missing ID, unverified Drive, ambiguous matches and absent PDF bytes stay blocked',async()=>{
  const row={title:fileName,sourceId:'s1'};
  const opts={ownerEmail,notebookId,candidate,existingSources:[row],receipts:[],driveVerified:true};
  let reads=0;
  const page={evaluate:async()=>{reads++;return null}};
  for (const override of [{driveVerified:false},{existingSources:[{...row,sourceId:null}]},
    {existingSources:[row,row]}, {candidate:{...candidate,sourceId:'other'}}]) {
    assert.equal((await classifyLiveSource(page,{...opts,...override})).reuseAllowed,false);
  }
  assert.equal(reads,0);
  assert.equal((await classifyLiveSource(page,opts)).reason,'source_pdf_bytes_unavailable');
  assert.equal(reads,1);
});

test('corrupt receipt history must not look like a clean manual import',t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'jh-proof-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for(const payload of ['{',JSON.stringify({version:1,entries:[receipt,{}]})]){
    writeFileSync(join(dir,'source-ledger.json'),payload,{mode:0o600});
    assert.throws(()=>readSourceLedger(dir,{strict:true}),/existing_source_identity_unverified/);
  }
});
