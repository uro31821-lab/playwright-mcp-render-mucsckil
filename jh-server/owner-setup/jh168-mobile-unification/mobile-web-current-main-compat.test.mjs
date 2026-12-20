/** JH168 current mobile/source review (NO RELEASE).
 * Preserve historical ORIGINAL/PR72 and the reviewed PR119 snapshot 8596f5ef.
 * Branch movement is permitted only with unchanged protected Git objects and
 * working files. Published host federation is pinned separately to its source.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {reverseJH168Mobile13ActionPolicyHost56} from './mobile13-action-policy-patch.mjs';
import {assertReviewedSource} from './reviewed-source-audit.mjs';

const ORIGINAL='2c310f8b4a76d40604416e7dd4cb4976fdd1fc85';
const PRE_HOST_MEMORY='bd81675725609e67ca7bb2f8dc45f101f0820d8b';
const REVIEWED_MAIN='8596f5ef299d27fa7064ee40a64a99030196774a';
const REVIEWED_FEDERATION='c0190f6e9649bd5c5d13b9911c4933328808bbb2';
const CAPACITY_BASE='5e10a78ab82e8f68f15b94dabdf0531442de31c5';
const REVIEWED_CAPACITY='ee21f54cda54ceb431df9b3964bba6afefaa0ab8';
const MOBILE='c6142bd21ea299a4464124356e9da34b58001900';
const ROOT='jh-server/owner-setup/';
const REVIEWED_EVIDENCE_COMPOSITION_BLOB='b2e8c9ecc0673565744487fe0f6d4444bcb2a4b0';
const PRE_EVIDENCE_COMPOSITION_BLOB='a5fea54d6281c89f212e5f4ec22071d8c24bf7af';
const show=(sha,path)=>execFileSync('git',['show',sha+':'+path],{
 encoding:'utf8',maxBuffer:16*1024*1024,timeout:15000});
const cmd=args=>execFileSync('git',args,{encoding:'utf8'}).trim();
const current=path=>readFileSync(path,'utf8');
const FEDERATION=ROOT+'operational-learning/';
const capacityObjects=Object.freeze({
 'README.ko.md':'6d1d7562b1806f05554bde6a1538971885d416cd',
 'capacity-runtime.test.mjs':'c9922a3bb2cb2db97b8c0da2da0662ab45632884',
 'curation.mjs':'b76b3cb71a54360695ee21c7f0593d378a95bc6d',
 'decisions.mjs':'cb3f283d859085818deb7313c06850f98e1cb52b',
 'engine.mjs':'5a904296cd5fa80624e1ead53dfa7ddde5e14508',
 'host-observations.mjs':'0cb79c15e9053f2a873c480f8a223e565b566ea1',
 'lesson-view.mjs':'aafa3652f021c848b3705cd547b080c13b73a522',
 'mcp-tools.mjs':'9440a427ca0c24c9de1ce026d6113696cdfc7154',
 'proposal-context.mjs':'84643113bdb699a73ae211c30050383289a6bc8c',
 'rule-use-review.mjs':'5b1a1ee41d4bc2811ba755083f5c5085005b17e3',
 'server-runtime.mjs':'896274d28ac9b7a57646614dd5295c5d4ab6b218',
 'state-capacity.mjs':'b05da900ca074fa4c839b518cfefbc983972f8f4',
 'store.mjs':'87ba37f3fd95ccd1af33a99191e5b34cc14e615e',
 'verify.mjs':'40ca4a493addcda48c1841c5d43355d886a91d30'
});
const HISTORY_BASE='fc8fc085309d38f008e7e21902d4ddd2116e4609';
const REVIEWED_HISTORY='c694dffd2dacbf56beec84fda03d3a1cc10da7b9';
// Immutable old and new blobs for the entire one-parent learning change.
const historyObjects=Object.freeze({
 'README.ko.md':Object.freeze(['6d1d7562b1806f05554bde6a1538971885d416cd','42629b14be8a7861c63994b1bbdc326de2f27171']),
 'capacity-runtime.test.mjs':Object.freeze(['c9922a3bb2cb2db97b8c0da2da0662ab45632884','ff5edb51ac138871422a730b4c7f9f8154d17ce9']),
 'host-memory-federation.js':Object.freeze(['37ee773de6005c4e262108df3d0e6f48db9432fd','def0200b843a8923cd2a74bc0ae4ec606fd711d3']),
 'host-memory-federation.test.mjs':Object.freeze(['55e5046e4382f101271ab240e09211543576fc95','117d1f898905bcc44e6fdc271aac26117bcf934a']),
 'host-observations.mjs':Object.freeze(['0cb79c15e9053f2a873c480f8a223e565b566ea1','429538266b6424688fba83a7beb2fe8a068b3a19']),
 'proposal-context.mjs':Object.freeze(['84643113bdb699a73ae211c30050383289a6bc8c','a1068758a5f1d677a273fa70b188aaabf1aac827']),
 'rule-use-review.mjs':Object.freeze(['5b1a1ee41d4bc2811ba755083f5c5085005b17e3','a4cb7448da7a178fd61df27f322952bfae4b0329']),
 'server-runtime.mjs':Object.freeze(['896274d28ac9b7a57646614dd5295c5d4ab6b218','2ffd2af93c513d4838433ce527dab09cb942893e']),
 'server-runtime.test.mjs':Object.freeze(['bd6ea824ceb8102bedea4efe475f5c16633682bc','f5d871e5313bc1f18fcca0f4c7b21dd76243e623']),
 'state-capacity.mjs':Object.freeze(['b05da900ca074fa4c839b518cfefbc983972f8f4','d9d28cb77c3758991e9a615a98c63161f8f91f3d']),
 'store.mjs':Object.freeze(['87ba37f3fd95ccd1af33a99191e5b34cc14e615e','06aea8984ca8d58587a782772311213e1c8bf581'])
});
const historyOrigin=base=>{
 if(base===HISTORY_BASE)return HISTORY_BASE;
 assert.equal(cmd(['merge-base',REVIEWED_HISTORY,base]),REVIEWED_HISTORY,
  'HISTORY_REVIEW_NOT_ANCESTOR_OF_BASE');
 return REVIEWED_HISTORY;
};
const publishedFiles=[
 FEDERATION+'host-memory-federation.js', FEDERATION+'host-memory-federation.test.mjs',
 FEDERATION+'host-memory-federation-sources.md', FEDERATION+'verify.mjs'
];
const protectedPaths=[
 'jh-server/server.mjs',ROOT+'deployment',ROOT+'payment',ROOT+'server-integration',
 ROOT+'android-direct',ROOT+'trusted-server',ROOT+'owner-enrollment',
 ROOT+'operational-learning',ROOT+'jh168-mobile-unification',
 'jh-dev-tools/windows-delivery/fixtures/fix16',
 'package.json','package-lock.json','jh-server/package.json',
 ROOT+'package.json',ROOT+'package-lock.json',ROOT+'published-baseline/package.json',
 ...publishedFiles.map(p=>':(exclude)'+p),
 ...['mobile-web-current-main-compat.test.mjs','reviewed-source-audit.mjs',
  'reviewed-source-audit.test.mjs','CURRENT-SOURCE-AUDIT.md'].map(p=>':(exclude)'+ROOT+'jh168-mobile-unification/'+p)
];
const deps=[
 'jh-server/server.mjs',
 ROOT+'deployment/durable-live-release.mjs',
 ROOT+'deployment/durable-clean-restart-news-review-entry.mjs',
 ROOT+'deployment/jh167-right-pane-orchestrator-repair.mjs',
 ROOT+'deployment/jh167-open-completion.mjs',
 ROOT+'deployment/jh167-connection-v2-runtime.mjs',
 ROOT+'deployment/durable-manual-circuit-fence.mjs',
 ROOT+'deployment/jh155-split-integration-patch.mjs',
 ROOT+'server-integration/pending-approval-operator-entry.mjs',
 ROOT+'deployment/durable-mcp-workflow-patch.mjs',
 ROOT+'deployment/durable-native-job-policy.mjs',
 ROOT+'deployment/jh155-all-modules-patch.mjs',
 ROOT+'payment/payment-runtime-patch.mjs'
];
test('reviewed provenance remains fixed while origin, candidate and worktree protected sources stay exact',()=>{
 for(const sha of [ORIGINAL,PRE_HOST_MEMORY,REVIEWED_MAIN,MOBILE,REVIEWED_FEDERATION])
  assert.equal(cmd(['cat-file','-t',sha]),'commit');
 assertReviewedSource({cwd:process.cwd(),baseline:REVIEWED_MAIN,paths:protectedPaths});
 assert.equal(cmd(['merge-base',ORIGINAL,REVIEWED_MAIN]),ORIGINAL);
 assert.equal(cmd(['merge-base',ORIGINAL,MOBILE]),ORIGINAL);
 assert.equal(cmd(['merge-base',REVIEWED_MAIN,'HEAD']),REVIEWED_MAIN);
});
test('PR119 exact sixteen-file historical delta remains pinned, not applied to unrelated later candidates',()=>{
 assert.equal(cmd(['rev-parse',REVIEWED_MAIN+'^']),PRE_HOST_MEMORY);
 const actual=cmd(['diff','--name-only',PRE_HOST_MEMORY,REVIEWED_MAIN]).split('\n').sort();
 const expected=[
  '.github/workflows/jh168-mobile13-command-diagnostics-review.yml',
  ...['host-memory-bridge.mjs','host-memory-bridge.test.mjs','host-memory-runtime.test.mjs',
   'mcp-tools.mjs','server-runtime.mjs','owner-host.mjs','runtime-patch.mjs','verify.mjs',
   'preflight.test.mjs','http-runtime.fixture.mjs','http-runtime.test.mjs','README.ko.md',
   'design-sources.md'].map(p=>FEDERATION+p),
  ROOT+'jh168-mobile-unification/mobile-web-current-main-compat.test.mjs',
  ROOT+'jh168-mobile-unification/stage42-protected-source-provenance.test.mjs'
 ].sort();
 assert.deepEqual(actual,expected,'PR119_HISTORICAL_EXACT_FILES_CHANGED');
});
test('reviewed history preservation is exactly eleven files with one predecessor and no mixed origin',()=>{
 const entry=(ref,path)=>cmd(['ls-tree',ref,'--',path]);
 const base=cmd(['rev-parse','refs/remotes/origin/jh-fix3-secure-server']);
 const origin=historyOrigin(base);
 assert.equal(cmd(['rev-list','--parents','-n','1',REVIEWED_HISTORY]),
  REVIEWED_HISTORY+' '+HISTORY_BASE,'HISTORY_REVIEW_PARENT_CHANGED');
 assert.equal(cmd(['merge-base',REVIEWED_HISTORY,'HEAD']),REVIEWED_HISTORY,
  'HISTORY_REVIEW_NOT_ANCESTOR_OF_HEAD');
 assert.equal(cmd(['merge-base',base,'HEAD']),base,'HISTORY_BASE_NOT_ANCESTOR_OF_HEAD');
 const files=Object.keys(historyObjects).map(name=>FEDERATION+name).sort();
 assert.equal(files.length,11);
 assert.deepEqual(cmd(['diff','--name-only','--no-renames',HISTORY_BASE,REVIEWED_HISTORY]).split('\n').sort(),
  files,'HISTORY_REVIEW_FILES_CHANGED');
 for(const [name,[prior,next]] of Object.entries(historyObjects)){
  const path=FEDERATION+name;
  const expected=blob=>'100644 blob '+blob+'\t'+path;
  assert.notEqual(prior,next,name);
  assert.equal(entry(HISTORY_BASE,path),expected(prior),'HISTORY_PRIOR_BLOB_CHANGED_'+name);
  assert.equal(entry(REVIEWED_HISTORY,path),expected(next),'HISTORY_REVIEW_BLOB_CHANGED_'+name);
  assert.equal(entry(base,path),expected(origin===HISTORY_BASE?prior:next),'HISTORY_BASE_BLOB_CHANGED_'+name);
  assert.equal(entry('HEAD',path),expected(next),'HISTORY_HEAD_BLOB_CHANGED_'+name);
  assert.equal(current(path),show(REVIEWED_HISTORY,path),'HISTORY_WORKTREE_BYTES_CHANGED_'+name);
 }
 assert.equal(cmd(['-c','core.fileMode=true','diff','--no-ext-diff','--no-textconv','--raw',
  '--no-abbrev','--no-renames','HEAD','--',...files]),'','HISTORY_WORKTREE_SHAPE_CHANGED');
 assert.equal(cmd(['ls-files','--others','--exclude-standard','--',...files]),'',
  'HISTORY_UNTRACKED_SOURCE');
});
test('reviewed capacity repair is exactly fourteen pinned files with unchanged historical inputs and exact base, HEAD and working bytes',()=>{
 assert.equal(cmd(['rev-list','--parents','-n','1',REVIEWED_CAPACITY]),
  REVIEWED_CAPACITY+' '+CAPACITY_BASE,'CAPACITY_REVIEW_PARENT_CHANGED');
 assert.equal(cmd(['merge-base',REVIEWED_CAPACITY,'HEAD']),REVIEWED_CAPACITY,
  'CAPACITY_REVIEW_NOT_ANCESTOR_OF_HEAD');
 const files=Object.keys(capacityObjects).map(name=>FEDERATION+name).sort();
 assert.deepEqual(cmd(['diff','--name-only','--no-renames',CAPACITY_BASE,REVIEWED_CAPACITY]).split('\n').sort(),
  files,'CAPACITY_REVIEW_EXACT_FOURTEEN_FILES_CHANGED');
 const entry=(ref,path)=>cmd(['ls-tree',ref,'--',path]);
 const base=cmd(['rev-parse','refs/remotes/origin/jh-fix3-secure-server']);
 // Before merge only the exact reviewed predecessor is accepted. After merge
 // every origin byte must be the reviewed successor; mixed/reverted versions
 // cannot pass by choosing old/new entries independently for each file.
 const beforeMerge=base===CAPACITY_BASE;
 const hasHistory=cmd(['merge-base',REVIEWED_HISTORY,base])===REVIEWED_HISTORY;
 if(!beforeMerge)assert.equal(cmd(['merge-base',REVIEWED_CAPACITY,base]),REVIEWED_CAPACITY,
  'CAPACITY_REVIEW_NOT_ANCESTOR_OF_BASE');
 for(const [name,blob] of Object.entries(capacityObjects)){
  const path=FEDERATION+name;
  const exact='100644 blob '+blob+'\t'+path;
  assert.equal(entry(REVIEWED_CAPACITY,path),exact,'CAPACITY_REVIEW_BLOB_CHANGED_'+name);
  const updated=Object.hasOwn(historyObjects,name);
  if(updated)assert.equal(historyObjects[name][0],blob,'CAPACITY_HISTORY_PREDECESSOR_CHANGED_'+name);
  const latest=updated?'100644 blob '+historyObjects[name][1]+'\t'+path:exact;
  assert.equal(entry('HEAD',path),latest,'CAPACITY_HEAD_BLOB_CHANGED_'+name);
  assert.equal(entry(base,path),beforeMerge?entry(CAPACITY_BASE,path):(hasHistory?latest:exact),
   'CAPACITY_BASE_BLOB_CHANGED_'+name);
  assert.equal(current(path),show(updated?REVIEWED_HISTORY:REVIEWED_CAPACITY,path),
   'CAPACITY_WORKTREE_BYTES_CHANGED_'+name);
 }
 assert.equal(cmd(['-c','core.fileMode=true','diff','--no-ext-diff','--no-textconv',
  '--raw','--no-abbrev','--no-renames','HEAD','--',...files]),'',
 'CAPACITY_WORKTREE_SHAPE_CHANGED');
 assert.equal(cmd(['ls-files','--others','--exclude-standard','--',...files]),'',
  'CAPACITY_UNTRACKED_SOURCE');
 const verify=FEDERATION+'verify.mjs';
 assert.equal(show(CAPACITY_BASE,verify),show(REVIEWED_FEDERATION,verify),
  'CAPACITY_PREVIOUS_VERIFY_WAS_NOT_REVIEWED_FEDERATION');
 const addition="import './capacity-runtime.test.mjs';\n";
 assert.equal(current(verify).split(addition).length,2,'CAPACITY_VERIFY_SINGLE_IMPORT_REQUIRED');
 assert.equal(current(verify).replace(addition,''),show(REVIEWED_FEDERATION,verify),
  'CAPACITY_VERIFY_REVERSE_CHANGED_HISTORICAL_TESTS');
});
test('published host-only federation has exact reviewed content; existing live learning runtime stays protected',()=>{
 const base=cmd(['rev-parse','refs/remotes/origin/jh-fix3-secure-server']);
 const entry=(ref,path)=>cmd(['ls-tree',ref,'--',path]);
 const origin=historyOrigin(base);
 for(const path of publishedFiles){
  const prior=path===FEDERATION+'verify.mjs'?REVIEWED_CAPACITY:REVIEWED_FEDERATION;
  assert.equal(entry(HISTORY_BASE,path),entry(prior,path),'HISTORY_FEDERATION_PREDECESSOR_CHANGED_'+path);
  const updated=Object.hasOwn(historyObjects,path.slice(FEDERATION.length));
  const reviewed=updated?REVIEWED_HISTORY:prior;
  assert.equal(cmd(['-c','core.fileMode=true','diff','--raw',reviewed,'--',path]),'');
  assert.equal(current(path),show(reviewed,path),path);
  assert.equal(entry('HEAD',path),entry(reviewed,path),path);
  // Bind the entire origin snapshot to one side of the transition.
  assert.equal(entry(base,path),entry(origin===HISTORY_BASE?prior:reviewed,path),
   'UNREVIEWED_BASE_FEDERATION_'+path);
 }
 const overlay='host-client-plugin-overlay';
 assert.equal(cmd(['diff','--raw',REVIEWED_FEDERATION,'HEAD','--',overlay]),'');
 assert.equal(cmd(['-c','core.fileMode=true','diff','--raw',REVIEWED_FEDERATION,'--',overlay]),'');
 assert.equal(cmd(['ls-files','--others','--exclude-standard','--',overlay]),'');
 const originOverlay=cmd(['ls-tree',base,'--',overlay]);
 assert.ok(originOverlay==='' || originOverlay===cmd(['ls-tree',REVIEWED_FEDERATION,'--',overlay]));
});
test('original Secure56, Android, workflow cancel and owner duplicate protection are BYTE IDENTICAL to reviewed deployed MAIN',()=>{
 for(const path of deps)assert.equal(current(path),show(REVIEWED_MAIN,path),
  'ORIGINAL_SIGNED_RUNTIME_CHANGED_'+path);
});
test('current MAIN host contains EXACT originally reviewed PR72 mobile patches with verifiable reversal',()=>{
 const host=ROOT+'deployment/durable-native-host.mjs';
 assert.equal(current(host),show(REVIEWED_MAIN,host));
 assert.equal(current(host),show(MOBILE,host));
 assert.equal(reverseJH168Mobile13ActionPolicyHost56(current(host)),show(ORIGINAL,host));
});
test('PR72 mobile 9+4 composition preserved exactly; evidence Search is one pinned server-only addition',()=>{
 const p=ROOT+'deployment/jh167-article-operational-review-composition.mjs';
 const s=current(p), original=show(MOBILE,p);
 assert.equal(original,show(REVIEWED_MAIN,p),'JH168_REVIEWED_MAIN_COMPOSITION_CHANGED');
 const importLine="import {patchJHEvidenceSearchRuntime56} from '../evidence/perplexity-search-composition.mjs';\n";
 const oldLine=' return patchJH168MobileWeb13VerifiedMode56(patchJH167OpenCompletion56(patchJH167RightPaneOrchestrator56(patchJH167OfficialWebServiceNames56(patchJH167RightWebUrl56(patchJH167ConnectionV2Runtime(candidate))))));';
 const newLine=' const verified=patchJH168MobileWeb13VerifiedMode56(patchJH167OpenCompletion56(patchJH167RightPaneOrchestrator56(patchJH167OfficialWebServiceNames56(patchJH167RightWebUrl56(patchJH167ConnectionV2Runtime(candidate))))));\n return patchJHEvidenceSearchRuntime56(verified);';
 assert.equal(original.split(oldLine).length,2,'JH_EVIDENCE_OLD_REVIEWED_ANCHOR_MISSING');
 const expected=importLine+original.replace(oldLine,newLine);
 assert.equal(s,expected,'JH_EVIDENCE_ONLY_REVIEWED_TWO_EDIT_COMPOSITION');
 const gitBlob=x=>createHash('sha1').update('blob '+Buffer.byteLength(x)+'\0').update(x).digest('hex');
 assert.equal(gitBlob(original),PRE_EVIDENCE_COMPOSITION_BLOB,'JH_EVIDENCE_OLD_BLOB_MISMATCH');
 assert.equal(gitBlob(s),REVIEWED_EVIDENCE_COMPOSITION_BLOB,'JH_EVIDENCE_NEW_BLOB_MISMATCH');
 assert.equal(s.slice(importLine.length).replace(newLine,oldLine),original,'JH_EVIDENCE_REVERSE_SCOPE_CHANGED');
 assert.equal(s.split("import {patchJH168MobileWeb13VerifiedMode56}").length,2);
 assert.equal((s.match(/patchJH168MobileWeb13VerifiedMode56\(/g)||[]).length,1);
 const raw=show(ORIGINAL,p);
 assert.equal((raw.match(/patchJH168MobileWeb13VerifiedMode56\(/g)||[]).length,0);
 const observed=cmd(['ls-tree','HEAD','--',p]);
 assert.equal(observed,'100644 blob '+REVIEWED_EVIDENCE_COMPOSITION_BLOB+'\t'+p,
   'JH_EVIDENCE_UNREVIEWED_COMMITTED_RUNTIME');
 const base=cmd(['rev-parse','refs/remotes/origin/jh-fix3-secure-server']);
 const baseObj=cmd(['ls-tree',base,'--',p]);
 assert.ok([
  '100644 blob '+PRE_EVIDENCE_COMPOSITION_BLOB+'\t'+p,
  '100644 blob '+REVIEWED_EVIDENCE_COMPOSITION_BLOB+'\t'+p
 ].includes(baseObj),'JH_EVIDENCE_BASELINE_UNREVIEWED_RUNTIME');
 assert.equal(cmd(['-c','core.fileMode=true','diff','--raw','HEAD','--',p]),'',
  'JH_EVIDENCE_UNCOMMITTED_RUNTIME_MUTATION');
 assert.equal(cmd(['ls-files','--others','--exclude-standard','--',p]),'',
  'JH_EVIDENCE_UNTRACKED_RUNTIME_MUTATION');
});
test('raw Secure56 signing engine unchanged; nine RIGHT mobile aliases remain opt-in, no remote Playwright fallback in actual mobile patch',()=>{
 const raw=current('jh-server/server.mjs');
 assert.equal(raw,show(ORIGINAL,'jh-server/server.mjs'));
 const mobile=current(ROOT+'jh168-mobile-unification/mobile-web-tool-patch.mjs');
 assert.equal(mobile,show(MOBILE,ROOT+'jh168-mobile-unification/mobile-web-tool-patch.mjs'));
 assert.ok(mobile.includes('EXPLICIT_SIGNED_ANDROID_RIGHT_13_V1'));
 assert.ok(mobile.includes('jhMobileWebFollow56'));
 assert.ok(mobile.includes('MOBILE_REQUEST_ID_REQUIRED'));
 assert.ok(mobile.includes('Never silently switch to the unrelated cloud Chromium profile'));
});
test('reviewed original 9+4 fixture E2E ledger remains explicitly incomplete until full real-phone test',()=>{
 const path=ROOT+'jh168-mobile-unification/JH168-MOBILE-13-DEFECT-LEDGER.md';
 assert.equal(current(path),show(REVIEWED_MAIN,path));
 for(const label of ['0/13','NOT_RUN','G12','G13','G14'])
  assert.ok(current(path).includes(label),label);
});
test('original Connection V2 mode-toggle test is byte-exact reviewed PR72 version only',()=>{
 const p=ROOT+'deployment/jh167-connection-v2-assembled-preflight.test.mjs';
 assert.equal(current(p),show(MOBILE,p));
 assert.equal(current(p),show(REVIEWED_MAIN,p));
 const original=show(ORIGINAL,p);
 const newer=current(p);
 const oldSnippet=" assert.ok(click.includes('RIGHT_PHONE_ITEM_REQUIRES_ANDROID_COMPUTER_USE'));\n assert.ok(click.includes('browserTool(\"browser_click\",args)'));\n";
 const newSnippet=" // Legacy execution remains intact when the temporary candidate mode is OFF.\n // Explicit mobile test mode alone removes the cloud Playwright CLICK route.\n const migrationEnabled=process.env.JH_MOBILE_WEB_13_MODE==='EXPLICIT_SIGNED_ANDROID_RIGHT_13_V1';\n if(migrationEnabled){\n   assert.ok(click.includes('jhMobileWebFollow56(args,\"CLICK\"'));\n   assert.ok(!click.includes('browserTool(\"browser_click\",args)'));\n   assert.ok(generated.includes('MOBILE_REQUEST_ID_REQUIRED'));\n   assert.ok(generated.includes('requestId,command,targetItemRef:bound.itemRef,action'));\n   assert.ok(generated.includes('jhSplitScreenOnce155(device,commandId,type,payload,dispatch)'));\n }else{\n   assert.ok(click.includes('RIGHT_PHONE_ITEM_REQUIRES_ANDROID_COMPUTER_USE'));\n   assert.ok(click.includes('browserTool(\"browser_click\",args)'));\n   assert.ok(!generated.includes('MOBILE_REQUEST_ID_REQUIRED'));\n }\n";
 assert.equal(newer.split(newSnippet).length,2);
 assert.equal(newer.replace(newSnippet,oldSnippet),original);
});
test('legacy Stage42 protection also preserves PR72 producer contract and opt-in/no-replay boundaries',()=>{
 const producer=FEDERATION+'ANDROID-PRODUCER-COMPATIBILITY.md';
 assert.equal(current(producer),show(MOBILE,producer));
 for(const name of ['engine.mjs','store.mjs','host-observations.mjs','host-adapter.mjs',
  'instructions.mjs','curation.mjs','regression.mjs','decisions.mjs','progress.mjs','owner-patch.mjs']){
  // Preserve the original historical contract as evidence for every input.
  // Authenticate both the original producer and its reviewed predecessor.
  assert.equal(show(CAPACITY_BASE,FEDERATION+name),show(REVIEWED_MAIN,FEDERATION+name),name);
  const reviewed=Object.hasOwn(capacityObjects,name)?REVIEWED_CAPACITY:REVIEWED_MAIN;
  assert.equal(show(HISTORY_BASE,FEDERATION+name),show(reviewed,FEDERATION+name),name);
  const latest=Object.hasOwn(historyObjects,name)?REVIEWED_HISTORY:reviewed;
  assert.equal(current(FEDERATION+name),show(latest,FEDERATION+name),name);
 }
 assert.ok(current(FEDERATION+'owner-host.mjs').includes("process.env.JH_HOST_MEMORY_BRIDGE === 'EXPLICIT_OWNER_HOST_MEMORY_V1'"));
 const runtime=current(FEDERATION+'server-runtime.mjs');
 assert.ok(runtime.includes('hostMemoryEnabled = false'));
 assert.ok(runtime.includes("librarySync: 'not_connected'"));
 const focus=current(ROOT+'jh168-mobile-unification/STAGE44-SINGLE-COMMAND-FOCUS.md');
 assert.ok(focus.includes('120 seconds'));
 assert.ok(focus.includes('29 historical'));
 const patched=current(ROOT+'jh168-mobile-unification/stage44-device-focus-patch.mjs');
 for(const marker of ['const IMP=','DEVICE_FOCUS_PROTECTED_OTHER_BEGIN','function reverseStage44DeviceFocusPatch('])
  assert.ok(patched.includes(marker),marker);
});
