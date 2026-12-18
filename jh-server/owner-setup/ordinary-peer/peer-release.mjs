import {readFileSync,writeFileSync,existsSync,lstatSync,realpathSync} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {selectAudioCandidateRuntime} from '../ebiseo-audio-v05/audio-current-selector.mjs';
import {selectCameraCandidateRuntime} from '../kabiseo-camera-v0256/camera-current-selector.mjs';
import {composeDeviceObservationRuntime} from '../a2ui/device/runtime.mjs';

const sha=s=>createHash('sha256').update(s).digest('hex');
function one(source,original,replacement){
  if(source.split(original).length!==2)throw Error('PEER_RELEASE_ANCHOR_CHANGED');
  return source.replace(original,()=>replacement);
}
function read(file){
  if(!lstatSync(file).isFile()||realpathSync(file)!==file)throw Error('PEER_RELEASE_PATH');
  return readFileSync(file,'utf8');
}
export function composePeer(source){
  let out='import {createOwnerChannel,rejectOwnerVerification} from "../ordinary-peer/owner-channel.mjs";\n'+
    'import {registerA2uiTools} from "../a2ui/bridge.mjs";\n'+
    'import {chatFirstToolRegistration,chatFirstToolHandler} from "../a2ui/chat-first.mjs";\n'+
    'import {registerTropicalA2uiTools} from "../a2ui/tropical/bridge.mjs";\n'+
    'import {registerOpsA2uiTools} from "../a2ui/ops/bridge.mjs";\n'+
    'import {registerChoicesA2uiTools} from "../a2ui/choices/bridge.mjs";\n'+
    'import {registerDeviceA2uiTools} from "../a2ui/device/bridge.mjs";\n'+
    'import {registerHandoffA2uiTools} from "../a2ui/handoff/bridge.mjs";\n'+
    'import {installNotebookBridge,registerNotebookTools} from "../notebooklm/bridge.mjs";\n'+
    'import {installStationBridge,registerStationTools} from "../station-web/bridge.mjs";\n'+
    'import {createStationPeerCompat} from "../station-web/compat.mjs";\n'+
    'let peerChannel,notebookBridge,stationBridge;\nexport function installOwnerPeer(config,key){if(peerChannel)throw Error("PEER_ALREADY_INSTALLED");peerChannel=createOwnerChannel(config,{pinKey:key});notebookBridge=installNotebookBridge(config,key);stationBridge=installStationBridge(config,key,sid=>{for(const [device,state] of secureStates56)if(state.active?.sessionId===sid&&state.active.trustId){const active=state.active;return {active,allowed:()=>active56(device)===active};}return null;});httpServer.once("close",()=>{peerChannel.close();notebookBridge.close();stationBridge.close();});}\n'+source;
  const route='  const url=new URL(req.url||"/","http://localhost");\n';
  // Gemini composition installs its read-only /station/* handler immediately
  // after this anchor. Exact worker endpoints must run first, with their own
  // existing worker authentication; all other paths retain the scoped issuer.
  out=one(out,route,'  if(stationBridge && await stationBridge.worker(req,res))return;\n'+
    '  if(notebookBridge && await notebookBridge.worker(req,res))return;\n'+route);
  out=one(out,'function createMcp(){','function createMcp(peerRequest){');
  out=one(out,'const server=createMcp();','const server=createMcp(req);');
  const registration='  jhAudioHost56.register({z,registerOAuthTool});';
  out=one(out,registration,registration+`
  if(peerChannel){
    const stationPeerCompat=createStationPeerCompat({service:()=>stationBridge,notebookService:()=>notebookBridge,
      session:()=>peerChannel.currentNotebookSession(peerRequest,oauthAccess56,sha56,OAUTH_SCOPE56)});
    const register=(name,options,handler)=>{
      const displayOptions=chatFirstToolRegistration(name,options,process.env);
      return server.registerTool(name,{
      ...displayOptions,
      ...(name==='jh_ask_peer'?{
        description:options.description+' 기존 도구 목록을 유지하는 Station 호환 API: actor=development, requester=assistant_management로만 사용하고 workInput·retryKey를 생략합니다. question의 설명 다음 마지막 줄에 공개 조회는 JH_STATION_WEB_V1=, 사용자 선택 후 예약·장바구니·결제 준비는 JH_STATION_CHECKOUT_V1=와 공백 없는 JSON.stringify 객체를 넣습니다. operation=health, submit(requestId,task), status(jobId)를 지원합니다. NotebookLM 사전 연결 확인은 공개 조회 마커에서 operation=notebook_health만 허용합니다. 같은 소유자·대화의 기존 NotebookLM 상태 조회만 사용하며 PDF 제출·Google 접속·새 작업은 하지 않습니다. 준비 상태는 계정 인증이나 실제 처리 성공이 아닙니다. mobileText.lines를 표시하고 지원하지 않으면 미확인으로 알립니다. 기존 JH 도구만 있는 ChatGPT 모바일에서도 현재 대화의 완료된 공개 READ는 jh_station_worker_status.recentPublicReadReceipts.selection.mobileText.lines의 1~3번 한글 목록으로 보여줍니다. 번호를 선택하면 처음 보여준 selection.revision을 보존하고 같은 소유자·대화에서 JH_STATION_WEB_V1= 마커의 공백 없는 JSON 객체에 operation=status, selectionNumber=선택번호(1~3), selectionRevision=원래목록버전을 넣어 이 jh_ask_peer 경로로 조회합니다. selection_stale 응답에 currentMobileChoices.lines가 있으면 해당 목록을 휴대폰에 즉시 표시할 수 있지만 이전 번호를 자동 재선택하지 않습니다. 사용자가 새 번호를 선택한 다음 현재 대화의 jh_station_worker_status로 새 selection.revision을 확인해야 합니다. 이 응답은 새 revision·원본 ID·페이지 원문을 제공하지 않습니다. mobileRecovery.lines가 있으면 해당 한글 안내를 그대로 보여주고 만료 여부를 단정하거나 새 조회를 자동 시작하지 않습니다. 성공하면 원문이 아닌 mobileReadback.lines만 보여주며 과거 조회 기록이지 현재 페이지 확인이 아닙니다. 실제 휴대폰 화면 표시·사용자 터치 확인은 별도 검증이 필요합니다. checkout에는 읽기 전용 sites(request)도 있으며 request.operation=list/resolve, category=shopping/reservation/travel, 선택 siteId/url을 받습니다. 기본 사이트는 삼성닷컴이고 선택 링크는 그대로 유지하며 configured는 설치된 규칙만 뜻합니다. 새 open에는 sites resolve의 execution.profileBinding을 그대로 넣고 같은 requestId의 재조회에는 원래 task를 유지합니다. 설정이 바뀌었다는 이유로 새 작업을 자동 재접수하지 않습니다. 일반 소유자 OAuth와 실제 현재 대화 식별이 필수입니다. checkout task는 kind=checkout, sessionId/actionId, operation=open/snapshot/action/handoff/resume/close만 허용하며 관찰된 ref·revision으로 조작합니다. checkout의 phone(request)도 지원하며 request.operation=open/jobId 또는 status/channelId로 같은 작업의 휴대폰 선택·인증·사용자 직접 결제 창을 연결합니다. 링크만으로 조작 권한을 얻지 못하며 휴대폰 소유자 확인이 필요합니다. 화면·비밀번호·OTP·카드 입력은 이 호환 API에 넣지 않습니다. phoneControl 준비 전에는 휴대폰 연결 미완료입니다. 최종 결제·구매 확정 자동 실행은 없습니다. queued는 접수이므로 status로 실제 PC 회신을 확인합니다. 이 호환 경로는 클라이언트 권한 거절을 우회하지 않습니다.',
        annotations:{...options.annotations,openWorldHint:true}
      }:{}),
      securitySchemes:oauthSchemes56,_meta:{...displayOptions._meta,securitySchemes:oauthSchemes56}
    },name==='jh_ask_peer'?(args,extra)=>{
      const handled=stationPeerCompat(args,extra);
      return handled===null?handler(args,extra):handled;
    }:chatFirstToolHandler(name,handler,process.env));
    };
    peerChannel.register(z,register,()=>peerChannel.current(peerRequest,oauthAccess56,sha56,OAUTH_SCOPE56));
    registerNotebookTools({z,register,service:()=>notebookBridge,
      session:()=>peerChannel.currentNotebookSession(peerRequest,oauthAccess56,sha56,OAUTH_SCOPE56)});
    registerStationTools({z,register,service:()=>stationBridge,
      session:()=>peerChannel.currentNotebookSession(peerRequest,oauthAccess56,sha56,OAUTH_SCOPE56)});
    registerA2uiTools({z,register,server,
      session:()=>peerChannel.currentNotebookSession(peerRequest,oauthAccess56,sha56,OAUTH_SCOPE56)});
    registerTropicalA2uiTools({z,register,server,
      session:()=>peerChannel.currentNotebookSession(peerRequest,oauthAccess56,sha56,OAUTH_SCOPE56)});
    registerOpsA2uiTools({z,register,server,
      session:()=>peerChannel.currentNotebookSession(peerRequest,oauthAccess56,sha56,OAUTH_SCOPE56)});
    registerChoicesA2uiTools({z,register,server,
      session:()=>peerChannel.currentNotebookSession(peerRequest,oauthAccess56,sha56,OAUTH_SCOPE56)});
    registerDeviceA2uiTools({z,register,server,
      session:()=>peerChannel.currentNotebookSession(peerRequest,oauthAccess56,sha56,OAUTH_SCOPE56),
      readObservation:request=>jhDeviceObservations56?.read(request)});
    registerHandoffA2uiTools({z,register,server,service:()=>stationBridge,
      session:()=>peerChannel.currentNotebookSession(peerRequest,oauthAccess56,sha56,OAUTH_SCOPE56)});
  }`);
  const html="    const html='<!doctype html><meta charset=\"utf-8\">";
  out=one(out,html,'    if(peerChannel){peerChannel.authorizePage(req,res,p,validChatGptRedirect56);return;}\n'+html);
  const code='    const code="ac56_"+token56(24);';
  out=one(out,code,`    let peerClaims=null;
    if(peerChannel){try{peerClaims=await peerChannel.authorizePost(req,res,p,validChatGptRedirect56);if(res.writableEnded)return;}
    catch(error){rejectOwnerVerification(res,error);return;}}
`+code);
  out=one(out,'oauthCodes56.set(code,{clientId:p.client_id,','oauthCodes56.set(code,{peer59:peerClaims,clientId:p.client_id,');
  out=one(out,'function oauthTokenResponse56(){','function oauthTokenResponse56(peer59){');
  for(const kind of ['Access','Refresh']){
    const token=kind.toLowerCase(),key='oauth'+kind+'56.set(sha56("oauth-'+token+'|"+'+token+'),{expiresAt:now+';
    out=one(out,key,key.replace('{expiresAt','{peer59,expiresAt'));
  }
  const redirect='    res.writeHead(302,{"location":dest.toString(),"cache-control":"no-store"}).end();return;';
  out=one(out,redirect,'    if(peerClaims)console.info("JH_PEER_OWNER_OAUTH CODE_ISSUED");\n'+redirect);
  const issue='res.writeHead(200).end(JSON.stringify(oauthTokenResponse56()));return;';
  for(const [removal,refresh] of [['oauthCodes56.delete(String(p.code));',false],['oauthRefresh56.delete(key);',true]]){
    const block=removal+'\n      '+issue;
    let response=issue.replace('oauthTokenResponse56()','oauthTokenResponse56(rec.peer59)');
    if(!refresh)response='const issued=oauthTokenResponse56(rec.peer59);\n      if(rec.peer59)console.info("JH_PEER_OWNER_OAUTH CODE_EXCHANGED");\n      '+issue.replace('oauthTokenResponse56()','issued');
    out=one(out,block,'if(peerChannel&&!peerChannel.accepted(rec.peer59,p,'+refresh+')){res.writeHead(400).end(JSON.stringify({error:"invalid_grant"}));return;}\n      '+removal+'\n      '+response);
  }
  const built=composeDeviceObservationRuntime(out);
  // Minimal hosts may not install learning tools. Keep those hosts unchanged.
  if(!built.includes('jhRegisterLearningTools56('))return built;
  const registrationLine='jhRegisterLearningTools56({registerOAuthTool,z,textResult,getController:()=>jhLearningController56});';
  const withMemory=one(built,registrationLine,registrationLine.replace('z,textResult,','z,textResult:value=>textResult(observeRecall439(value)),'));
  return withMemory+'\nimport {observeRecall439} from "../ordinary-peer/peer-service.mjs";\n';
}
function sources(root,env){
  const camera=!!env.JH_KABISEO_CAMERA_ENABLE;
  const base=(camera?selectCameraCandidateRuntime:selectAudioCandidateRuntime)(root,env);
  const suffix=camera?'kabiseo-camera-v0256':'ebiseo-audio-v05';
  const selector=camera?'selectCameraCandidateRuntime':'selectAudioCandidateRuntime';
  const dir=path.join(root,'deployment');
  const owner=path.join(dir,'owner-service-'+suffix+'.mjs');
  const unified=path.join(dir,'unified-service-'+suffix+'.mjs');
  const entry=path.join(dir,'operational-service-'+suffix+'.mjs');
  const runtime=read(base.file);
  if(sha(runtime)!==base.sha256)throw Error('PEER_PARENT_ATTESTATION');
  const importOriginal='import {'+selector+'} from "../'+(camera?'kabiseo-camera-v0256/camera':'ebiseo-audio-v05/audio')+'-current-selector.mjs";';
  const importRelease='import {selectPeerRuntime} from "../ordinary-peer/peer-release.mjs";';
  let ownerSource=one(read(owner),importOriginal,importRelease);
  ownerSource=one(ownerSource,selector+'(root,process.env).file','selectPeerRuntime(root,process.env).file');
  const install='    host=installConfiguredOwnerHost(runtime,hostOptions(config,key));';
  ownerSource=one(ownerSource,install,install+'\n    runtime.installOwnerPeer(config,key);');
  const unifiedSource=one(read(unified),path.basename(owner),'owner-service-ordinary-peer.mjs');
  let entrySource=one(read(entry),importOriginal,importRelease);
  entrySource=one(entrySource,path.basename(unified),'unified-service-ordinary-peer.mjs');
  entrySource=one(entrySource,selector+'(ROOT,process.env).file','selectPeerRuntime(ROOT,process.env).file');
  return {parent:base,files:[
    [path.join(root,'server-integration/server-ordinary-peer.mjs'),composePeer(runtime)],
    [path.join(dir,'owner-service-ordinary-peer.mjs'),ownerSource],
    [path.join(dir,'unified-service-ordinary-peer.mjs'),unifiedSource],
    [path.join(dir,'operational-service-ordinary-peer.mjs'),entrySource]
  ]};
}
export function selectPeerRuntime(root,env=process.env){
  const {files}=sources(root,env);
  for(const [file,expected] of files)if(read(file)!==expected)throw Error('PEER_RELEASE_READBACK');
  return {file:files[0][0],sha256:sha(files[0][1])};
}
export function buildPeerRelease(root,env,previous){
  const {parent,files}=sources(root,env);
  if(parent.file!==previous.file||parent.sha256!==previous.candidateSha256)throw Error('PEER_PARENT_MISMATCH');
  for(const [file,value] of files){
    if(!existsSync(file))writeFileSync(file,value,{flag:'wx',mode:0o600});
  }
  const selected=selectPeerRuntime(root,env);
  return {...previous,file:selected.file,entryFile:files[3][0],candidateSha256:selected.sha256,peerEnabled:true};
}
