import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {readFile} from 'node:fs/promises';
import {parseInput,planEntry,routeInput,historyCheck} from './ledger-input.mjs';
import {applyMealEntry,applyMaintenanceEntry} from '../host-personal-assistant/finance.mjs';
import {names} from './ledger-chat.mjs';

test('anchored grammar leaves quoted, mixed, impossible dates and payments alone',()=>{
 for(const s of ['오늘 점심 3,00원 기록','예시 오늘 식사 100원 기록','2026-02-29 커피 200원 기록',
 '2026-02 입금 관리비 100원 기록','2026-02 101호 관리비 100원 입금 기록','오늘 식비 100원 기록 후 삭제',
 '오늘 점심 -30원 기록','오늘 커피 20원 기록\n관리비'])assert.equal(parseInput(s,'2026-01-01'),null);
 assert.equal(parseInput('오늘 커피 20원 기록'),null);
 assert.equal(parseInput('오늘 점심 30,000원 커피 2,000원 기록해줘','2026-12-11').fields.coffeeAmount,2000);
});
test('partial additions keep existing values and reject silent corrections',()=>{
 const state=applyMealEntry(null,{operation:'record',expectedRevision:0,cycleId:'a',entryId:'b',
   sourceRef:'s1',eventId:'e1',mealAmount:10000,date:'2026-12-11'}).state;
 const plan=(s,ref='s2')=>planEntry(parseInput('2026-12-11 '+s),state,ref);
 assert.equal(plan('식사 10000원 기록').reason,'SAME_VALUE');
 assert.equal(plan('식사 20000원 기록').reason,'CORRECTION_REQUIRED');
 assert.equal(plan('식사 20000원 정정').before.mealAmount,10000);
 assert.equal(plan('커피 2000원 기록').after.mealAmount,10000);
 assert.equal(plan('커피 2000원 기록','s1').reason,'SOURCE_ALREADY_USED');
});
test('more than one charge in a period requires explicit selection',()=>{
 let state=null;
 for(const i of [0,1])state=applyMaintenanceEntry(state,{operation:'record_charge',expectedRevision:i,
   period:'2026-12',partyRef:'101호',entryId:'charge'+i,eventId:'e'+i,sourceRef:'ref'+i,amount:100}).state;
 assert.equal(planEntry(parseInput('2026-12 101호 관리비 200원 정정'),state,'s').reason,'MULTIPLE_TARGETS');
});
test('no access from development prompts, no stale historical source',async()=>{
 const rpc={call(){assert.fail()}};
 assert.equal((await routeInput(rpc,{}, {intent:'development'},'오늘 점심 1000원 기록')).reason,'NOT_PERSONAL');
 await assert.rejects(historyCheck({call:async()=>({results:[{library_file_id:'one',version_id:'2'}]})},
    {fileId:'one',version:'1'}),/HISTORY_CHANGED/);
});
test('preview to verified save, stale edits denied, replay without double write',async()=>{
 const binding=mode=>({libraryFileId:mode,ownerScope:'personal-jh',name:names[mode],providerId:'library',ledgerId:'m-'+mode});
 const config={meal:binding('meal'),maintenance:binding('maintenance'),guardFileId:'guard'};
 let ledger={schema:'jh.personal.maintenance.v1',revision:0,events:[],entries:[],cycles:[],currentCycleId:null};
 let guard={schema:'jh.ledger.guard.v1',ownerScope:'personal-jh',generation:0,document:{schemaVersion:1,records:{}}};
 let writes=0;
 const rpc={async call(op,a){
   if(op==='LEDGER_READ')return {results:[{library_file_id:'maintenance',name:names.maintenance,
     version_id:String(ledger.revision),has_more:false,content:[JSON.stringify(ledger)]}]};
   if(op==='GUARD_READ')return {fileId:'guard',version:guard.generation,state:structuredClone(guard)};
   if(op==='GUARD_CAS'){assert.equal(a.expectedVersion,guard.generation);guard=a.state;return {fileId:'guard',version:guard.generation};}
   assert.equal(op,'LEDGER_CAS');assert.equal(a.expected_current_version,ledger.revision);
   ledger=JSON.parse(await readFile(a.file,'utf8'));writes++;
   return {status:'succeeded',library_file_id:'maintenance',current_version_number:ledger.revision};
 }};
 const ctx={threadRef:'thread',taskId:'test',intent:'personal',sourceRef:'test:1',action:'preview',workspaceDirectory:tmpdir()};
 const s='2026-12 101호 관리비 30,000원 기록';
 const ask=(text=s)=>routeInput(rpc,config,ctx,text);
 const pre=await ask();assert.equal(pre.status,'proposed');assert.equal(writes,0);
 Object.assign(ctx,{action:'persist',allowLedgerWrite:true,approvedFingerprint:pre.hostOnly.fingerprint});
 assert.equal((await ask(s.replace('30,000','31,000'))).reason,'PREVIEW_CHANGED');
 assert.equal((await ask()).writeVerified,true);
 assert.equal((await ask()).reason,'SOURCE_ALREADY_USED');
 assert.equal(writes,1);
 ctx.sourceRef='test:2';ctx.action='preview';
 const change='2026-12 101호 관리비 31,000원 정정';
 const edit=await ask(change);
 assert.equal(edit.before.amount,30000);
 Object.assign(ctx,{action:'persist',approvedFingerprint:edit.hostOnly.fingerprint});
 assert.equal((await ask(change)).writeVerified,true);
 assert.equal(ledger.entries.length,1);assert.equal(ledger.entries[0].amount,31000);
 assert.equal(writes,2);
});
import {createHash} from 'node:crypto';
test('ordinary weekday lunch is not silently assigned to the Friday group',async()=>{
 const result=await routeInput({call(){assert.fail()}},{meal:{name:names.meal,ownerScope:'personal-jh'}},
   {intent:'personal',todayKst:'2026-12-15',sourceRef:'s',action:'preview'},'오늘 점심 12000원 기록');
 assert.equal(result.reason,'CONFIRM_MEAL_GROUP');
});
test('pinned workbook stays separate and prevents historical overlap',async()=>{
 const content=['1,,,,,,4','4,2025-01-01 ~ 2025-01-02,1,4,4,8,2',
   ...Array.from({length:11},(_,i)=>[5+i,'2025-01-'+String(i+3).padStart(2,'0'),1,8,4,12,3,'사용자 직접 입력'].join(',')),
   '17,subtotal,11,88,44,132,33','18,total,12,92,48,140,35'];
 const history={fileId:'sheet',version:'1',digest:createHash('sha256').update(content.join('\n')).digest('hex')};
 const rpc={call:async op=>{
   assert.equal(op,'HISTORY_READ');
   return {results:[{library_file_id:'sheet',version_id:'1',has_more:false,content}]};
 }};
 const {review}=await historyCheck(rpc,history);
 assert.equal(review.cumulative,140);assert.equal(review.balanceDue,null);
 const result=await routeInput(rpc,{history,meal:{ownerScope:'personal-jh',name:names.meal}},
  {intent:'personal',action:'preview',sourceRef:'s'},'2025-01-03 식비 8원 기록');
 assert.equal(result.reason,'HISTORICAL_PERIOD');
 content[2]+=',change';
 await assert.rejects(historyCheck(rpc,history),/HISTORY_CHANGED/);
});
