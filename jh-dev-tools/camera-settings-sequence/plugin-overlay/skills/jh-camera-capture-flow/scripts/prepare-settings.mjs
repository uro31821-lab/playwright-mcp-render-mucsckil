import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {compileSettings} from './compile-settings.mjs';
import {cameraPreparationFailure,prepareCameraToolBinding} from './camera-tool-binding.mjs';

const fail=cameraPreparationFailure;
/** Formatting/consistency only. commandId must come from the existing current
 * BEGIN_COMMAND receipt. This module grants no authority, creates no IDs,
 * starts no command, performs no I/O beyond CLI stdin/stdout, and never retries. */
export function prepareSettings(input){
  if(!input||typeof input!=='object'||Array.isArray(input))return fail('INVALID_INPUT');
  if(Object.keys(input).some(k=>!['plan','commandId','taskDigest','deviceId'].includes(k)))return fail('UNSUPPORTED_FIELD');
  const {plan,commandId,taskDigest,deviceId}=input;
  const binding=prepareCameraToolBinding({commandId,taskDigest,deviceId});
  if(!binding.ok)return binding;
  const settings=compileSettings(plan);
  if(!settings.ok)return fail(settings.code);
  return {ok:true,code:'READY_BOUND_SETTINGS_ONLY',toolArgs:{
    ...binding.toolArgs,request_text:settings.request_text
  },expected:settings.expected,willApply:false,automaticReplayAllowed:false};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const data=readFileSync(0);
    const result=data.length>8192?fail('INPUT_TOO_LARGE'):prepareSettings(JSON.parse(data.toString('utf8')));
    process.stdout.write(JSON.stringify(result)+'\n');if(!result.ok)process.exitCode=2;
  }catch{process.stdout.write(JSON.stringify(fail('INVALID_INPUT_JSON'))+'\n');process.exitCode=2;}
}
