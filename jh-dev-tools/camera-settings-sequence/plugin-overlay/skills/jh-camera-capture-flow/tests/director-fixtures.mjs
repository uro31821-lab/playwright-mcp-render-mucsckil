import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ReferenceDirector} from '../scripts/reference-director.mjs';
import {ReferenceStore} from '../scripts/reference-store.mjs';
import {groups} from '../scripts/reference-goal.mjs';
import {blankState} from '../../jh-photo-taste/scripts/taste.mjs';

export const request={goalId:'b'.repeat(32),requestId:'a'.repeat(32),baseVersion:0,baseDigest:null,
  referenceImageRefs:[{role:'USER_REFERENCE',id:'example-ref'}],style:'고급스럽되 너무 차갑지 않게'};
export const profile={subject:'안경',composition:{presetId:'P01',target:{left:.15,top:.4,right:.5,bottom:.7},description:'프레임 왼쪽으로 배치'},
  color:{warmth:0,saturation:'natural',contrast:'natural',texture:'natural',accents:['REFINED'],intensity:'standard'},
  zoom:1,light:{lighting:'diffuse',brightness:'balanced',description:'왼쪽 창의 부드러운 빛'},
  space:{side:'right',horizon:'not_applicable',background:'정돈된 탁자'},mode:'GENERAL',aspect:.75};
export const row=(slot=1)=>({slot,subject:'검은 안경',composition:'왼쪽 배치',light:'측면 확산광',color:'중성 회색',background:'목재 탁자'});
export const baseIntent={scope:'general',editGroups:groups,reinterpret:false,rules:[],direction:'차분하게 안경테 강조'};
export function candidate(label,p=profile,patch={}) {
  return {label,styleProfile:structuredClone(p),meetsInstruction:true,instructionFit:95,subjectFit:93,referenceFit:91,
    creativeFit:90,reason:'테 두께와 탁자의 명암이 드러난다.',...patch};
}
export function picks() {
  const alt=structuredClone(profile); alt.composition.presetId='P16';
  return [candidate('detail',alt,{subjectFit:84}),candidate('offset')];
}
export function driveFor(state=blankState()) {
  const bytes=JSON.stringify(state);
  const m={id:'canonical-test',title:'JH_Photo_Taste_v1.json',parent_ids:['owned-folder'],shared:false,
    size:String(Buffer.byteLength(bytes)),mime_type:'application/json',modified_time:'test-version'};
  return {binding:{folderId:'owned-folder',folderName:'JH_Kabiseo',fileId:m.id,ownerVerified:true},
    getMetadata:async()=>m,readBytes:async()=>({id:m.id,modifiedTime:m.modified_time,bytes})};
}
export function session(t,{drive=driveFor(),inspect,design,dir}={}) {
  const root=dir??mkdtempSync(join(tmpdir(),'jh-room-a-'));
  if(!dir) t.after(()=>rmSync(root,{recursive:true,force:true}));
  const store=new ReferenceStore(root),calls=[];
  const ports={store,drive,gpt:async msg=>{
    calls.push(msg.stage);
    if(msg.stage==='INSPECT_REFERENCES') return inspect ? inspect(msg) : {analysis:msg.previous?.analysis??
      msg.referenceImageRefs.map((r,i)=>row(i+1)),intent:structuredClone(baseIntent)};
    return design ? design(msg) : picks();
  }};
  return {director:new ReferenceDirector(ports),store,calls,root,ports};
}
export function revise(goal,id,style) {
  return {...request,requestId:id.repeat(32),baseVersion:goal.version,baseDigest:goal.digest,referenceImageRefs:[],style};
}
