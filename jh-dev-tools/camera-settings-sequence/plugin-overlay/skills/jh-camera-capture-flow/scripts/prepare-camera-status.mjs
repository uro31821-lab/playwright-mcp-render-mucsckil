import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {cameraPreparationFailure,prepareCameraToolBinding,prepareCameraTaskDigest} from './camera-tool-binding.mjs';

/** Prepare only the existing metadata status call. The caller adds its actual
 * selected link_id and separately verifies the resulting signed device status.
 * A valid output is a plan, not proof of a connection or settings application. */
export function prepareCameraStatus(input){
  const binding=prepareCameraToolBinding(input);
  if(!binding.ok)return binding;
  return {...binding,code:'READY_BOUND_CAMERA_STATUS_ONLY',toolArgs:{
    ...binding.toolArgs,action:'status'
  }};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const options=process.argv.slice(2);
    const digestMode=options.length===1&&options[0]==='--task-digest';
    let result;
    if(options.length>0&&!digestMode)result=cameraPreparationFailure('UNSUPPORTED_OPERATION');
    else{
      const data=readFileSync(0);
      result=data.length>(digestMode?65536:8192)?cameraPreparationFailure('INPUT_TOO_LARGE'):
        (digestMode?prepareCameraTaskDigest:prepareCameraStatus)(JSON.parse(data.toString('utf8')));
    }
    process.stdout.write(JSON.stringify(result)+'\n');if(!result.ok)process.exitCode=2;
  }catch{
    process.stdout.write(JSON.stringify(cameraPreparationFailure('INVALID_INPUT_JSON'))+'\n');process.exitCode=2;
  }
}
