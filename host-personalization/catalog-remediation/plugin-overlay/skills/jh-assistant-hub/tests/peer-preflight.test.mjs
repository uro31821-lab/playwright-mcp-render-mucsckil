import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openPeerTurn,peerRequestKey} from '../scripts/peer-turn.mjs';
import {checkPeerSchema} from '../scripts/peer-capabilities.mjs';
import {openM4Journal} from '../scripts/m4-journal.mjs';
import {dispatch} from '../scripts/cli.mjs';
import {input as makeRouteInput} from './fixtures/inhibition.mjs';
import {hostTools} from './fixtures/peer-host-fixtures.mjs';

// Recorded schemas are test fixtures, never host authorization or runtime defaults.
const pair=(field)=>[{ref:'가',[field]:[]},{ref:'나',[field]:[]}];
const inputs={
  photo:{observations:[{ref:'가',match:'seen',captureTimeMs:123,detail:'흰 표식'}]},
  pricing:{offers:[{name:'가',price:300,quantity:3},{name:'나',price:250,quantity:2}]},
  shopping:{dailyUse:2,horizonDays:5,stock:1,packSize:4,unit:'개'},
  revenue:{cumulativeRevenue:120,actualWorkdays:3,totalWorkdays:20},
  billing:{baselineCosts:100,baselineRefunds:0,alternativeCosts:80,alternativeRefunds:10},
  cleanup:{name:'원본',createdAt:'2026-12-01T00:00:00Z',asOf:'2026-12-09T00:00:00Z'},
  history:{periods:[{label:'이전',start:2001,end:2005},{label:'현재',start:2005,end:null}]},
  official_document:{noticeId:'N',documents:[{ref:'원문',noticeId:'N',text:'제출 기한: 12월 20일'}]},
  government_services:{as_of:'2026-12-09',requirements:[{id:'A',document_type:'등본',subject_ref:'주체',
    options:{original:true,copies:1,language:'한국어',detail:null}}],documents:[{ref:'D',document_type:'등본',
    subject_ref:'주체',read_status:'verified',options:{original:true}}]},
  nostalgia:{birthYear:1980,records:[{label:'첫 행사',year:2001}]},
  repair:{scopeItems:['설치'],quotes:pair('entries')},
  suggestion:{route:{from:'repair',to:'idea',context:'견적'},workRecords:[
    {from:'repair',to:'idea',context:'견적',task:'대조',source:'trial',returned:null}]},
  food:{menuItems:['곁들임'],menus:pair('entries')},
  reservation:{window:{day:'same_day',earliestStart:'09:00',latestEnd:null},
    slots:[{ref:'가',day:'same_day',start:'10:00',end:null}]},
  camera:{cameraCriteria:[{field:'orientation',value:'portrait'}],plans:[
    {ref:'가',settings:[{field:'orientation',value:null,quote:'미기재'}]},
    {ref:'나',settings:[{field:'orientation',value:'portrait',quote:'세로'}]}]},
  audio:{audioItems:['1 kHz'],presets:[{ref:'가',entries:[{item:'1 kHz',value:null,unit:null}]},
    {ref:'나',entries:[{item:'1 kHz',value:-3,unit:'dB'}]}]},
  insurance:{policyItems:['접수'],excerpts:pair('entries')},
  personal:{preferenceQuery:{context:'전시',item:'낭독'},preferenceRecords:[
    {context:'전시',item:'낭독',ref:'P',order:null,scope:'standing',action:'withdraw',value:null}]},
  medication:{leafletItems:['창구'],leaflets:pair('entries')},
  tropical_trading:{ruleName:'검토 표식',ruleRecords:[{rule:'검토 표식',ref:'R',action:'withdraw',corrects:'R0',quote:null}]}
};
const initial=new Set(['photo','pricing','shopping','revenue','billing','cleanup']);
const spec=(actor,workInput=inputs[actor])=>({requester:'preparation',actor,question:'원문 기준으로 확인해 주세요.',purpose:'입력 대조',workInput});
const open=(tool,callback)=>openPeerTurn({threadId:'room',turnId:'turn',activePeerTool:tool,askPeer:callback});
const codepoints=value=>[...value].length;

async function blocked(call,request,status) {
  let captured;
  await assert.rejects(call(request),error=>{
    captured=error;
    assert.equal(error.code,'PEER_PREFLIGHT_BLOCKED');
    assert.equal(error.preflight.status,status);
    assert.equal(error.preflight.callDispatched,false);
    assert.equal(error.preflight.inputPreserved,true);
    assert.deepEqual(error.originalRequest,request);
    assert.ok(Object.isFrozen(error.originalRequest));
    assert.equal(Object.keys(error).includes('originalRequest'),false);
    assert.equal(Object.hasOwn(error,'replyRef'),false);
    assert.equal(Object.hasOwn(error,'structuredContent'),false);
    return true;
  });
  return captured;
}

test('T07: all 20 current typed contracts accept full inputs and reject extra, missing and mistyped fields',async t=>{
  for(const [actor,input] of Object.entries(inputs))await t.test(actor,async()=>{
    let calls=0;
    const consult=open(hostTools.current,args=>{calls++;return args;});
    const sent=await consult(spec(actor));
    assert.deepEqual(sent.workInput,input);
    assert.equal(sent.question,spec(actor).question);
    assert.ok(Object.isFrozen(sent));assert.ok(Object.isFrozen(sent.workInput));
    for(const badInput of [{...input,'private original phrase':true},{},42])
      await blocked(consult,spec(actor,badInput),'blocked_input_invalid');
    assert.equal(calls,1);
  });
});

test('T07: the recorded six-branch host keeps six typed contracts and carries all 14 short additions intact',async()=>{
  for(const [actor,input] of Object.entries(inputs)) {
    const sent=await open(hostTools.legacy,args=>args)(spec(actor));
    if(initial.has(actor))assert.deepEqual(sent.workInput,input,actor);
    else {
      assert.equal(sent.workInput,undefined,actor);
      const line=sent.question.split('\n').at(-1);
      assert.match(line,/^JH_[A-Z_]+_V1=/);
      assert.deepEqual(JSON.parse(line.slice(line.indexOf('=')+1)),actor==='history'?input.periods:input,actor);
      assert.ok(codepoints(sent.question)<=2200);
    }
  }
});

test('T05: two valid 1116-character notice originals use typed input; legacy blocks without losing one character',async()=>{
  const text='원문🙂\\"\n'.repeat(186); // 6 codepoints per unit; JSON escapes expand the carrier.
  assert.equal(codepoints(text),1116);
  const input={noticeId:'긴공문',documents:[{ref:'A',noticeId:'긴공문',text},{ref:'B',noticeId:'긴공문',text}]};
  const request={...spec('official_document',input),receiptRequested:true};
  let calls=0;
  const error=await blocked(open(hostTools.legacy,()=>calls++),request,'blocked_legacy_payload_limit');
  assert.equal(error.message,'PEER_QUESTION_TOO_LONG');assert.equal(calls,0);
  assert.ok(error.preflight.questionCodePoints>2200);
  assert.equal(error.originalRequest.workInput.documents[0].text,text);
  assert.equal(error.originalRequest.workInput.documents[1].text,text);
  assert.doesNotMatch(JSON.stringify(error),/긴공문|원문|🙂/);
  assert.throws(()=>{error.originalRequest.workInput.documents[0].text='수정';},TypeError);
  const sent=await open(hostTools.current,args=>args)(request);
  assert.deepEqual(sent.workInput,input);
  assert.equal(sent.question,request.question+' 회신번호도 알려 주세요.');
});

test('T06: complete legacy question, receipt, newline and escaped JSON obey 2199/2200/2201 codepoint boundaries',async t=>{
  for(const text of ['한국어 원문','🙂🚀 한글','인용 "말" \\ 경로\n다음 줄']) {
    for(const receiptRequested of [false,true])for(const target of [2199,2200,2201]) {
      await t.test(`${JSON.stringify(text)} receipt=${receiptRequested} size=${target}`,async()=>{
        const input={noticeId:'N',documents:[{ref:'R',noticeId:'N',text}]};
        const suffix=(receiptRequested?' 회신번호도 알려 주세요.':'')+'\nJH_NOTICE_V1='+JSON.stringify(input);
        const question='🙂'.repeat(target-codepoints(suffix));
        const request={...spec('official_document',input),question,receiptRequested};
        let calls=0;
        const consult=open(hostTools.legacy,args=>{calls++;return args;});
        if(target>2200) {
          const error=await blocked(consult,request,'blocked_legacy_payload_limit');
          assert.equal(error.preflight.questionCodePoints,target);assert.equal(calls,0);
        } else {
          const sent=await consult(request);
          assert.equal(codepoints(sent.question),target);assert.equal(calls,1);
          const original=JSON.parse(sent.question.slice(sent.question.indexOf('JH_NOTICE_V1=')+13));
          assert.deepEqual(original,input);
          assert.equal(sent.question.slice(0,question.length),question);
        }
      });
    }
  }
});

test('incomplete, ambiguous, unknown and unsupported host contracts remain distinct and never dispatch',async()=>{
  const variants=[
    ['missing',undefined,'blocked_schema_inconclusive'],
    ['wrong tool',{...hostTools.current,name:'unknown'},'blocked_schema_inconclusive']
  ];
  const alter=(label,fn,status='blocked_schema_inconclusive')=>{
    const tool=structuredClone(hostTools.current);fn(tool.inputSchema);variants.push([label,tool,status]);
  };
  const notice=s=>s.properties.workInput.anyOf.find(b=>b.properties?.noticeId);
  alter('partial root',s=>delete s.properties.question);
  alter('unknown actor',s=>s.properties.actor.enum=s.properties.actor.enum.filter(a=>a!=='official_document'),'blocked_schema_stale');
  alter('unknown generation',s=>s.properties.workInput.anyOf=s.properties.workInput.anyOf.filter(b=>!b.properties?.noticeId));
  alter('partial role',s=>notice(s).required=[]);
  alter('ambiguous role',s=>s.properties.workInput.anyOf.push(structuredClone(notice(s))));
  alter('unimplemented keyword',s=>notice(s).if={properties:{noticeId:{const:'N'}}});
  alter('unresolved reference',s=>notice(s).properties.documents.items={$ref:'#/missing'});
  alter('cyclic reference',s=>notice(s).properties.documents.items={$ref:'#/properties/workInput/anyOf/13/properties/documents/items'});
  alter('unconfirmed dialect',s=>s.$schema='https://json-schema.org/draft/2020-12/schema');
  for(const [label,tool,status] of variants) {
    let calls=0;
    await blocked(open(tool,()=>calls++),spec('official_document'),status);
    assert.equal(calls,0,label);
  }
});

test('preflight validates the entire outgoing argument object, not only workInput',async()=>{
  for(const change of [
    s=>{s.properties.question.maxLength=3;},
    s=>{s.properties.requester.enum=['guide'];},
    s=>{s.properties.retryKey.pattern='^no-retry$';},
    s=>{s.properties.mustSupply={type:'string'};s.required.push('mustSupply');}
  ]) {
    const tool=structuredClone(hostTools.current);change(tool.inputSchema);
    let calls=0;
    await blocked(open(tool,()=>calls++),spec('official_document'),'blocked_input_invalid');
    assert.equal(calls,0);
  }
  const error=await blocked(open(hostTools.current,()=>assert.fail()),
    spec('official_document',{...inputs.official_document,'DO NOT LOG THIS ORIGINAL':true}),'blocked_input_invalid');
  assert.doesNotMatch(JSON.stringify(error),/DO NOT LOG/);
});

test('T08 transport: amendments, replacements, withdrawal text, cycles, duplicates and nullable periods retain source data',async()=>{
  const texts=[
    [{ref:'A',noticeId:'N',text:'제출기한: 12월 1일'},{ref:'B',noticeId:'N',text:'제출기한: 12월 2일',corrects:'A',mode:'amend'}],
    [{ref:'A',noticeId:'N',text:'종전 안내'},{ref:'B',noticeId:'N',text:'이 공고를 철회합니다.',corrects:'A',mode:'replace'}],
    [{ref:'A',noticeId:'N',text:'첫 원문',corrects:'B',mode:'amend'},{ref:'B',noticeId:'N',text:'두 번째 원문',corrects:'A',mode:'amend'}],
    [{ref:'A',noticeId:'N',text:'원문'},{ref:'A',noticeId:'N',text:'원문'}]
  ];
  for(const tool of [hostTools.current,hostTools.legacy])for(const documents of texts) {
    const input={noticeId:'N',documents};
    const sent=await open(tool,args=>args)(spec('official_document',input));
    const preserved=sent.workInput??JSON.parse(sent.question.split('JH_NOTICE_V1=')[1]);
    assert.deepEqual(preserved,input);
  }
  const packet={isError:true,content:[{type:'text',text:'기술적 차단'}]};
  assert.strictEqual(await open(hostTools.current,()=>packet)(spec('history')),packet);
  // No local calculator is invoked or introduced; these are transport checks,
  // not evidence that an inconsistent notice graph has a confirmed resolution.
});

test('T11: deduplication, concurrent calls and explicit failed-transport retry preserve first immutable arguments',async()=>{
  let calls=0;const seen=[];
  const consult=open(hostTools.current,async args=>{
    calls++;seen.push(args);if(calls===1)throw Error('transport lost');return {received:true};
  });
  const request=spec('official_document');
  await assert.rejects(consult(request),/transport lost/);
  const [one,two]=await Promise.all([consult({...request,question:'다시 확인',receiptRequested:true}),consult(request)]);
  assert.strictEqual(one,two);assert.equal(calls,2);assert.strictEqual(seen[0],seen[1]);
  assert.equal(seen[1].question,request.question);
  assert.throws(()=>{seen[1].workInput.documents[0].text='변조';},TypeError);
  request.workInput={...request.workInput,documents:[{ref:'새것',noticeId:'N',text:'새 원문'}]};
  await consult(request);assert.equal(calls,3);
});

test('auditing computes the existing retry identity directly without a fake tool invocation',()=>{
  const request={threadId:'room',turnId:'turn',...spec('revenue')};
  const sorted={actualWorkdays:3,cumulativeRevenue:120,totalWorkdays:20};
  const expected=createHash('sha256').update(JSON.stringify(['room','turn','preparation','revenue',['native',sorted]])).digest('hex');
  assert.equal(peerRequestKey(request),expected);
  assert.equal(peerRequestKey({...request,question:'다시 확인',purpose:'표현만 변경'}),expected);
});

test('ordinary dispatch and the actual M4 journal path forward the host definition before any transport receipt',async t=>{
  for(const mode of ['current','names_only'])await t.test(mode,async t=>{
    const directory=mkdtempSync(join(tmpdir(),'jh-preflight-consumer-'));
    const input=makeRouteInput({helpers:['billing'],required:[]});
    const scope={ownerScope:'test:owner',taskId:'test:preflight',grantRef:'test:grant',threadId:input.threadId,sourceRef:input.sourceRef};
    const grant={purpose:'m4_single_turn',sourceClass:'offline_synthetic',workKind:'development_test',active:true,contentApproved:true};
    const journal=openM4Journal({directory,scope,grant});
    t.after(()=>{journal.close();rmSync(directory,{recursive:true,force:true});});
    const activePeerTool=mode==='current'?hostTools.current:{name:'jh_ask_peer'};
    let calls=0;
    const window=journal.openPeerWindow({activePeerTool,askPeer:args=>{calls++;return args;}});
    const host={...journal.host,routeInput:input,consultPeer:window.consultPeer};
    dispatch({op:'ordinary.route',input},host);
    const request={...spec('billing'),requester:'revenue'};
    const consult=req=>dispatch({op:'ordinary.peer_consult',...req},host);
    if(mode==='current') {
      const sent=await consult(request);assert.deepEqual(sent.workInput,request.workInput);assert.equal(calls,1);
      assert.equal(journal.sources().filter(e=>e.kind==='peer_consult_start').length,1);
    } else {
      await blocked(consult,request,'blocked_schema_inconclusive');assert.equal(calls,0);
      assert.equal(journal.sources().filter(e=>['peer_consult_start','peer_consult_end'].includes(e.kind)).length,0);
      const {workInput,...textOnly}=request;
      await consult(textOnly);assert.equal(calls,1); // Existing unstructured/Station-style path remains available.
    }
  });
});

test('bounded schema validator handles current nullable/map shapes and refuses unknown constraints',()=>{
  assert.equal(checkPeerSchema({type:['boolean','null']},null).state,'valid');
  assert.equal(checkPeerSchema({type:['boolean','null']},'yes').state,'invalid');
  assert.equal(checkPeerSchema({type:'object',additionalProperties:{type:'integer'}},{x:1}).state,'valid');
  assert.equal(checkPeerSchema({type:'object',additionalProperties:{type:'integer'}},{'private key':'1'}).state,'invalid');
  assert.equal(checkPeerSchema({type:'string',maxLength:1},'🙂').state,'valid');
  assert.equal(checkPeerSchema({type:'string',format:'date-time'},'2026-02-30T00:00:00Z').state,'invalid');
  assert.equal(checkPeerSchema({type:'string',format:'date-time'},'2024-02-29T00:00:00Z').state,'valid');
  assert.equal(checkPeerSchema({type:'string',format:'email'},'x@example.test').state,'inconclusive');
  assert.equal(checkPeerSchema({type:'object',unevaluatedProperties:false},{}).state,'inconclusive');
});
