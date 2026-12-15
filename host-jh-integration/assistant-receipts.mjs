// Authenticated parent adapters only. Do not expose these callbacks as
// conversation operations or derive filesystem paths from a device reply.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
const safe={authorizesExecution:false,dispatchesTools:false,externalActionVerified:false};
const hold=reason=>({...safe,status:'inspect_original',reason});
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const valid=s=>typeof s==='string'&&s.trim().length>0;
function bound(binding){
  return ['ownerScope','threadId','taskId','sourceRef'].every(k=>valid(binding?.[k]))&&
    Number.isSafeInteger(binding.conditionRevision)&&binding.conditionRevision>=0;
}
export async function reviewPhoto({binding,readCapture,readDevice,readSaved,readBinding}){
  if(!bound(binding)||!['commandId','deviceId','taskDigest'].every(k=>valid(binding[k]))||
     !/^[a-f0-9]{32}$/.test(binding.commandId)||!/^[a-f0-9]{64}$/.test(binding.taskDigest))
    return hold('invalid_binding');
  try{
    const original=structuredClone(binding);
    const capture=structuredClone(await readCapture());
    if(!same(capture.binding,original)||capture.status!=='saved'||!valid(capture.fileId)||
       !valid(capture.receiptId)||!Number.isSafeInteger(capture.bytes)||capture.bytes<=0||
       !/^[a-f0-9]{64}$/.test(capture.sha256))return hold('saved_receipt_required');
    const device=await readDevice();
    if(!same(device.binding,original)||device.kind!=='independent_readback'||
       !valid(device.receiptId)||device.receiptId===capture.receiptId||
       device.status!=='saved'||device.fileId!==capture.fileId||device.sha256!==capture.sha256)
      return hold('device_readback_required');
    const file=await readSaved(); // host-selected original only
    if(file.id!==capture.fileId||!Buffer.isBuffer(file.bytes)||file.bytes.length!==capture.bytes||
       digest(file.bytes)!==capture.sha256)return hold('file_changed');
    if(!same(capture,await readCapture())||!same(original,await readBinding()))return hold('scope_changed');
    return {...safe,status:'saved_bytes_match',bytes:capture.bytes,sha256:capture.sha256,
      imageContentVerified:false,deliveryVerified:false};
  }catch{return hold('source_unavailable');}
}

export async function reviewPickle({binding,readOriginal,projectPickleHandoff,readBinding}){
  if(!bound(binding))return hold('invalid_binding');
  try{
    const original=structuredClone(binding);
    const request=structuredClone(await readOriginal());
    const {source,producer}=request;
    if(request.domain!=='pickle'||!['support_follow','refund_trace'].includes(producer)||
       source.ref!==original.sourceRef||!['ownerScope','threadId','taskId','conditionRevision']
        .every(k=>source[k]===original[k]))return hold('source_mismatch');
    // The existing projector validates the complete original producer schema.
    const model=projectPickleHandoff(structuredClone(request));
    if(model?.domain!=='pickle'||model.identity?.producer!==producer||
       !same(request,await readOriginal())||!same(original,await readBinding()))return hold('source_changed');
    return {...safe,status:'supplied_report',tool:'jh_a2ui_handoff',request,selectionConfirmed:false};
  }catch{return hold('original_report_required');}
}
