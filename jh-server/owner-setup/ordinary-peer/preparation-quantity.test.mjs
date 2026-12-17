import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openPeerService} from './peer-service.mjs';
const owner="preparation-fixture";
function fixture(t){
  const stateDir=mkdtempSync(join(tmpdir(),'jh-stats-scope-'));
  const config={stateDir,accountDigest:owner,serverOrigin:'https://example.invalid'};
  const peer=openPeerService({config,noticeJson:JSON.stringify({event:'갈색 모임',pickup:'합성 자료대'}),
    statisticsJson:JSON.stringify([{event:'갈색 모임',teams:[{label:'해팀',confirmed:3},{label:'달팀',confirmed:8}]}]),recordPilot(){}});
  t.after(()=>{peer.close();rmSync(stateDir,{recursive:true,force:true});});
  const session=()=>({owner,aud:config.serverOrigin,client:'local-test'});
  return {peer,config,session,ask:a=>peer.ask(a,session),accept:a=>peer.accept(a,session)};
}
const req={actor:'preparation',requester:'development',purpose:'재고 점검',question:'필요 10개, 실입고 4개, 예정 2개면 지금 부족량은?',retryKey:'preparation-quantity-retry'};
test('current and projected balance, scoped retry, client and owner checks',async t=>{
 const f=fixture(t);
 const r=(await f.ask(req)).structuredContent;
 assert.equal(r.operation,'supply_shortage');
 assert.equal(r.text,'실제 부족량은 6개입니다. 예정분까지 입고되면 4개가 부족합니다.');
 assert.equal((await f.ask(req)).structuredContent.replyRef,r.replyRef);
 assert.ok((await f.ask({...req,question:'다른 요청'})).isError);
 assert.ok((await f.peer.ask(req,()=>({...f.session(),owner:'unknown'}))).isError);
 assert.ok((await f.ask({...req,workInput:{}})).isError);
});
test('no guessing, preserve pickup and cap surplus',async t=>{
 const f=fixture(t);
 const query=async question=>(await f.ask({...req,question,retryKey:undefined})).structuredContent;
 for(const q of ['준비 일정 알려줘',...['-4개','4박스','4~5개','미정','4개, 실입고 7개','400000000000000000개'].map(v=>req.question.replace('4개',v))])
  assert.equal((await query(q)).status,'awaiting_role_work');
 assert.match((await query(req.question.replace('4개','14개')+' 회신번호도 알려 주세요.')).text,/0개.*0개/);
 assert.equal((await query('갈색 모임 자료 어디서 받아요?')).operation,'event_pickup');
});
