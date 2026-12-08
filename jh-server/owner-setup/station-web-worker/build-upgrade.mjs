import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {lstatSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const sourcePrefix='jh-server/owner-setup/';
const repository=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=reason=>{throw Error(reason);};
const fullSha=/^[a-f0-9]{40}$/u;
const payloadPath=/^(?:station-web-worker|station-web|station-checkout|notebooklm-worker)\/[A-Za-z0-9_.-]+\.(?:mjs|json)$/u;
const helpers=['upgrade-station.mjs','repair-search.mjs','install.mjs','managed-runtime.mjs'];
export const UPGRADE_BASE_COMMIT='c8af02216bfbe4b21f04b9ea03f11b2745eb8a9f';
export const UPGRADE_SEARCH_COMMIT='558e19c337f353bc0aa38546ee5be255ca2034df';
export const UPGRADE_RECEIVER_COMMIT='4e7914c15c15bc7a37a41a6ae944e3c9aeef18a6';
export const UPGRADE_RECEIVER_MANIFEST_SHA256='10f9a66145f8b03a2119abf4805cbbb4b106219d48e4c60dced3bfdf492347cc';

// Reviewed Git inputs, not hashes collected from a target PC. Missing history
// or any mismatch is a build failure; no observed installation is promoted.
const baseline=[
  ['notebooklm-worker/local.mjs','f1037836542ecaaf46ed16996e72967fcf8dba23','34997d7047301e451e552be353b7a45c1e405307751431594637ff9c34136b11'],
  ['notebooklm-worker/session.mjs','42d3869da1d6f235a487fcfd805987ef7476ee14','46cd6d290cb34215367f24bdf3fe4a0b1c4d50fe06099fc789412b12e1493dcd'],
  ['station-web-worker/browser.mjs','2a2885c299d28d3e6ec7ed09f6bbfbe01075f5fd','34dfddaa51d10abb6e1b64ab0e0d24feb3a43163ac05fd79a58c9d7eec73785a'],
  ['station-web-worker/install.mjs','09d928c9fc62e53d6c9e87a580c15f499e559463','4fe6d871a45d288f1f89e88483e240b59811a3489a347c15054e32e088716d96'],
  ['station-web-worker/local.mjs','e54a62ede98d2a0e4cd272f9a7460ceaa0eecdff','aaadfd79282204140062f1cc497bd8b257b7bc01d84a23266ea740338c127add'],
  ['station-web-worker/managed-runtime.mjs','1c3bf9509c4e10c775e57914119805eb926412dc','361393c1bdd1391c80dfa57082aef38e5439993f4d01f07192e4b2c19bf06e3a'],
  ['station-web-worker/setup-client.mjs','82bb021370cf014f832d442ac9fad9f9e6f2317f','2c770da20464d0239b2c8f5283f448860f7c94ce26cf01eb55c9662adda9ba5f'],
  ['station-web-worker/worker.mjs','034936bd35c87a0b44c7dccc3be3c8dcba70000d','e6e6099804216b25ac1ad90ae0070c2c38699ccd2846a6deeacadd0624d66ebb'],
  ['station-web/contract.mjs','f19ec1283b7c1d607c6a8132392004b14e7780b7','e189609e98405c352647bc208bef1cd848c07bd1a5bc932039738f96680d40f0'],
];
const repairedBrowser=['station-web-worker/browser.mjs','2bef1dd00c9a524875bddcecef67194cb9621801','253b9525de4c753e5f37a094d3e2422185094fa42854649de0056657bbe5ba26'];
// The delivered sixteen-file receiver was independently matched to these Git
// blobs and its complete manifest digest. Preserve this exact file set; a
// locally edited profile, added file or partially upgraded PC is not a baseline.
const receiverBaseline=[
  ['notebooklm-worker/local.mjs','f1037836542ecaaf46ed16996e72967fcf8dba23','34997d7047301e451e552be353b7a45c1e405307751431594637ff9c34136b11'],
  ['notebooklm-worker/session.mjs','42d3869da1d6f235a487fcfd805987ef7476ee14','46cd6d290cb34215367f24bdf3fe4a0b1c4d50fe06099fc789412b12e1493dcd'],
  ['station-checkout/capabilities.mjs','24f2e0938de2992e3093eb7bff4221dfa6561b6c','b7e19569e54f553febd15d02983231f6d350b922fb0e98e97d99ffc1e4e2115f'],
  ['station-checkout/contract.mjs','01be20b63bc0176840d4d5340763059450038611','ff55490e1cde99b29171088830638b3464ee8a4bd2ce9227d5aafcc705e3b7cc'],
  ['station-web-worker/browser.mjs','2bef1dd00c9a524875bddcecef67194cb9621801','253b9525de4c753e5f37a094d3e2422185094fa42854649de0056657bbe5ba26'],
  ['station-web-worker/checkout-browser.mjs','785e0d0bdc684ffcd26cd1ebd91e5a2eee356486','b14dcc3c209ad4b48d17e1fb06f904328b55feb14ad963a8228a8b9ffd7fe558'],
  ['station-web-worker/checkout-client.mjs','676884e4893eac2d9694257c0764d758c771d4b9','6dc377d0816cadb2aa4e6cbdcb3d9a9be7d551da4931bfb1f60e45bd47273287'],
  ['station-web-worker/checkout-profiles.json','fe51488c7066f6687ef680d6bfaa4f7768ef205c','37517e5f3dc66819f61f5a7bb8ace1921282415f10551d2defa5c3eb0985b570'],
  ['station-web-worker/install.mjs','df2da21f7d7facfdf5bb41dcf2503ec4b60a2e47','41fa29e723d7a47f0bf4645360c8e0610cc54a240708834a02e1fc986d38cec0'],
  ['station-web-worker/local.mjs','80814879839e1fc2ea6090aec719cea73c0a00fa','91dda8fc76261178cb27730012ee94980df389e32717635f1519dbf182467c1f'],
  ['station-web-worker/managed-runtime.mjs','1c3bf9509c4e10c775e57914119805eb926412dc','361393c1bdd1391c80dfa57082aef38e5439993f4d01f07192e4b2c19bf06e3a'],
  ['station-web-worker/receiver-health.mjs','1851233499d0f311ba1df847a3d3d48194b191b2','7616a9547cff0220ac0bd99b5d11ef603901ccd0aae2153f119fdfb7a78ee586'],
  ['station-web-worker/setup-client.mjs','82bb021370cf014f832d442ac9fad9f9e6f2317f','2c770da20464d0239b2c8f5283f448860f7c94ce26cf01eb55c9662adda9ba5f'],
  ['station-web-worker/worker.mjs','1f65aa6fe4ac5a48ac414fa5f7ccb3dfeff5fafb','1efecae70afbac770fc44f45e19fc472020b195e7c1ffd8b80c6b6312e60e633'],
  ['station-web/contract.mjs','f19ec1283b7c1d607c6a8132392004b14e7780b7','e189609e98405c352647bc208bef1cd848c07bd1a5bc932039738f96680d40f0'],
  ['station-web/health.mjs','ca904e502ed40db3f9f25dd82fdf159c7ceeaf5c','83f0410952607a8979fbee99b20197ab4fff48dc183b6be390229a263b6ba692'],
];

function git(root,args) {
  try{return execFileSync('git',args,{cwd:root,maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe']});}
  catch{fail('BUILD_UPGRADE_GIT_UNAVAILABLE');}
}
const gitText=(root,args)=>git(root,args).toString('utf8').trim();
function commit(root,value) {
  const result=gitText(root,['rev-parse','--verify',value+'^{commit}']);
  if(!fullSha.test(result)||(value!=='HEAD'&&result!==value))fail('BUILD_UPGRADE_COMMIT_MISMATCH');
  return result;
}
function sourceFile(root,revision,path) {
  if(!payloadPath.test(path)&&!/^station-web-worker\/[A-Za-z0-9_-]+\.cmd$/u.test(path))fail('BUILD_UPGRADE_SOURCE_PATH');
  const fullPath=sourcePrefix+path;
  const entry=git(root,['ls-tree','-z',revision,'--',fullPath]).toString('utf8');
  const [header,name]=entry.replace(/\0$/u,'').split('\t');
  const match=/^100(?:644|755) blob ([a-f0-9]{40})$/u.exec(header);
  if(!match||name!==fullPath)fail('BUILD_UPGRADE_SOURCE_FILE');
  const bytes=git(root,['cat-file','blob',match[1]]);
  return {path,blob:match[1],sha256:hash(bytes),bytes};
}
function assertWorkingSource(root,revision,files) {
  if(commit(root,'HEAD')!==revision)fail('BUILD_UPGRADE_SOURCE_MOVED');
  const lf=bytes=>Buffer.from([...bytes].filter((byte,index)=>byte!==13||bytes[index+1]!==10));
  for(const {path,bytes} of new Map(files.map(file=>[file.path,file])).values()) {
    const absolute=join(root,sourcePrefix+path),stat=lstatSync(absolute,{throwIfNoEntry:false});
    if(!stat?.isFile()||stat.isSymbolicLink())fail('BUILD_UPGRADE_SOURCE_CHANGED');
    const working=readFileSync(absolute);
    // Some Windows checkouts normalize text despite an already-CRLF CMD blob.
    // Compare raw bytes first; only MJS/JSON may differ by CRLF versus LF. The
    // CMD and the delivery remain byte-for-byte Git blobs, independent of the
    // checkout's attributes or core.autocrlf. No content changes are allowed.
    if(!working.equals(bytes)&&(!/\.(?:mjs|json)$/u.test(path)||!lf(working).equals(lf(bytes))))
      fail('BUILD_UPGRADE_SOURCE_CHANGED');
  }
}
function approvedBaselines(root) {
  commit(root,UPGRADE_BASE_COMMIT);commit(root,UPGRADE_SEARCH_COMMIT);commit(root,UPGRADE_RECEIVER_COMMIT);
  const verified=(revision,[path,blob,sha256])=>{
    const actual=sourceFile(root,revision,path);
    if(actual.blob!==blob||actual.sha256!==sha256)fail('BUILD_UPGRADE_BASELINE_MISMATCH');
    return {path,blob,sha256};
  };
  const original=baseline.map(entry=>verified(UPGRADE_BASE_COMMIT,entry));
  const replacement=verified(UPGRADE_SEARCH_COMMIT,repairedBrowser);
  const repaired=original.map(file=>file.path===replacement.path?replacement:file);
  const receiver=receiverBaseline.map(entry=>verified(UPGRADE_RECEIVER_COMMIT,entry));
  const files=entries=>entries.map(({path,sha256})=>({path,sha256}));
  const previous=[original,repaired].map(entries=>({files:files(entries)}));
  const deliveredManifest={version:1,operation:'upgrade_station_receiver',taskName:'JHStation-PublicWeb',previous,files:files(receiver)};
  if(hash(Buffer.from(json(deliveredManifest)))!==UPGRADE_RECEIVER_MANIFEST_SHA256)fail('BUILD_UPGRADE_BASELINE_MISMATCH');
  return {previous:[...previous,{files:files(receiver)}],
    evidence:{baseCommit:UPGRADE_BASE_COMMIT,baseFiles:original,searchCommit:UPGRADE_SEARCH_COMMIT,searchReplacement:replacement,
      receiverCommit:UPGRADE_RECEIVER_COMMIT,receiverManifestSha256:UPGRADE_RECEIVER_MANIFEST_SHA256,receiverFiles:receiver}};
}
function writeNew(root,path,bytes) {
  const target=join(root,path);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,bytes,{flag:'wx'});
}
const json=value=>JSON.stringify(value,null,2)+'\n';
const instructions='\uFEFFJH Station 기존 수신기 업데이트\r\n\r\n'+
  '1. 서버의 최신 공개 웹·결제 준비 처리 경로가 먼저 적용됐다는 확인을 받은 뒤 실행합니다.\r\n'+
  '2. ZIP 전체를 새 폴더에 압축 해제하고, 기존 JH Station을 등록한 Windows 사용자로 실행.cmd 하나를 더블클릭합니다.\r\n'+
  '3. Node나 Playwright를 새로 설치하거나 경로를 고르지 않습니다. 기존 예약 작업에 등록된 실행 환경을 재사용합니다.\r\n'+
  '4. 기존 계정 설정·인증 정보·대기 작업·브라우저 로그인 프로필을 보존합니다.\r\n'+
  '5. 끝나면 화면에 표시된 upgrade-results의 이번 RESULT 파일을 확인합니다. 저장 위치는 화면에 나옵니다.\r\n\r\n'+
  'updated_start_requested는 새 수신기의 시작 요청입니다. 연결과 실제 작업 반환은 서버에서 별도로 확인합니다.\r\n'+
  'blocked 또는 STATION_UPGRADE_BOOTSTRAP_BLOCKED이면 이번 오류 코드와 RESULT 파일을 전달합니다.\r\n'+
  '검토된 사이트 프로필이 없는 사이트는 준비 기능이 활성화되지 않습니다. 결제·구매 확정은 자동 실행하지 않습니다.\r\n'+
  '구성 파일을 편집하거나 일부 파일만 기존 실행 폴더에 덮어쓰지 않습니다.\r\n';

export async function buildUpgradeBundle({output,repositoryRoot=repository,expectedCommit}={}) {
  if(typeof output!=='string'||!output.trim()||(expectedCommit!=null&&!fullSha.test(expectedCommit)))fail('BUILD_UPGRADE_ARGUMENTS_INVALID');
  const root=resolve(repositoryRoot),bundle=resolve(output);
  if(lstatSync(bundle,{throwIfNoEntry:false}))fail('BUILD_OUTPUT_ALREADY_EXISTS');
  const sourceCommit=commit(root,'HEAD');
  if(expectedCommit&&sourceCommit!==expectedCommit)fail('BUILD_UPGRADE_COMMIT_MISMATCH');
  const approved=approvedBaselines(root);
  const bootstrap=['upgrade-station.cmd',...helpers].map(name=>sourceFile(root,sourceCommit,'station-web-worker/'+name));
  assertWorkingSource(root,sourceCommit,bootstrap);
  const launcher=bootstrap[0].bytes,text=launcher.toString('ascii');
  if([...launcher].some(byte=>byte>127)||text.replace(/\r\n/gu,'').includes('\n')||
    !text.includes('upgrade-station.mjs')||text.includes('__NODE_SHA256__'))fail('BUILD_UPGRADE_LAUNCHER_INVALID');
  mkdirSync(bundle,{recursive:true});
  writeNew(bundle,'실행.cmd',launcher);
  for(const file of bootstrap.slice(1))writeNew(bundle,file.path.slice('station-web-worker/'.length),file.bytes);
  // Import the candidate's exact public API, not a helper from another worktree
  // or the newly installed runtime. Importing does not execute its CLI.
  const upgrade=await import(pathToFileURL(join(bundle,'upgrade-station.mjs')).href);
  if(!Array.isArray(upgrade.UPGRADE_REQUIRED_FILES)||typeof upgrade.buildUpgradeManifest!=='function'||
    typeof upgrade.readUpgradeBundle!=='function')fail('BUILD_UPGRADE_API_INVALID');
  const payload=upgrade.UPGRADE_REQUIRED_FILES.map(path=>sourceFile(root,sourceCommit,path));
  assertWorkingSource(root,sourceCommit,[...bootstrap,...payload]);
  for(const file of payload)writeNew(bundle,join('data',file.path),file.bytes);
  const manifest=upgrade.buildUpgradeManifest({dataRoot:join(bundle,'data'),previous:approved.previous});
  writeNew(bundle,'upgrade-manifest.json',json(manifest));
  const descriptor=upgrade.readUpgradeBundle(bundle);
  writeNew(bundle,'사용안내.txt',instructions);
  writeNew(bundle,'BUILD-SOURCES.json',json({version:1,sourceCommit,approvedBaseline:approved.evidence,
    candidateId:descriptor.candidateId,manifestSha256:descriptor.digest,
    files:[...bootstrap,...payload].map(({path,blob,sha256})=>({path,blob,sha256})),
    runtimeIncluded:false,serverVerification:'NOT_RUN',pcExecution:'NOT_RUN'}));
  assertWorkingSource(root,sourceCommit,[...bootstrap,...payload]);
  return {bundle,sourceCommit,candidateId:descriptor.candidateId,manifestSha256:descriptor.digest,
    payloadFileCount:payload.length,payloadBytes:payload.reduce((sum,file)=>sum+file.bytes.length,0),
    previousFileCounts:approved.previous.map(item=>item.files.length),runtimeIncluded:false,
    serverVerification:'NOT_RUN',pcExecution:'NOT_RUN'};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const args=process.argv.slice(2),options={};let invalid=false;
  for(let index=0;index<args.length;index++) {
    if(args[index]==='--output')options.output=args[++index];
    else if(args[index]==='--expected-commit')options.expectedCommit=args[++index];
    else invalid=true;
  }
  try{if(invalid)fail('BUILD_UPGRADE_ARGUMENTS_INVALID');console.log(JSON.stringify(await buildUpgradeBundle(options)));}
  catch(error){console.error(/^[A-Z0-9_]+$/.test(error.message)?error.message:'BUILD_UPGRADE_FAILED');process.exitCode=1;}
}
