/** Read-only evidence check. Never fetch arbitrary URLs from a task record.
 * readCurrent is supplied by the authenticated parent with its own allowlist.
 * A current file is not proof of the underlying business outcome.
 */
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
const library=/^https:\/\/chatgpt\.com\/library\?file_id=(libfile_[A-Za-z0-9_-]+)&account_id=personal$/;
export async function inspectEvidence(view,readCurrent,previous=[]){
  if(view.status!=='resume_view'||view.readOnly!==true||view.authorizesExecution!==false||
     !Array.isArray(view.recentSteps)||view.recentSteps.length>5||typeof readCurrent!=='function')
    throw Error('RESUME_VIEW_REQUIRED');
  const files=new Map(),rows=[];
  for(const step of view.recentSteps){
    const refs=[...new Set(step.evidenceRefs.filter(r=>library.test(r)))];
    if(!refs.length)rows.push({stepId:step.id,status:'no_file_reference'});
    for(const ref of refs){
      const id=ref.match(library)[1];
      if(!files.has(id)){
        let item={status:'unavailable'};
        try{
          const result=await readCurrent({fileId:id});
          const source=result?.results?.[0];
          if(result?.fileId===id&&['withdrawn','access_denied','deleted','missing','read_failed'].includes(result.state))
            item={status:result.state};
          else if(source?.library_file_id===id&&source.has_more===true)item={status:'partial'};
          else if(result?.results?.length===1&&source.library_file_id===id&&source.has_more===false&&
            typeof source.name==='string'&&/^(0|[1-9]\d*)$/.test(String(source.version_id))&&
            Array.isArray(source.content)&&source.content.every(s=>typeof s==='string')&&source.content.join('').trim()){
            item={name:source.name,version:String(source.version_id),status:'read_current',
              textHash:createHash('sha256').update(source.content.join('\n')).digest('hex')};
          }
        } catch { /* report only the failing source */ }
        files.set(id,item);
      }
      const row={stepId:step.id,ref,...files.get(id)};
      const prior=previous.find(r=>r.ref===ref&&r.stepId===step.id);
      if(row.status==='read_current'&&prior?.textHash)
        row.status=prior.version===row.version&&prior.textHash===row.textHash&&prior.name===row.name?'unchanged':'review_change';
      if(view.requiresReview.includes(step.id))row.reviewRequired=true;
      rows.push(row);
    }
  }
  return {rows,distinctFiles:files.size,readOnly:true,authorizesExecution:false};
}
export async function reviewResume(host,readCurrent,previous){
  const view=await host.run({op:'resume_view'});
  const evidence=await inspectEvidence(view,readCurrent,previous);
  const latest=await host.run({op:'resume_view'});
  if(!isDeepStrictEqual(view.snapshot,latest.snapshot)||!isDeepStrictEqual(view.recentSteps,latest.recentSteps)||
     !isDeepStrictEqual(view.menu,latest.menu)||view.route!==latest.route)throw Error('RESUME_SOURCE_CHANGED');
  return {...latest,evidence};
}
