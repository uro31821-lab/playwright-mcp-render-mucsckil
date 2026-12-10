/** Add passive ownership/completion observations to the original generated host.
 * The original OAuth, command admission, signer, dispatch and completion checks
 * remain authoritative. This hook has no dispatch or persistent state port.
 */
function one(source,before,after) {
  if(source.split(before).length!==2 || source.includes(after)) throw Error('A2UI_DEVICE_RUNTIME_ANCHOR_CHANGED');
  return source.replace(before,()=>after);
}
const prefix = 'import {createDeviceObservations} from "../a2ui/device/native-observations.mjs";\n'+
  'import {ownerSessionBinding as deviceOwnerBinding56} from "../a2ui/bridge.mjs";\n'+
  'const jhDeviceObservations56=process.env.JH_A2UI_DEVICE_PILOT==="1"?createDeviceObservations({getJobs:()=>jobs.values(),currentBinding:deviceId=>jhAudioBinding56(deviceId)}):null;\n';

export function composeDeviceObservationRuntime(source) {
  if(typeof source!=='string' || source.includes('const jhDeviceObservations56=')) throw Error('A2UI_DEVICE_RUNTIME_PARENT_REQUIRED');
  let out=source;
  const register='  jhAudioHost56.register({z,registerOAuthTool});';
  const wrapped=`  const registerDeviceObservedTool56=(name,config,handler)=>registerOAuthTool(name,config,(args,extra)=>{
    if(!jhDeviceObservations56)return handler(args,extra);
    const owner=deviceOwnerBinding56(peerChannel?.currentNotebookSession(peerRequest,oauthAccess56,sha56,OAUTH_SCOPE56),extra?._meta);
    return jhDeviceObservations56.run({ownerDigest:owner.error?null:owner.digest,tool:name},()=>handler(args,extra));
  });
  jhAudioHost56.register({z,registerOAuthTool:registerDeviceObservedTool56});`;
  out=one(out,register,wrapped);
  const camera='  jhCameraHost56.register({z,registerOAuthTool,textResult});';
  if(out.includes(camera)) out=one(out,camera,'  jhCameraHost56.register({z,registerOAuthTool:registerDeviceObservedTool56,textResult});');
  out=one(out,'  jobs.set(id,j);','  jobs.set(id,j);\n  try{jhDeviceObservations56?.recordJob(j);}catch{}');
  const complete='    j.status="complete";j.result=body.result;j.completedAt=new Date().toISOString();';
  const verified=out.indexOf('durableNativeHooks56?.acceptedCompletion('),record=out.indexOf(complete);
  const auth=out.indexOf('!eqHex56(mac,hmac56(a.secret,"complete|"');
  if(!(auth>=0 && verified>auth && record>verified)) throw Error('A2UI_DEVICE_AUTHENTICATED_COMPLETION_REQUIRED');
  out=one(out,complete,complete+'\n    try{jhDeviceObservations56?.recordCompletion(j);}catch{}');
  return prefix+out;
}
