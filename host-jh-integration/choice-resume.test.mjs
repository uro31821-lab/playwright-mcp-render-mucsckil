import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createChatGPTTaskHost} from './chatgpt-task-host.mjs';
import {createLibraryTaskProvider} from './library-task-provider.mjs';

if(process.env.JH_BASE_SKILLS){
 const scripts=pathToFileURL(process.env.JH_BASE_SKILLS+'/jh-assistant-hub/scripts/');
 const taskApi=await import(new URL('tasks.mjs',scripts));
 const {dispatch}=await import(new URL('cli.mjs',scripts));
 const {buildChoicesModel,resolveChoicesSelection}=await import('../jh-server/owner-setup/a2ui/choices/model.mjs');
 for(const domain of ['food','shopping','reservation'])test('verified selection returns to original '+domain+' task',async()=>{
  const scope={ownerScope:'personal-jh',threadId:'test-thread',taskId:'fixture-task',sourceRef:'fixture-reply'};
  const at='2026-01-01T00:00:00.000Z';
  let state=taskApi.createTaskStore({ownerScope:scope.ownerScope,at}),version=1,writes=0;
  const event=(type,payload)=>{state=taskApi.applyTaskEvent(state,{...scope,type,payload,at,eventId:'fixture-'+type,expectedRevision:state.revision}).state;};
  event('START',{goal:'review options',label:'Review',lead:domain,mode:'execute',scope:{topic:domain}});
  const library={read:async({fileId})=>({fileId,version,state:structuredClone(state)}),
    replace:async({fileId,expectedVersion,state:next})=>{assert.equal(expectedVersion,version);state=structuredClone(next);writes++;return {fileId,version:++version};}};
  const provider=createLibraryTaskProvider({taskApi,library,trustedScope:scope,fileId:'fixture-file'});
  const make=(opts={})=>createChatGPTTaskHost({provider,taskApi,dispatch,trustedScope:scope,...opts,
    available:{skills:['jh-meokbiseo','jh-shoppingbiseo','jh-yeyakbiseo'],capabilities:[]},
    taskBinding:{ownerScope:scope.ownerScope,threadId:scope.threadId,taskId:scope.taskId,
      startFingerprint:state.receipts['fixture-START'].fingerprint,mode:'execute',stopEpoch:0,conditionRevision:0}});
  const show=()=>make().run({op:'resume_view'});
  assert.equal((await show()).route,'current_step');
  event('MENU',{menuId:'menu-1',choices:['first','second'].map(id=>({id,label:id,value:{key:id}}))});
  const {menu,choicesRequest}=await show();
  const bindingKey='a'.repeat(64);
  const model=buildChoicesModel(choicesRequest,{bindingKey});
  const {mode,pendingEffectIds,...workflow}=model.workflow;
  const confirmedSelection={schema:'jh.a2ui.choice-selection.v1',taskId:model.taskId,
    sourceRevision:model.sourceRevision,workflow,choiceId:'second',
    contextBinding:createHash('sha256').update(bindingKey+'\n'+model.taskId+'\n'+model.sourceRevision).digest('hex')};
  const resolveChoice=({request,selection})=>({status:'selection_checked_against_supplied_snapshot',
    readOnly:true,writesState:false,authorizesExecution:false,dispatchesTools:false,
    resolution:resolveChoicesSelection(request,selection,{bindingKey})});
  const choose=opts=>make({displayedMenu:menu,confirmedSelection,resolveChoice,...opts}).run({op:'choose_confirmed'});
  await assert.rejects(choose({confirmedSelection:null}));
  await assert.rejects(choose({displayedMenu:{...menu,version:0}}));
  await assert.rejects(choose({resolveChoice:a=>{const r=resolveChoice(a);r.resolution.value=null;return r;}}));
  await assert.rejects(choose({resolveChoice:a=>{version++;return resolveChoice(a);}}));
  version--;
  assert.equal(writes,0);
  const saved=await choose();
  assert.equal(saved.selectionPersisted,true);
  assert.equal(saved.persistence.readbackVerified,true);
  assert.equal(state.tasks[scope.taskId].lastSelection.choiceId,'second');
  assert.equal(saved.continuation.threadId,scope.threadId);
  assert.equal(saved.dispatchesExternalTools,false);
  assert.equal((await show()).route,'current_step');
  await assert.rejects(choose());assert.equal(writes,1);
 });
}
