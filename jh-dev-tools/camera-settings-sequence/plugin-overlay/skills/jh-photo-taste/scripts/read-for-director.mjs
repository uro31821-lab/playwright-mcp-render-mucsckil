/** All consumers resolve the existing private Drive file afresh. Only the feedback writer has a write port. */
import {STORAGE_FILE, validateState, sanitizeFacets} from './taste.mjs';
import {basisKind, declaredDimensions, effectiveFacts, hashText, latestPhotoRatings, observedNote, provenance, requireFact} from './photo-provenance.mjs';
import {production} from './shared-raw-writer.mjs';
import {driveMetadata,hasPinnedPrivateOwner,ownerMetadataFields} from './drive-owner.mjs';

const unavailable=()=>({receipt:{status:'UNAVAILABLE',revision:null,count:0},preferences:[]});
const folderName='JH_Kabiseo', pointerName='JH_PHOTO_TASTE_CURRENT.md';
const title=m=>m?.name??m?.title;
const parents=m=>m?.parents??m?.parent_ids;
function ownedMatch(m,name,folderId) {
  return m?.id && title(m)===name && m.shared===false && m.trashed!==true && m.ownedByMe!==false &&
    (!folderId||parents(m)?.includes(folderId));
}
async function bindingOf(drive) {
  requireFact(drive,'DRIVE_UNAVAILABLE');
  if (drive.binding!=null) return drive.binding;
  // The real shared writer already has a pinned canonical target. Do not make an
  // owner-scoped title search a prerequisite for each new photo evaluation.
  if (typeof drive.sharedRawCall==='function') return {...production,ownerVerified:true};
  requireFact(typeof drive.findOwned==='function','NO_OWNED_LOOKUP');
  async function find(name,parentId=null) {
    requireFact(!parentId || /^[A-Za-z0-9_-]+$/.test(parentId),'UNVERIFIED_SEARCH');
    // Request two matches so exact-name collisions cannot be hidden by a one-item limit.
    const filter="'me' in owners and trashed = false and name = '"+name+"' and "+
      (parentId?"'"+parentId+"' in parents":"mimeType = 'application/vnd.google-apps.folder'");
    const page=await drive.findOwned({name,parentId,kind:parentId?'file':'folder',
      driveSearch:{special_filter_query_str:filter,topn:2}});
    const normalized=Array.isArray(page?.items);
    const items=normalized?page.items:page?.results;
    requireFact(Array.isArray(items) && (normalized?page.complete===true:page.complete!==false) &&
      !page.next_page_token && !page.nextPageToken && !page.has_more && !page.incompleteSearch &&
      !page.incomplete_search && items.every(m=>ownedMatch(m,name,parentId)),'UNVERIFIED_SEARCH');
    return items;
  }
  const folders=await find(folderName);
  requireFact(folders.length===1 && (folders[0].mime_type??folders[0].mimeType)==='application/vnd.google-apps.folder','AMBIGUOUS_FOLDER');
  const folderId=folders[0].id, files=await find(STORAGE_FILE,folderId);
  requireFact(files.length<=1,'AMBIGUOUS_FILE');
  let fileId=files[0]?.id;
  // An owner-scoped CURRENT note can identify a file missed by Drive title search.
  if (typeof drive.readPointer==='function') {
    const notes=await find(pointerName,folderId);
    requireFact(notes.length<=1,'AMBIGUOUS_POINTER');
    if (notes.length===1) {
      const pointer=await drive.readPointer(notes[0]);
      const note=notes[0], stamp=pointer?.modifiedTime??pointer?.modified_time, expected=note.modifiedTime??note.modified_time??note.updated_at;
      requireFact(pointer?.id===note.id && (!stamp || !expected || stamp===expected),'INVALID_POINTER');
      const bytes=ledgerBytes(pointer);
      requireFact(bytes.length>0 && bytes.length<=16384 && (pointer.file_size_bytes==null || (+pointer.file_size_bytes===bytes.length && (note.size==null||+note.size===bytes.length))),'INVALID_POINTER');
      const lines=new TextDecoder('utf-8',{fatal:true}).decode(bytes).split(/\r?\n/).filter(l=>/^\s*[-*]?\s*개인 상태 파일\s*[:：]/u.test(l));
      requireFact(lines.length===1,'INVALID_POINTER');
      const hits=[...lines[0].matchAll(/https:\/\/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]+)\/view(?=[?\s)]|$)/gu)];
      requireFact(hits.length===1,'INVALID_POINTER');
      requireFact(!fileId||fileId===hits[0][1],'POINTER_FILE_CONFLICT');
      fileId=hits[0][1];
    }
  }
  requireFact(fileId,'CANONICAL_ID_UNRESOLVED');
  return {fileId,folderId,folderName,ownerVerified:true};
}

function ledgerBytes(payload) {
  // Raw Drive downloads may leave content empty and return the JSON file as base64.
  if (payload.b64_string != null && payload.b64_string !== '') {
    const encoded=payload.b64_string;
    requireFact(typeof encoded==='string' && encoded.length<=4*Math.ceil(16384/3),'READBACK_SIZE');
    const bytes=Buffer.from(encoded,'base64');
    requireFact(bytes.toString('base64')===encoded,'INVALID_READBACK_ENCODING');
    return bytes;
  }
  const value=payload.bytes??payload.text??payload.content;
  requireFact(typeof value==='string'||value instanceof Uint8Array,'READBACK_BINDING_MISMATCH');
  return Buffer.from(value);
}

async function snapshotOnce(drive) {
  const b=await bindingOf(drive);
  const nativeOwner=typeof drive.sharedRawCall==='function';
  // Only an explicitly bound private test folder may use the separate test ledger.
  let expectedFolder=folderName, expectedFile=STORAGE_FILE;
  if (b?.purpose==='m0_integration_test') {
    expectedFolder='JH_V3_TWO_ROOM_TEST';
    expectedFile='JH_Photo_Taste_M0_TEST.json';
    const folder=driveMetadata(await drive.getMetadata(b.folderId,{fields:ownerMetadataFields}));
    requireFact(folder?.id===b.folderId && ownedMatch(folder,expectedFolder) &&
      (nativeOwner?hasPinnedPrivateOwner(folder):folder.ownedByMe===true) &&
      (folder.mimeType??folder.mime_type)==='application/vnd.google-apps.folder','TEST_FOLDER_BINDING_MISMATCH');
  }
  requireFact(b?.folderName===expectedFolder && b.folderId && b.fileId && b.ownerVerified===true && b.ambiguous!==true,'UNVERIFIED_BINDING');
  if (b.fileId===production.fileId || (nativeOwner && b.purpose!=='m0_integration_test')) {
    if (b.fileId===production.fileId) requireFact(b.folderId===production.folderId && b.purpose==null,'PHOTO_OWNER_BINDING_UNVERIFIED');
    const folder=driveMetadata(await drive.getMetadata(b.folderId,{fields:ownerMetadataFields}));
    requireFact(folder?.id===b.folderId && title(folder)===expectedFolder &&
      (folder.mimeType??folder.mime_type)==='application/vnd.google-apps.folder' &&
      hasPinnedPrivateOwner(folder),'PHOTO_OWNER_BINDING_UNVERIFIED');
  }
  const m=driveMetadata(await drive.getMetadata(b.fileId,{fields:ownerMetadataFields}));
  if (b.fileId===production.fileId || nativeOwner) requireFact(hasPinnedPrivateOwner(m),'PHOTO_OWNER_BINDING_UNVERIFIED');
  if (b.fileId===production.fileId) requireFact((m.mimeType??m.mime_type)==='application/json','FILE_BINDING_MISMATCH');
  const mime=m?.mimeType??m?.mime_type;
  requireFact(m?.id===b.fileId && ownedMatch(m,expectedFile,b.folderId) &&
    ['application/json','text/plain','application/octet-stream'].includes(mime),'FILE_BINDING_MISMATCH');
  const payload=await drive.readBytes(m), mt=m.modifiedTime??m.modified_time??m.updated_at;
  requireFact(payload?.id===m.id && (!mt||(payload.modifiedTime??payload.modified_time)===mt),'READBACK_BINDING_MISMATCH');
  const bytes=ledgerBytes(payload);
  requireFact(bytes.length>0 && bytes.length<=16384 && (m.size==null||+m.size===bytes.length) &&
    (payload.file_size_bytes==null||+payload.file_size_bytes===bytes.length),'READBACK_SIZE');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  return {fileId:m.id,folderId:b.folderId,modifiedTime:mt,providerVersion:m.version??null,etag:m.etag??m.eTag??null,
    bytesHash:hashText(bytes),state:validateState(JSON.parse(text)),metadata:m};
}

export async function readSnapshot(drive) {
  try {return await snapshotOnce(drive);}
  catch (error) {
    const transient=[408,429,500,502,503,504].includes(error?.status) ||
      ['ETIMEDOUT','ECONNRESET','EAI_AGAIN','DRIVE_READ_TEMPORARY'].includes(error?.code??error?.message);
    if (!transient) throw error;
    return snapshotOnce(drive);
  }
}

const scopes=new Set(['general','landscape','portrait','food','architecture','art','night','document']);
export function projectTaste(state,scope,includeGeneral=true) {
  requireFact(scopes.has(scope),'INVALID_SCOPE');
  const s=validateState(state);
  const applicable=e=>e.scope===scope||(includeGeneral && e.scope==='general');
  const examples=latestPhotoRatings(s.examples).filter(applicable);
  const facts=[];
  for(const ex of examples) {
    for(const fact of declaredDimensions(ex)) facts.push({entry:ex,...fact});
    if(ex.verdict==='dislike' && basisKind(ex)==='explicit_negative_reason' && provenance(ex).note.trim()) {
      for(const [key,value] of Object.entries(sanitizeFacets(ex.facets))) facts.push({entry:ex,key,value,direction:'avoid'});
    }
  }
  for(const pref of s.explicitPreferences.filter(applicable)) facts.push({entry:pref,key:pref.key,value:pref.value,direction:pref.direction});
  const preferences=effectiveFacts(facts,scope).map(({key,value,direction})=>({key,value,direction}));
  const likedExamples=examples.filter(e=>e.verdict==='like').map(e=>{
    const meta=provenance(e);
    return {eventId:e.eventId,scope:e.scope,verdict:e.verdict,status:'confirmed_image_rating',
      observationBasis:meta.evidence,observedNote:observedNote(e),facets:sanitizeFacets(e.facets)};
  });
  // A user may confirm a verdict without naming any technical facet.
  const count=preferences.length+examples.length;
  return {receipt:{status:count?'VERIFIED':'VERIFIED_EMPTY',revision:s.revision,count},preferences,likedExamples,
    counts:{applicableExamples:examples.length,applicableConfirmedPreferences:preferences.length,ledgerExamples:s.examples.length,ledgerExplicit:s.explicitPreferences.length}};
}
function projectAllScopes(state) {
  const byScope={};
  let count=0;
  for (const scope of scopes) {
    const view=projectTaste(state,scope,false);
    if (view.receipt.count) {
      byScope[scope]=view;
      count+=view.receipt.count;
    }
  }
  return {receipt:{status:count?'VERIFIED':'VERIFIED_EMPTY',revision:state.revision,count},byScope};
}
export async function readForAssistant(drive,scope,assistant,expectedPhoto) {
  requireFact(['에비서','카비서','편비서','메모리야','그비서'].includes(assistant),'UNKNOWN_CONSUMER');
  try {
    const snapshot=await readSnapshot(drive);
    let confirmedPhoto;
    if (expectedPhoto!=null) {
      requireFact(expectedPhoto.fileId===snapshot.fileId,'PHOTO_LEDGER_MISMATCH');
      requireFact(typeof expectedPhoto.eventId==='string' && expectedPhoto.eventId.length>0,'PHOTO_EVENT_REQUIRED');
      const row=snapshot.state.examples.find(item=>item.eventId===expectedPhoto.eventId);
      requireFact(row,'PHOTO_FEEDBACK_NOT_FOUND');
      confirmedPhoto={eventId:row.eventId,verdict:row.verdict};
    }
    const view=scope==='all' ? projectAllScopes(snapshot.state) : projectTaste(snapshot.state,scope);
    return {ok:true,assistant,...view,...(confirmedPhoto?{confirmedPhoto}:{}),source:{fileId:snapshot.fileId,bytesHash:snapshot.bytesHash,
      modifiedTime:snapshot.modifiedTime??null,providerVersion:snapshot.providerVersion}};
  } catch (error) {
    const code=error.status===403?'READ_DENIED':/^[A-Z_]+$/.test(error.message)?error.message:'READ_FAILED';
    return {ok:false,assistant,code,...unavailable()};
  }
}
export async function readForDirector(drive,scope) {
  const view=await readForAssistant(drive,scope,'카비서');
  if(!view.ok) return unavailable();
  return {receipt:view.receipt,preferences:view.preferences,likedExamples:view.likedExamples};
}
