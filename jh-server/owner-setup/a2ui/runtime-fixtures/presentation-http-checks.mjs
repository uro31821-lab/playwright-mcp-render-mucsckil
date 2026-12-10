import assert from 'node:assert/strict';
import {a2uiPresentation, CHAT_NUMBER_HINT} from '../chat-first.mjs';
import {menuScope} from '../menu-scope.mjs';

/** Inspect the actual MCP tools/list descriptor, not a synthetic UI stub. */
export function checkPilotPresentation(tool, resourceUri) {
  assert.equal(tool._meta['openai/widgetAccessible'], false);
  const mode = a2uiPresentation();
  if (mode === 'widget') {
    assert.equal(tool._meta['openai/outputTemplate'], resourceUri);
    assert.equal(tool._meta.ui.resourceUri, resourceUri);
  } else {
    assert.ok(['chat','text'].includes(mode));
    assert.equal(tool._meta.ui, undefined, 'Native card must not be advertised in chat-first mode');
    assert.equal(tool._meta['openai/outputTemplate'], undefined);
    assert.match(tool.description, /ChatGPT 대화창/);
    assert.match(tool.description, /같은 소유자·대화/);
  }
  return mode;
}

/** Confirm that the actual owner HTTP result supports the same plain-text menu. */
export function checkPilotChatResult(result,name) {
  assert.equal(result.structuredContent.status,'ready');
  const text=result.content.filter(p=>p.type==='text').map(p=>p.text).join('\n');
  const mode=a2uiPresentation();
  checkPilotSurface(result.structuredContent);
  if(mode!=='widget') {
    assert.ok(text.includes(CHAT_NUMBER_HINT));
    assert.equal(text.split(CHAT_NUMBER_HINT).length-1,1);
    const p=result.structuredContent,scope=menuScope(name,p.model,p.contextBinding);
    assert.ok(scope,'실제 원자료 결속이 포함된 목록 구분값');
    assert.ok(text.includes('업무 구분: '+scope.label));
    assert.ok(text.includes('목록 구분값: '+scope.ref));
    assert.equal(text.split('목록 구분값: '+scope.ref).length-1,1);
  } else {
    assert.ok(!text.includes(CHAT_NUMBER_HINT));
    assert.ok(!text.includes('목록 구분값: '));
  }
}

/** Check additive numbered evidence against the already resolved original selection. */
export async function checkNumberedRecovery({owner,name,displayName,model,request,selection,items,idField,metadata,original,code}) {
  const index=items.findIndex(item=>item.id===selection[idField]);
  assert.ok(index>=0);
  const displayedChoice={number:index+1,label:items[index].label};
  const scope=menuScope(displayName,model,selection.contextBinding);
  assert.ok(scope);
  const numbered={...selection,displayedChoice:{...displayedChoice,menuRef:scope.ref}};
  const call=async sel=>owner.callTool({name,arguments:{request,selection:sel},_meta:metadata});
  const legacyNumbered=await call({...selection,displayedChoice});
  assert.notEqual(legacyNumbered.isError,true,JSON.stringify(legacyNumbered));
  assert.deepEqual(legacyNumbered.structuredContent,original.structuredContent);
  const accepted=await call(numbered);
  assert.notEqual(accepted.isError,true,JSON.stringify(accepted));
  assert.deepEqual(accepted.structuredContent,original.structuredContent);
  assert.equal(accepted.structuredContent.resolution.externalExecutionAllowed,false);
  const invalidReceipts=[{...displayedChoice,number:items.length+1},
    {...displayedChoice,label:displayedChoice.label+' (이전 표시)'}];
  if(items.length>1) invalidReceipts.push({...displayedChoice,number:index===0?2:1});
  for(const evidence of invalidReceipts) {
    const rejected=await call({...selection,displayedChoice:evidence});
    assert.equal(rejected.isError,true);
    assert.equal(rejected.structuredContent.status,code+'_DISPLAYED_CHOICE_MISMATCH');
    assert.equal(rejected.structuredContent.resolution,undefined);
  }
  const other=menuScope(displayName==='jh_a2ui_choices'?'jh_a2ui_device':'jh_a2ui_choices',model,selection.contextBinding);
  const wrongScope=await call({...numbered,displayedChoice:{...numbered.displayedChoice,menuRef:other.ref}});
  assert.equal(wrongScope.isError,true);
  assert.equal(wrongScope.structuredContent.status,code+'_MENU_SCOPE_MISMATCH');
  assert.equal(wrongScope.structuredContent.resolution,undefined);
  const old=menuScope(displayName,{...model,sourceRevision:model.sourceRevision+'-old'},selection.contextBinding);
  const wrongRevision=await call({...numbered,displayedChoice:{...numbered.displayedChoice,menuRef:old.ref}});
  assert.equal(wrongRevision.isError,true);
  assert.equal(wrongRevision.structuredContent.status,code+'_MENU_SCOPE_MISMATCH');
  return numbered;
}

/** 원 모델 계약은 유지하고 문자 모드에서만 중복 화면 구성을 제외한다. */
export function checkPilotSurface(payload) {
  if(a2uiPresentation()==='text')assert.equal(payload.a2ui,undefined);
  else assert.equal(payload.a2ui.length,1);
}
