import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatch} from '../scripts/cli.mjs';
import {catalog} from '../scripts/router.mjs';
import {hostTools,generationTool} from './fixtures/peer-host-fixtures.mjs';
const actors=catalog.entries.filter(x=>!['general','memory'].includes(x.id));
const requester='preparation';
const text='같은 자료 기준 첫 번째 단가가 180원 낮습니다.';
function returned(actor,extra) {
  return {content:[{type:'text',text}],structuredContent:{actor,requester,text,
    status:'returned_to_model',replyRef:'receipt',scope:'active_tool_call',
    originalQuestionVerified:false,finalDisplayVerified:false,...extra}};
}
function consume(actor,result,more={}) {
  return dispatch({op:'ordinary.peer_return',actor,requester,result,...more});
}
function pending(role) {
  const from=role.id===requester?'statistics':requester;
  return {op:'ordinary.peer_work',actor:role.id,requester:from,result:{structuredContent:{
    origin:'host_handoff',status:'awaiting_role_work',actor:role.id,requester:from,requestRef:'pending',
    returnToken:'private-token',skill:role.skill??null,capability:role.requiresCapability??null}}};
}
test('all 41 real roles map to their published skill or observed capability; a challenge never counts as a reply',()=>{
  assert.equal(actors.length,41);
  assert.ok(actors.some(role=>role.id==='jh-ingyebiseo' && role.skill==='jh-ingyebiseo'));
  for(const role of actors) {
    const req=pending(role),part=dispatch(req);
    assert.equal(part.peerWorkCompleted,false);assert.equal(part.actor,role.id);
    assert.equal(Object.hasOwn(part,'returnToken'),false);
    assert.throws(()=>dispatch({...req,op:'ordinary.peer_return'}),/PEER_RETURN_UNVERIFIED/);
  }
});
test('a different receiver, policy, unregistered actor or absent token cannot supply the next action',()=>{
  const role=actors.find(r=>r.id==='camera');
  for(const wrong of [{actor:'food'},{skill:'jh-meokbiseo'},{capability:null},{returnToken:''},{text:'fake reply'}]) {
    const req=pending(role);Object.assign(req.result.structuredContent,wrong);
    assert.throws(()=>dispatch(req),/PEER_WORK_UNVERIFIED/);
  }
});
test('native calculation, host-composed work and handoff without a result cannot be confused',()=>{
  const native=returned('pricing',{basis:'server_calculation',origin:'native',operation:'unit_price_krw'});
  assert.equal(consume('pricing',native).basis,'server_calculation');
  const composite=returned('pricing',{basis:'conversation_material',origin:'host_composed',availability:'available',
    requestRef:'pending',peerWorkVerifiedExternally:false});
  assert.equal(consume('pricing',composite,{expectedRequestRef:'pending'}).peerWorkVerifiedExternally,false);
  for(const wrong of [{},{expectedRequestRef:'old'}]) assert.throws(()=>consume('pricing',composite,wrong),/PEER_RETURN_UNVERIFIED/);
  assert.throws(()=>consume('pricing',native,{expectedRequestRef:'pending'}),/PEER_RETURN_UNVERIFIED/);
  assert.throws(()=>consume('pricing',returned('pricing',{})),/PEER_RETURN_UNVERIFIED/);
  composite.structuredContent.peerWorkVerifiedExternally=true;
  assert.throws(()=>consume('pricing',composite,{expectedRequestRef:'pending'}),/PEER_RETURN_UNVERIFIED/);
});
test('a missing source remains unavailable and never yields a receipt line for a confirmed result',()=>{
  const result=returned('photo',{origin:'host_composed',basis:'unavailable',availability:'unavailable',requestRef:'pending',peerWorkVerifiedExternally:false});
  const answer=consume('photo',result,{expectedRequestRef:'pending',receiptRequested:true});
  assert.equal(answer.availability,'unavailable');assert.equal(answer.receiptLine,null);
  result.structuredContent.availability='available';
  assert.throws(()=>consume('photo',result,{expectedRequestRef:'pending'}),/PEER_RETURN_UNVERIFIED/);
});
function follow(){
  return {threadId:'current',sourceRef:'next',intent:{kind:'continue',primary:'statistics'},
    available:{skills:actors.map(r=>r.skill).filter(Boolean),capabilities:[]},
    material:{goal:'other',basis:'context',resumeTaskRef:'same',targetRef:'event',revision:2,attachments:[]},
    activeTask:{id:'same',threadId:'current',lead:'preparation',helpers:['pricing'],mode:'execute',status:'active',effects:{}}};
}
test('same-room follow-up can change the lead without carrying implied authority or a stale helper',()=>{
  const i=follow();const result=dispatch({op:'ordinary.route',input:i});
  assert.equal(result.taskId,'same');assert.equal(result.lead,'statistics');assert.equal(result.mode,'assist');
  assert.ok(!result.helpers.includes('pricing'));assert.equal(result.materialBinding.targetRef,'event');
  i.intent.explicitAssistant='jh-ingyebiseo';
  assert.equal(dispatch({op:'ordinary.route',input:i}).lead,'jh-ingyebiseo');
});
test('a quoted instruction, another room, another task and an unknown prior transaction never change authority',()=>{
  const i=follow();i.material.basis='quoted';assert.equal(dispatch({op:'ordinary.route',input:i}).lead,'preparation');
  const elsewhere=follow();elsewhere.threadId='different';assert.equal(dispatch({op:'ordinary.route',input:elsewhere}).action,'clarify');
  const different=follow();different.material.resumeTaskRef='other';assert.equal(dispatch({op:'ordinary.route',input:different}).lead,'preparation');
  const pending=follow();pending.activeTask.effects.old={status:'unknown'};
  const result=dispatch({op:'ordinary.route',input:pending});assert.equal(result.requiresResultInspection,true);assert.equal(result.mode,'assist');
});
test('valid requests execute each bound specialist function on supplied data without an external lookup',async()=>{
  const now='2026-11-25T08:00:00Z';
  const fixtures=[
    ['revenue',{cumulativeRevenue:123,actualWorkdays:1,totalWorkdays:4},r=>r.metrics.monthForecast===492],
    ['learning',{topic:'분수',sourceRef:'p1',blocker:'comparison'},r=>r.blocker==='comparison' && !r.answerGenerated],
    ['photo',[{ref:'a',match:'seen',detail:'흰 공',captureTimeMs:12},{ref:'b',match:'seen',detail:'흰 공',captureTimeMs:36}],r=>r.latestDatedSeen[0]==='b'],
    ['weather',{now,segments:[{id:'s',locationKey:'jeju',startAt:now,endAt:now,requiredKinds:['forecast']}],sources:[]},r=>r.status==='needs_check'],
    ['contingency',{now,rankedOptions:[]},r=>r.nextAction==='reconsider_constraints_or_stop'],
    ['pricing',{quote:{itemKey:'a',totalPrice:100,quantity:2,unit:'개',currency:'KRW'},comparables:[]},r=>r.quoteUnitPrice===50 && r.status==='insufficient_data'],
    ['shopping',{dailyUse:2,horizonDays:5,stock:1,packSize:4,unit:'개'},r=>r.recommendedPacks===3],
    ['billing',{period:{start:'2026-11-01',end:'2026-11-30'},currency:'KRW',baseline:{costs:[{label:'기본',amount:320,status:'confirmed'}],refunds:[]},alternative:{costs:[{label:'대안',amount:200,status:'confirmed'}],refunds:[]}},r=>r.cashflowImprovementMinor===120],
  ];
  for(const [actor,input,testResult] of fixtures) {
    const req=pending(actors.find(r=>r.id===actor));
    const actual=await dispatch({...req,op:'ordinary.peer_execute',input});
    assert.ok(testResult(actual.result),actor);assert.equal(actual.requestRef,'pending');
    assert.equal(actual.externalSourceVerified,false);assert.equal(Object.hasOwn(actual,'returnToken'),false);
  }
  const bad=pending(actors.find(r=>r.id==='evidence'));
  await assert.rejects(()=>dispatch({...bad,op:'ordinary.peer_execute',input:{}}),/PEER_LOCAL_OPERATION_UNAVAILABLE/);
});

test('a supplied photo observation table is a native computation, separate from a photo read',()=>{
  const packet=returned('photo',{origin:'native',basis:'server_calculation',operation:'latest_confirmed_observation'});
  assert.equal(consume('photo',packet).operation,'latest_confirmed_observation');
  assert.throws(()=>consume('photo',packet,{externalReadRequired:true}),/CURRENT_EXTERNAL_READ_REQUIRED/);
  for(const fields of [{basis:'server_source'},{operation:'event_pickup'},{availability:'unavailable'},{peerWorkVerifiedExternally:true}]){
    const changed=structuredClone(packet);Object.assign(changed.structuredContent,fields);
    assert.throws(()=>consume('photo',changed),/PEER_RETURN_UNVERIFIED/);
  }
});
test('a source lookup claim must match a separate host-observed read for this role and request',()=>{
  const actor='photo',sourceRef='selection-48';
  const packet=returned(actor,{requestRef:'current-request',origin:'host_composed',basis:'authorized_tool_result',
    sourceRef,peerWorkVerifiedExternally:false,availability:'available'});
  const req={op:'ordinary.peer_return',actor,requester,result:packet,expectedRequestRef:'current-request'};
  const observedPeerRead={actor,requester,requestRef:req.expectedRequestRef,sourceRef,status:'read'};
  assert.equal(dispatch(req).externalReadMatched,false);
  const strict={...req,externalReadRequired:true};
  assert.throws(()=>dispatch(strict),/CURRENT_EXTERNAL_READ_REQUIRED/);
  for(const change of [{actor:'video'},{status:'pending'},{sourceRef:'old-photo'},{requester:'statistics'},{requestRef:'earlier'}]){
    assert.throws(()=>dispatch(strict,{observedPeerRead:{...observedPeerRead,...change}}),/CURRENT_EXTERNAL_READ_REQUIRED/);
  }
  const result=dispatch(strict,{observedPeerRead});
  assert.equal(result.externalReadMatched,true);assert.equal(result.peerWorkVerifiedExternally,false);
  assert.throws(()=>dispatch({...strict,observedPeerRead}),/UNKNOWN_REQUEST_FIELD/);
  const missing=structuredClone(packet);Object.assign(missing.structuredContent,{basis:'unavailable',availability:'unavailable'});
  delete missing.structuredContent.sourceRef;
  const checked=dispatch({...strict,result:missing,receiptRequested:true});
  assert.equal(checked.availability,'unavailable');assert.equal(checked.receiptLine,null);assert.equal(checked.externalReadMatched,false);
});

import {openPeerTurn} from '../scripts/peer-turn.mjs';

test('each peer sees the first receipt request and keeps its first result within one message',async()=>{
  const seen=[];
  const open=(threadId,turnId)=>({consultPeer:openPeerTurn({threadId,turnId,activePeerTool:hostTools.current,askPeer:async args=>{
    seen.push(args);return {id:seen.length,actor:args.actor};
  }})});
  const host=open('room1','turn1');
  const ask=(h,actor,workInput,question='계산해 주세요.')=>dispatch({op:'ordinary.peer_consult',requester,actor,
    question,purpose:'결정',workInput,receiptRequested:true},h);
  const revenue={actualWorkdays:5,totalWorkdays:10,cumulativeRevenue:10000};
  const billing={baselineCosts:100,baselineRefunds:0,alternativeCosts:70,alternativeRefunds:2};
  const [r,b,rAgain,bAgain]=await Promise.all([ask(host,'revenue',revenue),ask(host,'billing',billing),
    ask(host,'revenue',{totalWorkdays:10,actualWorkdays:5,cumulativeRevenue:10000},'회신번호도 알려 주세요.'),
    ask(host,'billing',billing,'검산해 주세요.')]);
  assert.strictEqual(rAgain,r);assert.strictEqual(bAgain,b);assert.equal(seen.length,2);
  assert.ok(seen.every(x=>x.question.endsWith('회신번호도 알려 주세요.')));
  await ask(host,'revenue',{...revenue,actualWorkdays:6});
  await ask(open('room1','turn2'),'revenue',revenue);
  await ask(open('room2','turn1'),'revenue',revenue);
  assert.equal(new Set(seen.map(x=>x.retryKey)).size,5);
});

test('free-text subquestions stay separate and explicit transport retries send the first arguments unchanged',async()=>{
  const history=[];
  const consult=openPeerTurn({threadId:'r',turnId:'t',askPeer:async args=>{
    history.push(args);
    if (history.length===1) throw new Error('transport lost');
    return args.question;
  }});
  const spec={requester,actor:'guide',question:'첫 단계는?',purpose:'절차'};
  await assert.rejects(consult(spec),/transport lost/);
  assert.equal(await consult({...spec,receiptRequested:true}),'첫 단계는?');
  assert.deepEqual(history[0],history[1]);
  assert.equal(await consult({...spec,question:'마지막 단계는?'}),'마지막 단계는?');
  assert.notEqual(history[2].retryKey,history[1].retryKey);
  assert.throws(()=>dispatch({op:'ordinary.peer_consult',...spec}),/CURRENT_PEER_TURN_REQUIRED/);
  assert.throws(()=>openPeerTurn({threadId:'',turnId:'t',askPeer:()=>{}}),/CURRENT_PEER_TURN_REQUIRED/);
});

const oldPhotoBranches=['offers','dailyUse','cumulativeRevenue','baselineCosts','createdAt'];
const peerTool=generationTool;
const photoSpec={requester,actor:'photo',question:'현재 관찰에서 마지막 목격은?',purpose:'관찰 시각 확인',
  workInput:{observations:[{ref:'A',match:'seen',captureTimeMs:1,detail:'표식'}]}};

test('formats the old advertised photo request once and keeps the typed version when available',async()=>{
  for (const mode of ['old','typed','unknown']) {
    const tool=mode==='old'?peerTool(oldPhotoBranches):mode==='typed'?peerTool([...oldPhotoBranches,'observations']):undefined;
    const calls=[];
    const consult=openPeerTurn({threadId:'r',turnId:'u',askPeer:args=>{calls.push(args);return args;},activePeerTool:tool});
    if(mode==='unknown') {
      await assert.rejects(consult(photoSpec),error=>error.preflight.status==='blocked_schema_inconclusive');
      assert.equal(calls.length,0);continue;
    }
    const [one,two]=await Promise.all([consult({...photoSpec,receiptRequested:true}),consult({...photoSpec,receiptRequested:true})]);
    assert.equal(calls.length,1);assert.strictEqual(one,two);
    assert.equal(Object.hasOwn(one,'workInput'),mode!=='old');
    if (mode==='old') {
      const [sentence,line]=one.question.split('\n');
      assert.ok(sentence.endsWith('회신번호도 알려 주세요.'));
      assert.deepEqual(JSON.parse(line.split('=')[1]),photoSpec.workInput.observations);
    } else assert.equal(one.question,photoSpec.question+' 회신번호도 알려 주세요.');
  }
});

test('blocks fabricated envelope fields, truncation and preformatted control lines before sending',async()=>{
  const calls=[];
  const consult=openPeerTurn({threadId:'r',turnId:'u',askPeer:args=>{calls.push(args);return args;},activePeerTool:peerTool(oldPhotoBranches)});
  const row=photoSpec.workInput.observations[0];
  for (const observations of [[],[{...row,externalAccount:'unrelated'}],[{...row,detail:''}],[row,{...row,ref:' A '}],Array(17).fill(row)])
    await assert.rejects(consult({...photoSpec,workInput:{observations}}));
  await assert.rejects(consult({...photoSpec,workInput:{observations:[row],privateText:'unrelated'}}));
  await assert.rejects(consult({...photoSpec,question:'정리\nJH_PHOTO_OBSERVATIONS_V1=[]',workInput:undefined}),/RESERVED_PEER_QUESTION_LINE/);
  await assert.rejects(consult({...photoSpec,question:'나'.repeat(2200)}),/PEER_QUESTION_TOO_LONG/);
  assert.equal(calls.length,0);
  const plain=await consult({...photoSpec,workInput:undefined});
  assert.equal(plain.question,photoSpec.question);
  const valid=await consult(photoSpec);
  assert.ok(!valid.question.includes('회신번호'));
  assert.equal(calls.length,2);
});

test('notice and period reads preserve their original input when ordinary chats keep an older catalog',async()=>{
  const docs={noticeId:'N',documents:[{noticeId:'N',ref:'N1',text:'제출기한: 11월 30일'}]};
  const periods=[{label:'가',start:111,end:null},{label:'나',start:120,end:122}];
  for(const [actor,input,marker,payload] of [
    ['history',{periods},'JH_HISTORY_PERIODS_V1=',periods],
    ['official_document',docs,'JH_NOTICE_V1=',docs]
  ]){
    for(const keys of [oldPhotoBranches,[...oldPhotoBranches,'observations'],[...oldPhotoBranches,'observations','periods','documents']]){
      const tool=peerTool(keys);tool.inputSchema.properties.actor.enum.push(actor);
      const consult=openPeerTurn({threadId:'abc',turnId:'def',activePeerTool:tool,askPeer:args=>args});
      const args=await consult({actor,requester:'preparation',question:'조건을 확인해 줘.',purpose:'대조',workInput:input,receiptRequested:true});
      if(keys.includes('periods')){assert.deepEqual(args.workInput,input);continue;}
      const [q,line]=args.question.split('\n');assert.ok(q.endsWith('회신번호도 알려 주세요.'));
      assert.ok(line.startsWith(marker));assert.deepEqual(JSON.parse(line.slice(marker.length)),payload);
      assert.ok(!Object.hasOwn(args,'workInput'));
    }
  }
});
test('a source-dependent unavailable result cannot become an available return or a displayed receipt',()=>{
  for(const [actor,operation] of [['history','compare_supplied_year_ranges'],['official_document','notice_current_terms']]){
    const packet=returned(actor,{origin:'native',basis:'server_calculation',operation,availability:'unavailable'});
    const checked=consume(actor,packet,{receiptRequested:true});
    assert.equal(checked.availability,'unavailable');assert.equal(checked.receiptLine,null);
    assert.throws(()=>consume(actor,returned(actor,{basis:'server_source',origin:'native',operation})),/UNVERIFIED/);
  }
});

test('explicit receipt request reads the confirmed final packet for the same composed reply',()=>{
  const id='e4aaa170-85db-4791-8ad7-987bbc4d237e';
  const packet=returned('art',{origin:'host_composed',availability:'available',requestRef:'pending',replyRef:id,
    basis:'conversation_material',peerWorkVerifiedExternally:false});
  const args={receiptRequested:true,expectedRequestRef:'pending'};
  assert.equal(consume('art',packet,args).receiptLine,'회신번호: '+id);
  assert.ok(!consume('art',packet,{expectedRequestRef:'pending'}).receiptLine);
  assert.throws(()=>consume('art',packet,{...args,expectedRequestRef:'another'}),/UNVERIFIED/);
  packet.content[0].text='다른 결과';assert.throws(()=>consume('art',packet,args),/UNVERIFIED/);
});

test('document lists and memory ages use the correct carrier before and after catalog updates',async()=>{
  for(const [actor,marker,input] of [
    ['government_services','JH_DOCUMENT_LIST_V1=',{requirements:[],documents:[]}],
    ['nostalgia','JH_NOSTALGIA_AGES_V1=',{birthYear:1980,records:[{label:'첫 행사',year:2001}]}]
  ]){
    const base=[...oldPhotoBranches,'observations','periods','noticeId'];
    for(const fields of [oldPhotoBranches,base,[...base,'requirements','records']]){
      const tool=peerTool(fields);tool.inputSchema.properties.actor.enum.push(actor);
      const ask=openPeerTurn({threadId:'방',turnId:'질문',activePeerTool:tool,askPeer:x=>x});
      const args=await ask({actor,requester:'history',question:'이 자료로 확인 부탁해요.',purpose:'검산',workInput:input});
      if(fields.includes('records')) assert.deepEqual(args.workInput,input);
      else {
        assert.equal(args.workInput,undefined);
        const last=args.question.split('\n').at(-1);
        assert.ok(last.startsWith(marker));
        assert.deepEqual(JSON.parse(last.slice(marker.length)),input);
      }
    }
  }
});

test('repair quotes and review records preserve data in both advertised catalog generations',async()=>{
  const base=[...oldPhotoBranches,'observations','periods','noticeId','requirements','records'];
  for(const [actor,marker,input] of [
    ['repair','JH_REPAIR_QUOTES_V1=',{scopeItems:['설치'],quotes:[{ref:'가',entries:[]},{ref:'나',entries:[]}]}],
    ['suggestion','JH_COOPERATION_REVIEW_V1=',{route:{from:'repair',to:'idea',context:'견적'},workRecords:[]}]
  ]){
    for(const fields of [base,[...base,'scopeItems','workRecords']]){
      const tool=peerTool(fields);tool.inputSchema.properties.actor.enum.push(actor);
      const consult=openPeerTurn({threadId:'수리 대화',turnId:'새 자료',activePeerTool:tool,askPeer:args=>args});
      const sent=await consult({actor,requester:'preparation',question:'두 원문을 비교해 줘.',purpose:'검산',workInput:input,receiptRequested:true});
      if(fields.includes('scopeItems'))assert.deepEqual(sent.workInput,input);
      else{
        assert.equal(sent.workInput,undefined);
        const [question,line]=sent.question.split('\n');assert.ok(question.endsWith('회신번호도 알려 주세요.'));
        assert.ok(line.startsWith(marker));assert.deepEqual(JSON.parse(line.slice(marker.length)),input);
      }
    }
  }
});

test('menu and reservation comparisons use the schema available in the current room',async()=>{
  const prior=[...oldPhotoBranches,'observations','periods','noticeId','requirements','records','scopeItems','workRecords'];
  for(const [actor,marker,input] of [
    ['food','JH_MENU_TERMS_V1=',{menuItems:['곁들임'],menus:[{ref:'가',entries:[]},{ref:'나',entries:[]}]}],
    ['reservation','JH_RESERVATION_TIMES_V1=',{window:{day:'same_day',earliestStart:null,latestEnd:null},slots:[]}]
  ]){
    for(const fields of [prior,[...prior,'menuItems','slots']]){
      const tool=peerTool(fields);tool.inputSchema.properties.actor.enum.push(actor);
      const consult=openPeerTurn({threadId:'원문 대조',turnId:'조건 변경',activePeerTool:tool,askPeer:args=>args});
      const sent=await consult({actor,requester:'preparation',question:'원문으로 대조해 줘.',purpose:'검산',workInput:input,receiptRequested:true});
      if(fields.includes('slots'))assert.deepEqual(sent.workInput,input);
      else{
        assert.equal(sent.workInput,undefined);
        const [question,line]=sent.question.split('\n');assert.ok(question.endsWith('회신번호도 알려 주세요.'));
        assert.ok(line.startsWith(marker));assert.deepEqual(JSON.parse(line.slice(marker.length)),input);
      }
    }
  }
});

test('source camera plans and audio presets use the schema available in the current room',async()=>{
  const prior=[...oldPhotoBranches,'observations','periods','noticeId','requirements','records','scopeItems','workRecords','menuItems','slots'];
  for(const [actor,marker,input] of [
    ['camera','JH_CAMERA_PLANS_V1=',{cameraCriteria:[{field:'orientation',value:'portrait'}],plans:[{ref:'가',settings:[]},{ref:'나',settings:[]}]}],
    ['audio','JH_AUDIO_PRESETS_V1=',{audioItems:['1 kHz'],presets:[{ref:'가',entries:[]},{ref:'나',entries:[]}]}]
  ]){
    for(const fields of [prior,[...prior,'cameraCriteria','audioItems']]){
      const tool=peerTool(fields);tool.inputSchema.properties.actor.enum.push(actor);
      const consult=openPeerTurn({threadId:'원문 대조',turnId:'조건 변경',activePeerTool:tool,askPeer:args=>args});
      const sent=await consult({actor,requester:'preparation',question:'원문으로 대조해 줘.',purpose:'검산',workInput:input,receiptRequested:true});
      if(fields.includes('cameraCriteria'))assert.deepEqual(sent.workInput,input);
      else{
        assert.equal(sent.workInput,undefined);
        const [question,line]=sent.question.split('\n');assert.ok(question.endsWith('회신번호도 알려 주세요.'));
        assert.ok(line.startsWith(marker));assert.deepEqual(JSON.parse(line.slice(marker.length)),input);
      }
    }
  }
});

test('policy and preference records traverse the advertised current or legacy schema without reclassifying sources',async()=>{
  const previous=[...oldPhotoBranches,'observations','periods','noticeId','requirements','records','scopeItems','workRecords','menuItems','slots','cameraCriteria','audioItems'];
  const current=[...previous,'policyItems','preferenceQuery'];
  const query={context:'전시',item:'낭독'};
  const cases=[
    ['insurance','JH_INSURANCE_EXCERPTS_V1=',{policyItems:['접수'],excerpts:[{ref:'가',entries:[]},{ref:'나',entries:[]}]}],
    ['personal','JH_PREFERENCE_REVISIONS_V1=',{preferenceQuery:query,preferenceRecords:[{...query,ref:'가',order:null,scope:'standing',action:'withdraw'}]}]
  ];
  for(const [actor,marker,input] of cases) {
    for(const fields of [oldPhotoBranches,previous,current]) {
      const tool=peerTool(fields);
      tool.inputSchema.properties.actor.enum.push(actor);
      const consult=openPeerTurn({threadId:'이 방',turnId:'정정',activePeerTool:tool,askPeer:args=>args});
      const sent=await consult({actor,requester:'preparation',question:'기록 기준으로 확인해 줘.',purpose:'원문 확인',workInput:input,receiptRequested:true});
      if(fields===current) {
        assert.deepEqual(sent.workInput,input);
        assert.doesNotMatch(sent.question,/JH_/);
      } else {
        const [question,line]=sent.question.split('\n');
        assert.equal(sent.workInput,undefined);
        assert.ok(question.endsWith('회신번호도 알려 주세요.'));
        assert.ok(line.startsWith(marker));
        assert.deepEqual(JSON.parse(line.slice(marker.length)),input);
      }
    }
  }
});

test('policy and preference receipts enforce their own operation and keep unresolved replies unconfirmed',()=>{
  for(const [actor,operation] of [['insurance','compare_supplied_insurance_excerpts'],['personal','resolve_supplied_preference_revisions']]) {
    const result=returned(actor,{origin:'native',operation,basis:'server_calculation',availability:'available'});
    assert.equal(consume(actor,result).basis,'server_calculation');
    result.structuredContent.availability='unavailable';
    assert.equal(consume(actor,result,{receiptRequested:true}).receiptLine,null);
    result.structuredContent.operation='other_calculation';
    assert.throws(()=>consume(actor,result),/PEER_RETURN_UNVERIFIED/);
  }
});

test('medication and trading document comparisons keep the original source and enforce the receiver operation',async()=>{
  const prior=[...oldPhotoBranches,'observations','periods','noticeId','requirements','records','scopeItems','workRecords','menuItems','slots','cameraCriteria','audioItems','policyItems','preferenceQuery'];
  const current=[...prior,'leafletItems','ruleName'];
  const samples=[
    ['medication','JH_MEDICATION_LEAFLETS_V1=','compare_supplied_medication_leaflets',{leafletItems:['창구'],leaflets:[{ref:'가',entries:[]},{ref:'나',entries:[]}]}],
    ['tropical_trading','JH_TRADING_RULE_V1=','resolve_supplied_trading_rule',{ruleName:'검토 표식',ruleRecords:[]}]
  ];
  for(const [actor,marker,operation,input] of samples) {
    for(const fields of [oldPhotoBranches,prior,current]) {
      const tool=peerTool(fields);
      tool.inputSchema.properties.actor.enum.push(actor);
      const consult=openPeerTurn({threadId:'자료 대조',turnId:'원문',activePeerTool:tool,askPeer:args=>args});
      const sent=await consult({actor,requester:'preparation',question:'자료를 확인해 줘.',purpose:'표기 점검',workInput:input,receiptRequested:true});
      if(fields===current) assert.deepEqual(sent.workInput,input);
      else {
        const [question,line]=sent.question.split('\n');
        assert.equal(sent.workInput,undefined);
        assert.ok(question.endsWith('회신번호도 알려 주세요.'));
        assert.ok(line.startsWith(marker));
        assert.deepEqual(JSON.parse(line.slice(marker.length)),input);
      }
    }
    const result=returned(actor,{origin:'native',operation,basis:'server_calculation',availability:'available'});
    assert.equal(consume(actor,result).basis,'server_calculation');
    result.structuredContent.availability='unavailable';
    assert.equal(consume(actor,result,{receiptRequested:true}).receiptLine,null);
    result.structuredContent.operation='different_operation';
    assert.throws(()=>consume(actor,result),/PEER_RETURN_UNVERIFIED/);
  }
});
