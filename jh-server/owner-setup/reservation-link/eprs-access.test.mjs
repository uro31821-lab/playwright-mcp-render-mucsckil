import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerReservationLinkTools,reviewDiscoveryLinks} from './host-tools.mjs';
import {createBookingDemandMcpSupplier,createSkyscannerLiveSupplier,
  officialLiveSupplierStatus} from './providers/official-live.mjs';

const flight={origin:'CJU',destination:'KIX',departure_date:'2026-12-05',passengers:1};
const hotel={location:'Osaka',check_in:'2026-12-05',check_out:'2026-12-06',rooms:1,adults:1};
const env={SKYSCANNER_API_KEY:'test-only',BOOKING_AFFILIATE_ID:'1',BOOKING_DEMAND_API_KEY:'test-only'};
function register(suppliers=[],getHostContext=()=>({command_id:'test'})) {
  const chain={max(){return this},min(){return this},int(){return this},strict(){return this},optional(){return this}};
  const z=Object.fromEntries(['object','enum','string','number','array'].map(k=>[k,()=>chain]));
  const tools=new Map();
  registerReservationLinkTools({z,registerOAuthTool:(name,def,handler)=>tools.set(name,handler),
    getHostContext,readVerifiedRight:async()=>({verified:false}),textResult:x=>x,
    liveProviders:suppliers,liveProviderStatus:()=>officialLiveSupplierStatus(env)});
  return {
    status:()=>tools.get('life_reservation_provider_status')({}),
    search:(kind,requirements)=>tools.get('life_reservation_live_search')({kind,requirements})
  };
}
const sky=fetchImpl=>createSkyscannerLiveSupplier({env,fetchImpl});
const reply=body=>({ok:true,json:async()=>body});

test('server credential configuration has no observed account entitlement and makes no request',async()=>{
  const registry=register([sky(()=>assert.fail('unexpected fetch'))]);
  const status=await registry.status();
  for(const provider of status.providers) {
    assert.equal(provider.credentials_present,true);
    assert.equal(provider.search_access,'UNVERIFIED');
    assert.equal(provider.observed_at,null);
    assert.equal(provider.next_action,'VERIFY_VIA_REQUESTED_OFFICIAL_READ');
  }
  assert(!JSON.stringify(status).includes('test-only'));
});

for(const [status,level] of [[401,'RED'],[403,'RED'],[429,'YELLOW'],[503,'YELLOW']]) {
  test('supplier HTTP '+status+' preserves conditions and stops after one request',async()=>{
    let count=0;
    const result=await register([sky(async()=>{count++;return {ok:false,status}})]).search('flight',flight);
    assert.equal(count,1);
    assert.equal(result.provider_access[0].access_level,level);
    assert.equal(result.provider_errors[0].code,'SKYSCANNER_HTTP_ERROR_'+status);
    assert.equal(result.provider_access[0].next_action,'USER_MANUAL_HANDOFF');
    assert.deepEqual(result.checked_requirements,flight);
    assert.deepEqual(result.available,[]);
  });
}

test('a response with an empty inventory verifies the read only for that query',async()=>{
  const registry=register([sky(async()=>reply({status:'RESULT_STATUS_COMPLETE',content:{results:{itineraries:{}}}}))]);
  const result=await registry.search('flight',flight);
  assert.equal(result.provider_access[0].search_access,'OBSERVED_FOR_THIS_QUERY');
  assert.deepEqual(result.available,[]);
  assert.equal(result.confirmed_booking,false);
  assert((await registry.status()).providers.every(row=>row.search_access==='UNVERIFIED'));
});

test('a malformed HTTP 200 cannot confirm inventory access',async()=>{
  const result=await register([sky(async()=>reply({}))]).search('flight',flight);
  assert.equal(result.provider_access[0].access_level,'GRAY');
  assert.equal(result.provider_connection,'QUERY_FAILED');
});

test('a session-only create can obtain inventory from a later poll',async()=>{
  const bodies=[{sessionToken:'example',status:'RESULT_STATUS_INCOMPLETE'},{action:'RESULT_ACTION_REPLACED',status:'RESULT_STATUS_COMPLETE',content:{results:{itineraries:{}}}}];
  const result=await register([sky(async()=>reply(bodies.shift()))]).search('flight',flight);
  assert.equal(bodies.length,0);
  assert.equal(result.provider_access[0].access_level,'GREEN');
});

for(const [name,page,level] of [
  ['completed catalogue',{tools:[]},'RED'],
  ['unfinished catalogue',{tools:[],nextCursor:'more'},'GRAY'],
  ['malformed catalogue',{},'GRAY']
]) {
  test('Booking read capability from '+name,async()=>{
    let calls=0;
    const supplier=createBookingDemandMcpSupplier({env,openClient:async()=>({
      listTools:async()=>page,callTool:async()=>{calls++;},close:async()=>{}
    })});
    const result=await register([supplier]).search('hotel',hotel);
    assert.equal(calls,0);
    assert.equal(result.provider_access[0].access_level,level);
    assert.deepEqual(result.checked_requirements,hotel);
  });
}

test('no supplier keeps request conditions for manual handoff',async()=>{
  const result=await register().search('hotel',hotel);
  assert.equal(result.provider_connection,'NOT_CONNECTED');
  assert.deepEqual(result.provider_access,[]);
  assert.deepEqual(result.checked_requirements,hotel);
  assert.equal(result.priority_handoff.services[0].availability_verified,false);
});

test('do not return account evidence after a command changes',async()=>{
  let command_id='first';
  const supplier=sky(async()=>{command_id='second';return reply({status:'RESULT_STATUS_COMPLETE',content:{results:{itineraries:{}}}})});
  const result=await register([supplier],()=>({command_id})).search('flight',flight);
  assert.equal(result.code,'COMMAND_CHANGED');
  assert.equal(result.provider_access,undefined);
});

test('Naver Local results and map pages appear only in the place section',()=>{
  const result=reviewDiscoveryLinks({kind:'restaurant',requirements:{},links:[
    {title:'지도',booking_url:'https://map.naver.com/p/example'},
    {title:'식당',booking_url:'https://example.org/shop'},
    {title:'지역검색 업체',booking_url:'https://example.org/shop',source_kind:'NAVER_LOCAL_SEARCH'},
    {title:'API',booking_url:'https://openapi.naver.com/v1/search/local.json'},
    {title:'기존 후보',booking_url:'https://example.org/reserve'},
    {title:'승인되지 않은 사이트',booking_url:'https://elsewhere.org/',source_kind:'NAVER_LOCAL_SEARCH'}
  ]},['naver.com','example.org']);
  assert.equal(result.place_links.length,2);
  assert(result.place_links.every(place=>!place.booking_page_verified && place.availability==='UNKNOWN'));
  assert.deepEqual(result.check_on_site.map(link=>link.title),['기존 후보']);
  assert.equal(result.rejected.length,2);
  assert.equal(result.available.length,0);
  assert.match(result.markdown,/장소 정보 · 예약 가능 여부 미확인/);
});

test('an explicit provider failure inside HTTP 200 takes priority over apparent inventory',async()=>{
  const supplier=sky(async()=>reply({status:'RESULT_STATUS_FAILED',content:{results:{itineraries:{}}}}));
  const result=await register([supplier]).search('flight',flight);
  assert.equal(result.provider_access[0].access_level,'YELLOW');
  assert.equal(result.provider_errors[0].code,'SKYSCANNER_SEARCH_FAILED');
});

test('a successful offer remains scoped to this request and preserves its provider link',async()=>{
  const deepLink='https://www.skyscanner.net/transport/example';
  const item={deepLink,price:{amount:'340900',unit:'PRICE_UNIT_WHOLE'}};
  const content={results:{itineraries:{abc:{pricingOptions:[{items:[item]}]}}}};
  const supplier=sky(async()=>reply({status:'RESULT_STATUS_COMPLETE',content}));
  const result=await register([supplier]).search('flight',flight);
  assert.equal(result.available[0].booking_url,deepLink);
  assert.equal(result.available[0].quote.amount,'340900');
  assert.equal(result.available[0].confirmed_booking,false);
  assert.deepEqual(result.available[0].checked_requirements,flight);
});

test('a denied supplier does not erase another supplier’s successful empty result',async()=>{
  const denied=sky(async()=>({ok:false,status:403}));
  const other={id:'separate-account',kinds:['flight'],allowed_booking_hosts:[],search:async()=>[]};
  const result=await register([denied,other]).search('flight',flight);
  assert.equal(result.provider_connection,'SOURCE_RESPONSE_RECEIVED');
  assert.deepEqual(result.provider_access.map(evidence=>evidence.access_level),['RED','GREEN']);
});
