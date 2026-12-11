import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {auditDraftProfiles} from './draft-profile-audit.mjs';
import {validateCheckoutProfile} from '../station-web-worker/checkout-browser.mjs';

// No merchant navigation. All pages beyond the catalog entry are fictional.
const model='SM-R640NZKAKOO', origin='https://www.samsung.com', path='/sec/buds/galaxy-buds4/buy/';
const url=origin+path+'?modelCode='+model, shop='https://synthetic.invalid';
const node=selector=>({selector});
const read=(id,route,extra={})=>({id,origin:shop,path:route,method:'GET',mode:'read',query:{},resourceTypes:['document'],...extra});
const write=(id,mode)=>read(id,'/'+id,{mode,method:'POST',body:{encoding:'form',fields:{purpose:{literal:'synthetic'}}}});
const identity={target:node('h1'),text:'Offline fixture'};
function fixture() {
  const query={modelCode:{literal:model,required:true}};
  return {id:'samsung-kr',version:1,reviewed:true,reviewRevision:'DO_NOT_ECHO_REVISION',startUrl:url,
    pages:[
      {id:'item',origin,path,query,identity,phase:'prepare',controls:[
        {id:'color',target:node('#color'),action:'select',field:'option',label:'색상',requestRules:[],values:['SM-R640NZWAKOO',model]},
        {id:'show',target:node('#show'),action:'navigate',label:'주문서 확인',requestRules:[],destination:shop+'/review'}]},
      {id:'review',origin:shop,path:'/review',query:{},identity,phase:'review',controls:[],
        summary:{merchant:node('#merchant'),purpose:node('#purpose'),amount:node('#amount'),currency:node('#currency'),
          selectedOptions:Array.from({length:12},(_,i)=>node('#line'+i))},
        finalControl:{target:node('#final'),label:'결제하기',requestRules:['final']}}],
    network:[read('entry',path,{origin,query}),read('review','/review'),write('final','final')]};
}
const outcome = (reason=null) => ({version:1,mode:'offline',status:reason?'blocked':'static_checks_passed',
  reason,liveVerified:false,executionAuthorized:false});
function check(reason,change,legacy=false) {
  const p=fixture();
  change(p);
  if (legacy) assert.ok(validateCheckoutProfile(p),'must demonstrate a gap beyond existing validation');
  assert.deepEqual(auditDraftProfiles([p],url),outcome(reason));
}

test('synthetic static pass grants no permission, discloses no profile and leaves the source intact',()=>{
  const p=fixture(), before=structuredClone(p);
  assert.deepEqual(auditDraftProfiles([p],url),outcome());
  assert.deepEqual(p,before);
  check(null,p=>{
    p.entryUrls=[p.startUrl]; p.startUrl=shop+'/aux';
    p.pages.push({id:'aux',origin:shop,path:'/aux',identity,query:{},phase:'prepare',controls:[]});
    p.network.push(read('aux','/aux'));
  });
});

test('missing, duplicate, unreviewed, malformed and unsupported catalogs remain blocked',()=>{
  assert.deepEqual(auditDraftProfiles([],url),outcome('merchant_profile_missing'));
  for (const x of [null,{},[null],[fixture(),fixture()],Array(51).fill(fixture()),[{...fixture(),reviewed:false}]])
    assert.deepEqual(auditDraftProfiles(x,url),outcome('invalid_catalog'));
  for (const x of [url+'#',url+'&token=SENSITIVE',url.replace('www.',''),url.replace(model,'other')])
    assert.deepEqual(auditDraftProfiles([fixture()],x),outcome('unsupported_exact_selection'));
  assert.deepEqual(auditDraftProfiles([fixture()],url.replace(model,'SM-R640NZWAKOO')),outcome('exact_entry_missing'));
});

test('a start URL must have one product page and a single unambiguous read document',()=>{
  const reason='entry_not_unique_readonly_prepare';
  check(reason,p=>p.pages.push({...p.pages[0],id:'ambiguous'}),true);
  for (const mode of ['read','final','authentication','prepare'])
    check(reason,p=>p.network.push({...p.network[0],id:'extra',mode}),true);
  check(reason,p=>{p.pages[0].phase='authentication';p.pages[0].controls=[];},true);
});

test('review requires twelve item and delivery lines, four distinct headers and a separate final target',()=>{
  check('review_page_missing_or_ambiguous',p=>p.pages.pop(),true);
  check('review_page_missing_or_ambiguous',p=>p.pages.push({...p.pages[1],id:'another'}),true);
  check('review_targets_incomplete_or_repeated',p=>p.pages[1].summary.selectedOptions.pop(),true);
  check('review_targets_incomplete_or_repeated',p=>p.pages[1].summary.selectedOptions.length=6,true);
  check('review_targets_incomplete_or_repeated',p=>p.pages[1].summary.selectedOptions[11]=node('#line6'),true);
  check('review_targets_incomplete_or_repeated',p=>p.pages[1].summary.selectedOptions.push(node('#extra')),true);
  check('review_targets_incomplete_or_repeated',p=>p.pages[1].summary.amount=node('#line1'),true);
  check('review_targets_incomplete_or_repeated',p=>p.pages[1].summary.currency=node('#final'),true);
  check('review_targets_incomplete_or_repeated',p=>{
    p.pages[1].summary.amount={role:'generic',name:'amount'};
    p.pages[1].summary.currency={name:'amount',role:'generic'};
  },true);
});

test('final endpoint or target may not be reused or be a GET',()=>{
  check('final_rule_not_isolated',p=>p.network.push({...write('another','prepare'),path:'/final'}),true);
  check('final_rule_not_isolated',p=>p.network[2]=read('final','/submit',{mode:'final'}),true);
  check('final_target_reused',p=>{
    p.pages[0].controls[1].target={role:'button',name:'same'};
    p.pages[1].finalControl.target={name:'same',role:'button'};
  },true);
});

test('only the real runtime contract and planner can propose an order-review step',()=>{
  for (const label of ['구매하기','결제하기','Buy now'])
    check('control_rejected_by_contract',p=>p.pages[0].controls[1].label=label,true);
  check('duplicate_control_target',p=>p.pages[0].controls[1].target=node('#color'),true);
  check('select_values_unverified',p=>delete p.pages[0].controls[0].values,true);
  check('order_review_step_missing_or_ambiguous',p=>p.pages[0].controls[0].values.pop(),true);
  check('order_review_step_missing_or_ambiguous',p=>p.pages[0].controls.pop(),true);
  check('order_review_step_missing_or_ambiguous',p=>p.pages[0].controls.push(
    {...p.pages[0].controls[1],id:'two',target:node('#two')}),true);
  check('order_review_destination_unproven',p=>{
    const c=p.pages[0].controls[1]; c.action='click';delete c.destination;
  },true);
});

test('the same review page must have a verifiable non-final document route',()=>{
  check('order_review_route_unverified',p=>p.pages[0].controls[1].destination=shop+'/unlisted',true);
  check('order_review_route_unverified',p=>p.network.splice(1,1),true);
  check('order_review_route_unverified',p=>p.network.push(read('extra','/review',{mode:'final'})),true);
});

test('authentication is private and must have a read route back to review',()=>{
  const auth=p=>{
    p.pages[0].controls[1].destination=shop+'/login';
    p.pages.push({id:'login',origin:shop,path:'/login',phase:'authentication',identity,query:{},controls:[]});
    p.network.push(read('login','/login'));
  };
  check('authentication_route_missing',auth,true);
  check('return_review_route_unverified',p=>{auth(p);p.network.push(write('auth','authentication'));p.network.splice(1,1);},true);
  check(null,p=>{auth(p);p.network.push(write('auth','authentication'));},true);
  // Previous audit accepted any POST anywhere, even an unrelated host.
  check('authentication_route_missing',p=>{
    auth(p);
    p.network.push({...write('outside','authentication'),origin:'https://unrelated.invalid'});
  },true);
  check('authentication_origin_unreviewed',p=>{
    auth(p);
    p.network.push(write('auth','authentication'));
    p.network.push({...write('unreviewed','authentication'),origin:'https://unrelated.invalid'});
  },true);
  check('authentication_endpoint_conflict',p=>{
    auth(p);
    p.network.push(write('auth','authentication'));
    p.network.push({...write('overlap','prepare'),path:'/auth'});
  },true);
  check('authentication_route_missing',p=>{
    auth(p);
    p.network.push({...write('auth','authentication'),resourceTypes:['fetch']});
  },true);
});

test('CLI accepts just one explicit catalog and exact URL and returns only safe status data', t=>{
  const dir=mkdtempSync(join(tmpdir(),'audit-secret-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const cli=fileURLToPath(new URL('./draft-profile-audit.mjs',import.meta.url));
  const file=join(dir,'checkout-profiles.json'), args=['--profiles',file,'--url',url];
  const verify=(status,reason,argv=args)=>{
    const r=spawnSync(process.execPath,[cli,...argv],{encoding:'utf8',timeout:5000});
    assert.equal(r.status,status);assert.equal(r.stderr,'');
    assert.deepEqual(JSON.parse(r.stdout),outcome(reason));
  };
  for (const bad of [[],[...args,...args],['--profiles',file+'.bak','--url',url],['--profiles',file,'--profiles',file]])
    verify(2,'invalid_arguments',bad);
  verify(1,'catalog_unreadable_or_invalid');
  writeFileSync(file,'{ "secret": "SENSITIVE" ');
  verify(1,'catalog_unreadable_or_invalid');
  writeFileSync(file,'[]');
  verify(1,'merchant_profile_missing');
  writeFileSync(file,JSON.stringify([fixture()]));
  verify(1,'unsupported_exact_selection',[...args.slice(0,3),url+'&token=SENSITIVE']);
  verify(0,null);
});

test('the two identical opt-outs require individual owner choices and are never assumed by a static audit',()=>{
  const decline=(id,selector)=>({id,action:'click',label:'신청 안 함',target:node(selector),requestRules:[]});
  const care=decline('care','#option-mx-careplus-no'), split=decline('split','#option-divide-payment-no');
  check('owner_option_choices_required',p=>p.pages[0].controls.push(care,split),true);
  check('optional_controls_unverified',p=>p.pages[0].controls.push(care),true);
  check('optional_controls_unverified',p=>p.pages[0].controls.push(care,decline('other','#other')),true);
  // Public product layouts can add separate buyback or subscription choices.
  // Three identically labelled opt-outs are not the previously reviewed pair.
  check('optional_controls_unverified',p=>p.pages[0].controls.push(care,split,
    decline('tradein','#option-tradein-no')),true);
  check('optional_controls_unverified',p=>p.pages[0].controls.push(care,split,
    decline('subscription','#option-subscription-no')),true);
});
