import assert from 'node:assert/strict';
import {a2uiPresentation, CHAT_NUMBER_HINT} from '../chat-first.mjs';

/** Inspect the actual MCP tools/list descriptor, not a synthetic UI stub. */
export function checkPilotPresentation(tool, resourceUri) {
  assert.equal(tool._meta['openai/widgetAccessible'], false);
  const mode = a2uiPresentation();
  if (mode === 'widget') {
    assert.equal(tool._meta['openai/outputTemplate'], resourceUri);
    assert.equal(tool._meta.ui.resourceUri, resourceUri);
  } else {
    assert.equal(mode, 'chat');
    assert.equal(tool._meta.ui, undefined, 'Native card must not be advertised in chat-first mode');
    assert.equal(tool._meta['openai/outputTemplate'], undefined);
    assert.match(tool.description, /ChatGPT 대화창/);
    assert.match(tool.description, /같은 소유자·대화/);
  }
  return mode;
}

/** Confirm that the actual owner HTTP result supports the same plain-text menu. */
export function checkPilotChatResult(result) {
  assert.equal(result.structuredContent.status,'ready');
  const text=result.content.filter(p=>p.type==='text').map(p=>p.text).join('\n');
  const mode=a2uiPresentation();
  if(mode==='chat') {
    assert.ok(text.includes(CHAT_NUMBER_HINT));
    assert.equal(text.split(CHAT_NUMBER_HINT).length-1,1);
  } else assert.ok(!text.includes(CHAT_NUMBER_HINT));
}

/** Check additive numbered evidence against the already resolved original selection. */
export async function checkNumberedRecovery({owner,name,request,selection,items,idField,metadata,original,code}) {
  const index=items.findIndex(item=>item.id===selection[idField]);
  assert.ok(index>=0);
  const displayedChoice={number:index+1,label:items[index].label};
  const numbered={...selection,displayedChoice};
  const call=async sel=>owner.callTool({name,arguments:{request,selection:sel},_meta:metadata});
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
  return numbered;
}
