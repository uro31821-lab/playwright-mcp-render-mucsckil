import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { reviewMeals } from './meal-review.mjs';
import { createChatGPTTaskHost } from './chatgpt-task-host.mjs';
import { createLibraryTaskProvider } from './library-task-provider.mjs';

const row = (count, meals, coffee) => ({count, meals, coffee, total: meals + coffee, share: (meals + coffee)/2});
const statement = { sourceRef:'fixture:table', participants:2, opening:{...row(2,50,10),end:'2026-01-01'},
  rows:[{...row(1,6,4),date:'2026-01-02',basis:'direct'}, {...row(1,8,6),date:'2026-01-09',basis:'indirect'}],
  subtotal:row(2,14,10), cumulative:row(4,64,20) };
test('historical statement keeps indirect amounts separate and creates no balance',()=>{
  const r=reviewMeals(statement);
  assert.equal(r.direct,10); assert.equal(r.indirect,14); assert.equal(r.share,42); assert.equal(r.balanceDue,null);
});
test('reject duplicated dates, shifted columns, missing coffee and incorrect totals',()=>{
  for(const edit of [v=>v.rows.reverse(),v=>v.rows[1].date=v.rows[0].date,v=>v.rows[0].coffee=null,
    v=>v.subtotal=row(2,12,12),v=>v.cumulative.share++,v=>v.rows[0].basis='unknown']){
    const v=structuredClone(statement); edit(v); assert.throws(()=>reviewMeals(v));
  }
});

if(process.env.JH_BASE_SKILLS){
 const scripts=pathToFileURL(process.env.JH_BASE_SKILLS+'/jh-assistant-hub/scripts/');
 const taskApi=await import(new URL('tasks.mjs',scripts));
 const {dispatch}=await import(new URL('cli.mjs',scripts));
 test('installed manager reads a numbered original menu, rejects stale answers and continues once',async()=>{
  const scope={ownerScope:'personal-jh',threadId:'test-thread',taskId:'fixture-task',sourceRef:'fixture-reply'};
  const at='2026-01-01T00:00:00.000Z';
  let state=taskApi.createTaskStore({ownerScope:scope.ownerScope,at}), version=1,writes=0;
  const event=(type,payload)=>{state=taskApi.applyTaskEvent(state,{...scope,type,payload,at,eventId:'fixture-'+type,expectedRevision:state.revision}).state;};
  event('START',{goal:'review options',label:'Review',lead:'development',mode:'execute',scope:{topic:'development'}});
  const library={read:async({fileId})=>({fileId,version,state:structuredClone(state)}),
    replace:async({fileId,expectedVersion,state:next})=>{assert.equal(expectedVersion,version);state=structuredClone(next);writes++;return {fileId,version:++version};}};
  const provider=createLibraryTaskProvider({taskApi,library,trustedScope:scope,fileId:'fixture-file'});
  const make=displayedMenu=>createChatGPTTaskHost({provider,taskApi,dispatch,trustedScope:scope,displayedMenu,
    available:{skills:['jh-dev-toolkit'],capabilities:[]},
    taskBinding:{ownerScope:scope.ownerScope,threadId:scope.threadId,taskId:scope.taskId,
      startFingerprint:state.receipts['fixture-START'].fingerprint,mode:'execute',stopEpoch:0,conditionRevision:0}});
  const show=()=>make().run({op:'menu_view'});
  assert.equal((await show()).menu,null);
  event('MENU',{menuId:'menu-1',choices:['first','second'].map(id=>({id,label:id,value:id}))});
  const {menu}=await show();
  const choose=(m,number)=>make(m).run({op:'choose_number',input:{number}});
  for(const m of [null,{...menu,revision:0},{...menu,taskId:'other'},{...menu,options:[...menu.options].reverse()}])
    await assert.rejects(choose(m,2));
  await assert.rejects(choose(menu,3)); assert.equal(writes,0);
  const result=await choose(menu,2);
  assert.equal(result.selectionPersisted,true,JSON.stringify(result.continuation));
  assert.equal(result.persistence.readbackVerified,true);
  assert.equal(state.tasks[scope.taskId].lastSelection.choiceId,'second');
  assert.equal(state.tasks[scope.taskId].status,'active');
  assert.equal(result.continuation.threadId,scope.threadId);
  assert.equal(result.dispatchesExternalTools,false);
  await assert.rejects(choose(menu,2)); assert.equal(writes,1);
 });
}

