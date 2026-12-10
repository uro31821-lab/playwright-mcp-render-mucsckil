import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {ADAPTER, taskDigest, normalizeReceipt} from '../station-checkout/contract.mjs';
import {checkoutCapabilitiesFromProfiles, checkoutProfileBinding, normalizeCheckoutCapabilities} from '../station-checkout/capabilities.mjs';
import {taskDigest as publicDigest} from '../station-web/contract.mjs';
import {openOutbox, privateDirectory, reserve, localSettings, credential, openSetupJournal} from './local.mjs';
import {runCheckoutOne, recoverCheckoutOutbox, validatedCheckoutClaim, validateCheckoutHeartbeat,
  createCheckoutClient, fairStationPoll} from './checkout-client.mjs';
import {main, loadPlaywright, transport} from './worker.mjs';
import {INSTALLATION_TASK} from './setup-client.mjs';
import {validateBundledRuntime} from './managed-runtime.mjs';
import {REQUIRED_PAYLOAD} from './install.mjs';
import {UPGRADE_REQUIRED_FILES} from './upgrade-station.mjs';


function mainFixture(t) {
  const state = mkdtempSync(join(tmpdir(), 'jh-dual-main-')), file = join(state, 'settings.json');
  const bundleRoot = process.env.JH_STATION_BUNDLED_TEST_ROOT;
  const playwrightRoot = bundleRoot ? validateBundledRuntime(bundleRoot).runtimeRoot :
    fileURLToPath(new URL('../../../', import.meta.url));
  writeFileSync(file, JSON.stringify({stateDirectory: state, stationOrigin: 'https://station.example.test',
    playwrightRoot, browserChannel: process.platform === 'win32' ? 'msedge' : 'chrome'}));
  const settings = localSettings(file), token = credential(settings, true);
  t.after(() => rmSync(state, {recursive: true, force: true}));
  t.mock.method(console, 'log', () => {});
  return {state, file, settings, token};
}
const jsonResponse = body => new Response(JSON.stringify(body), {headers: {'content-type': 'application/json'}});

test('merged public worker returns an unchallenged approved Google query without focusing the PC or creating a phone channel', {timeout:5000},async t=>{
  const f=mainFixture(t);
  let claimed=false, receipt, visits=0, front=false, activeUrl, contextClosed=false, browserClosed=false;
  const task={kind:'search',provider:'google',query:'제주 날씨',limit:2};
  const page={on(){},isClosed:()=>false,bringToFront:async()=>{front=true;},goto:async url=>{activeUrl=url;},
    url:()=>activeUrl,mainFrame:()=>page,
    evaluate:async()=>{visits++;return {title:'Sample Search',text:'Offline fixture',
      links:[{title:'Filtered',url:'https://example.com/result'},{title:'Example',url:'https://www.naver.com/result'}],challenge:false};}};
  const context={on(){},routeWebSocket:async()=>{},route:async()=>{},addInitScript:async()=>{},newPage:async()=>page,close:async()=>{contextClosed=true;}};
  t.mock.method(loadPlaywright(f.settings),'launch',async options=>{
    assert.equal(options.channel,f.settings.browserChannel);assert.equal(options.headless,false);assert.match(options.proxy.server,/^http:\/\/127\.0\.0\.1:\d+$/);
    return {newContext:async()=>context,close:async()=>{browserClosed=true;}};
  });
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const body=JSON.parse(options.body),path=new URL(url).pathname;
    if(path==='/station/web/phone/worker'){assert.equal(body.operation,'poll');return jsonResponse({status:'idle'});}
    if(body.operation==='heartbeat')return jsonResponse({status:'ready',worker:body.worker,lastSeenAt:Date.now()});
    if(path==='/station/checkout/worker')return jsonResponse({status:'idle'});
    assert.equal(path,'/station/web/worker');
    if(body.operation==='claim'){assert.equal(claimed,false);claimed=true;const now=Date.now();
      return jsonResponse({status:'claimed',worker:body.worker,jobId:randomUUID(),lease:'b'.repeat(64),claimedAt:now,expiresAt:now+60000,task,taskDigest:publicDigest(task)});}
    assert.equal(body.operation,'complete');receipt=body;return jsonResponse({status:body.outcome,jobId:body.jobId,taskDigest:body.taskDigest});
  });
  const value=await main('--once',f.file);
  assert.deepEqual([value.status,receipt?.outcome,visits,front,contextClosed,browserClosed],['completed','completed',1,false,true,true]);
  assert.deepEqual(receipt.result.pages[0].links,[{title:'Example',url:'https://www.naver.com/result'}]);
});
