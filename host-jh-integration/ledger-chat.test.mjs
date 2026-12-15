import test from 'node:test';
import assert from 'node:assert/strict';
import {identify,present,queryLedger,names} from './ledger-chat.mjs';
const binding={name:names.meal,libraryFileId:'one',ownerScope:'personal-jh',ledgerId:'m',providerId:'library'};
const cfg={meal:binding,participants:4};
const req={text:'금요일 모임 정산 보여줘'};
test('route queries without inventing a month, scope or mutation',()=>{
 for(const q of [req.text,'식비 합계','식사 커피 정산 얼마야?']) assert.equal(identify(q),'meal');
 assert.equal(identify('관리비 내역 보여줘'),'maintenance');
 for(const q of ['관리비 정정해','식비 2만원 기록','11월 관리비 내역','관리비와 식비 합계','관리비 입금 확인','식비 삭제 후 보여줘',null]) assert.equal(identify(q),null);
});
test('chat cannot replace a binding or submit a write',async()=>{
 const no={call(){assert.fail()}};
 for(const x of [{action:'persist'},{fileId:'two'},{mode:'maintenance'}])
  assert.equal((await queryLedger(no,cfg,{...req,...x})).status,'unmatched');
 for(const patch of [{name:'TEST_ONLY.json'},{ownerScope:'test'},{libraryFileId:null}]){
  await assert.rejects(queryLedger(no,{...cfg,meal:{...binding,...patch}},req),/BINDING_REQUIRED/);
 }
});
test('one pinned read and no false zero for an empty cycle',async()=>{
 let n=0;
 const result=await queryLedger({call(op,args){
  n++;assert.equal(op,'LEDGER_READ');assert.equal(args.fileId,'one');
  return {results:[{library_file_id:'one',version_id:'0',name:names.meal,has_more:false,content:[JSON.stringify({schema:'jh.personal.meals.v1',events:[],entries:[],revision:0,cycles:[],currentCycleId:null})]}]};
 }},cfg,req);
 assert.equal(n,1);assert.equal(result.status,'ready');assert.doesNotMatch(result.lines[0],/0원/);
});
test('no payment report does not imply a missed payment',()=>{
 assert.match(present('maintenance',[{charged:500,paid:0,paymentEvidence:'no_payment_report'}])[0],/납부 여부 미확인/);
 assert.match(present('maintenance',[{charged:500,paid:600,balance:-100,paymentEvidence:'user_reported'}])[0],/초과액 100원/);
});
test('incomplete items and integer remainder are visible',()=>{
 assert.match(present('meal',{rows:[{}],complete:false,knownSubtotal:2,missing:[{}]})[0],/보류/);
 assert.match(present('meal',{rows:[{}],complete:true,total:5,participants:2,perPerson:{wholeWonPerPerson:2,remainderWon:1}})[1],/남은 금액 1원/);
});
