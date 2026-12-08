import {createHash, randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {spawnSync} from 'node:child_process';
import {lstat, readFile, realpath, unlink} from 'node:fs/promises';
import {basename, dirname, isAbsolute, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {hasPinnedPrivateOwner,ownerMetadataFields} from './drive-owner.mjs';

export const production = Object.freeze({
  fileId:'1FNkjtvDyAfvsORtJzj_1YL5Lo37Lno_o', folderId:'1gBn_HLKS7lxEijmpJ5NIsf9sa7UOv736',
  fileName:'JH_Photo_Taste_v1.json', folderName:'JH_Kabiseo',
  docId:'1sJLJFEUbSltQIcTZQpRtP8aUr_tM3dnkmF-dR6halcc', docName:'JH_Photo_Taste_Shared_Writer',
  stageId:'1iQ_NdDiAjVpIUrjO4BU9X_jMPVml7Ufsfj9Tmj4KoMU',stageName:'JH_Photo_Taste_Write_Stage'
});
export const isolated = Object.freeze({
  fileId:'1xVUpFi1u29nZF067hdfHD0vwGTIEIzCJ', folderId:'1uXGNqV-mkcLANFRBINhHBd2eVN1TnFHG',
  fileName:'JH_P2_ISOLATED_WRITER_20261123_NeO5Nu.json',folderName:'JH_V3_TWO_ROOM_TEST',
  docId:'1Ugalu6qcWZRKQ3VQ-OuxdUM68sASeTvghZxIw6C1xMk',docName:'JH_RAW_MUTEX_TEST_20261123_LCM9aT',
  stageId:'1UhLuOMBrtKaOM5R2TKA_uqE3CFcPbFIVNiNc_8UMXfo',stageName:'JH_RAW_WRITE_STAGE_TEST'
});
const sha=value=>createHash('sha256').update(value).digest('hex');
const check=(v,msg)=>{if (!v) throw Error(msg);};
const idle=b=>({state:'idle',targetId:b.fileId});
const fields='documentId,revisionId,tabs(tabProperties,documentTab(body(content)))';
const isHash=v=>typeof v==='string' && /^[a-f0-9]{64}$/u.test(v);
const isToken=v=>typeof v==='string' && v.length>0 && v.length<=1024;
const format=value=>JSON.stringify(value);
const tabId='t.0';
async function native(call,name,args) {
  const result=await call('google_drive.'+name,args);
  // A normalized raw fetch also carries a nested display record without bytes. Only
  // unwrap an actual MCP envelope, retaining b64_string on the normalized provider result.
  const value=result?.structuredContent && (Array.isArray(result.content) || typeof result.isError==='boolean' ||
    Object.keys(result).length===1) ? result.structuredContent : result;
  check(value && !result.isError && !value.error,'RAW_PROVIDER_UNAVAILABLE');
  return value;
}
async function inspectBinding(b,call) {
  const resources=[[b.folderId,b.folderName,['application/vnd.google-apps.folder']],
    [b.fileId,b.fileName,['application/json']],
    [b.stageId,b.stageName,['application/vnd.google-apps.document']],
    [b.docId,b.docName,['application/vnd.google-apps.document']]];
  for (const [id,name,mimes] of resources) {
    const m=await native(call,'get_file_metadata',{fileId:id,fields:ownerMetadataFields});
    check(m.id===id && (m.name??m.title)===name && mimes.includes(m.mimeType??m.mime_type) &&
      hasPinnedPrivateOwner(m) &&
      (id===b.folderId || (m.parents??m.parent_ids)?.includes(b.folderId)),'RAW_OWNER_BINDING_MISMATCH');
  }
}
async function oneTab(id,call) {
  const doc=await native(call,'get_document',{document_id:id,fields});
  check(doc.documentId===id && isToken(doc.revisionId) && doc.tabs?.length===1,'RAW_MUTEX_IDENTITY');
  const tab=doc.tabs[0];
  check((tab.tabId??tab.tabProperties?.tabId)===tabId && (!tab.documentId || tab.documentId===id),'RAW_MUTEX_IDENTITY');
  const chunks=[];
  for (const [i,part] of ((tab.body??tab.documentTab?.body)?.content??[]).entries()) {
    if (i===0 && (part.sectionBreak || Object.keys(part).length===0) && !part.paragraph) continue;
    check(Array.isArray(part.paragraph?.elements),'RAW_MUTEX_BODY');
    for(const el of part.paragraph.elements) {
      check(typeof el.textRun?.content==='string' && !el.textRun.suggestedInsertionIds?.length &&
        !el.textRun.suggestedDeletionIds?.length,'RAW_MUTEX_BODY');
      chunks.push(el.textRun.content);
    }
  }
  return {revision:doc.revisionId,body:chunks.join('')};
}
const mutexHeader='JH_RAW_WRITER_V1';
const uuid4=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export function parseMutexFrame(body,targetId) {
  const lines=body.split('\n');
  check(lines.length===3 && lines[0]===mutexHeader && lines[2]==='','RAW_MUTEX_BODY');
  let v;
  try {v=JSON.parse(lines[1]);} catch {throw Error('RAW_MUTEX_BODY');}
  check(v && typeof v==='object' && !Array.isArray(v) && v.targetId===targetId,'RAW_MUTEX_TARGET');
  // The flat mutex has exactly one occurrence of each key, including with escaped JSON strings.
  const keys=[...lines[1].matchAll(/"(?:\\.|[^"\\])*"\s*(:?)/gu)].filter(m=>m[1]===':');
  check(keys.length===Object.keys(v).length,'RAW_MUTEX_BODY');
  if (v.state==='idle') check(Object.keys(v).length===2,'RAW_MUTEX_BODY');
  else check(v.state==='pending' && Object.keys(v).length===6 && typeof v.attemptId==='string' && uuid4.test(v.attemptId) &&
    isHash(v.baseHash) && isHash(v.nextHash) && v.baseHash!==v.nextHash && isToken(v.baseVersion),'RAW_MUTEX_BODY');
  return {body,text:lines[1],state:v};
}

export function buildMutexBatch(body,targetId,value) {
  const current=parseMutexFrame(body,targetId);
  const text=JSON.stringify(value);
  const expected=mutexHeader+'\n'+text+'\n';
  const next=parseMutexFrame(expected,targetId);
  check(current.state.state!==next.state.state,'RAW_MUTEX_TRANSITION');
  // Docs indexes use UTF-16 and start at one. Preserve both the header and the final paragraph newline.
  const startIndex=1+mutexHeader.length+1;
  const endIndex=startIndex+current.text.length;
  return {expected,requests:[
    {deleteContentRange:{range:{tabId,startIndex,endIndex}}},
    {insertText:{location:{tabId,index:startIndex},text}}
  ]};
}

async function readLock(b,call) {
  const doc=await oneTab(b.docId,call);
  const frame=parseMutexFrame(doc.body,b.fileId);
  const v=frame.state;
  // Earlier isolated provider trials used unprefixed, opaque Drive revision IDs.
  if(v.state==='pending' && !v.baseVersion.startsWith('mtime:') && !v.baseVersion.startsWith('rev:')) {
    check(b===isolated,'RAW_VERSION_KIND_UNSUPPORTED'); v.baseVersion='rev:'+v.baseVersion;
  }
  return {revision:doc.revision,...frame};
}
async function transition(b,call,old,value) {
  const batch=buildMutexBatch(old.body,b.fileId,value);
  try {
    await native(call,'batch_update_document',{document_id:b.docId,write_control:{requiredRevisionId:old.revision},
      requests:batch.requests});
  } catch { /* Only the fresh entire document body is authoritative after a conflict or uncertain reply. */ }
  const seen=await readLock(b,call);
  if (seen.body===batch.expected) {
    check(seen.revision!==old.revision,'RAW_MUTEX_REVISION_UNCHANGED');
    return seen;
  }
  // A peer can observe landed raw bytes, release our grant and even acquire the next one first.
  if(value.state==='idle') {
    check(seen.state.state==='pending' && seen.state.attemptId!==old.state.attemptId,
      'RAW_MUTEX_RELEASE_UNCONFIRMED');
  }
  return seen;
}
async function head(b,call,kind) {
  if (kind==='mtime') {
    const m=await native(call,'get_file_metadata',{fileId:b.fileId,fields:'id,modifiedTime,size'});
    const stamp=m.modified_time??m.modifiedTime;
    check(m.id===b.fileId && typeof stamp==='string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u.test(stamp),'RAW_TIMESTAMP_UNAVAILABLE');
    return 'mtime:'+stamp;
  }
  check(b===isolated && kind==='revision','RAW_VERSION_KIND_UNSUPPORTED');
  let token; const seen=new Set();
  while (true) {
    const r=await native(call,'list_file_revisions',{fileId:b.fileId,pageSize:1000,...(token?{pageToken:token}:{})});
    check(r.fileId===b.fileId && Array.isArray(r.revisions) && r.revisions.length>0,'RAW_HEAD_UNAVAILABLE');
    token=r.nextPageToken??r.next_page_token;
    if (!token) {
      check(isToken(r.currentRevisionId) && r.revisions.at(-1)?.id===r.currentRevisionId,'RAW_HEAD_UNAVAILABLE');
      return 'rev:'+r.currentRevisionId;
    }
    check(isToken(token) && !seen.has(token),'RAW_HEAD_UNAVAILABLE'); seen.add(token);
  }
}
async function raw(b,call,kind='mtime') {
  const version=await head(b,call,kind);
  const r=await native(call,'fetch',{url:'https://drive.google.com/file/d/'+b.fileId+'/view',download_raw_file:true});
  check(r.id===b.fileId && (r.mime_type??r.mimeType)==='application/json' && typeof r.b64_string==='string' && r.b64_string.length>0 &&
    r.b64_string.length<=21848,'RAW_FILE_UNVERIFIED');
  const bytes=Buffer.from(r.b64_string,'base64');
  check(bytes.toString('base64')===r.b64_string && bytes.length<=16384 &&
    (r.file_size_bytes==null || Number(r.file_size_bytes)===bytes.length),'RAW_FILE_UNVERIFIED');
  if (kind==='mtime') check('mtime:'+(r.modified_time??r.modifiedTime)===version,'RAW_BASE_MOVED');
  check(await head(b,call,kind)===version,'RAW_BASE_MOVED');
  const state=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  return {version,hash:sha(bytes),state};
}
const bom=Buffer.from([0xef,0xbb,0xbf]);
// The authenticated host sets the type from its published file_uri parameter before a write.
async function uploadPolicy(call) {
  const type=call.rawFileUriType ?? process.env.JH_DRIVE_FILE_URI_TYPE ?? 'object';
  check(type==='object' || type==='string','RAW_UPLOAD_TYPE_UNSUPPORTED');
  if (type==='object') return {type};
  const root=process.env.JH_ROOM_UPLOAD_DIR ?? '/mnt/data';
  check(isAbsolute(root) && (await lstat(root)).isDirectory() && await realpath(root)===resolve(root),
    'ROOM_UPLOAD_DIRECTORY_UNAVAILABLE');
  return {type,root:resolve(root)};
}

async function chooseUpload(stage, policy, want) {
  if (policy.type==='object') return {value:stage.ref};
  const helper=fileURLToPath(new URL('./room_upload.py',import.meta.url));
  const p=spawnSync('python3',[helper,policy.root],{input:JSON.stringify({
    b64:stage.b64,sha256:want.hash,size:want.bytes.length
  }),encoding:'utf8',timeout:15000,maxBuffer:65536});
  check(!p.error && p.status===0,'ROOM_UPLOAD_PREPARE_FAILED');
  const file=p.stdout.trim();
  check(isAbsolute(file) && dirname(file)===policy.root && /^jh-upload-[A-Za-z0-9_-]+[.]json$/u.test(basename(file)),
    'ROOM_UPLOAD_PATH_INVALID');
  try {
    const st=await lstat(file);
    check(st.isFile() && st.nlink===1 && (st.mode & 0o777)===0o600 && st.size===want.bytes.length &&
      sha(await readFile(file))===want.hash,'ROOM_UPLOAD_READBACK_FAILED');
    return {value:file,cleanup:()=>unlink(file)};
  } catch (err) {await unlink(file).catch(()=>{});throw err;}
}

function wantedExport(text) {
  const state=JSON.parse(text);
  const compact=JSON.stringify(state);
  const bytes=Buffer.concat([bom,Buffer.from(compact)]);
  check(bytes.length<=16384,'RAW_SIZE');
  return {state,compact,bytes,hash:sha(bytes)};
}
async function stagedReference(b,call,want) {
  const before=await oneTab(b.stageId,call);
  check(before.body.endsWith('\n') && before.body.indexOf('\n')===before.body.length-1,'RAW_STAGE_BODY');
  const oldText=before.body.slice(0,-1);
  if(oldText && oldText!==want.compact) {
    const old=JSON.parse(oldText);
    check(old.schema===want.state.schema,'RAW_STAGE_SCHEMA');
  }
  if(oldText!==want.compact) {
    const req=[];
    if(oldText) req.push({deleteContentRange:{range:{tabId,startIndex:1,endIndex:1+oldText.length}}});
    req.push({insertText:{location:{tabId,index:1},text:want.compact}});
    try {
      await native(call,'batch_update_document',{document_id:b.stageId,requests:req,
        write_control:{requiredRevisionId:before.revision}});
    } catch { /* An ambiguous stage edit can be accepted only by exact body readback. */ }
  }
  const ready=await oneTab(b.stageId,call);
  check(ready.body===want.compact+'\n','RAW_STAGE_CHANGED');
  const exported=await native(call,'fetch',{url:'https://docs.google.com/document/d/'+b.stageId+'/edit',
    download_raw_file:true,include_base64:true,raw_export_mime_type:'text/plain'});
  const ref=exported.file_uri;
  check(exported.id===b.stageId && exported.mime_type==='text/plain' &&
    Number(exported.file_size_bytes)===want.bytes.length && typeof exported.b64_string==='string' &&
    exported.b64_string===want.bytes.toString('base64'),'RAW_STAGE_BYTES_MISMATCH');
  // Preserve the opaque provider object from that same authenticated response, never just its URL.
  check(ref && typeof ref==='object' && !Array.isArray(ref) && isToken(ref.file_id) &&
    ref.mime_type==='text/plain' && ref.file_name===b.stageName+'.txt' &&
    typeof ref.download_url==='string' && ref.download_url.startsWith('https://') &&
    (!exported.structuredContent?.file_id || exported.structuredContent.file_id===ref.file_id),
    'RAW_STAGE_REFERENCE_INVALID');
  const decoded=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(exported.b64_string,'base64'));
  check(isDeepStrictEqual(JSON.parse(decoded),want.state),'RAW_STAGE_SCHEMA');
  const final=await oneTab(b.stageId,call);
  check(final.revision===ready.revision && final.body===ready.body,'RAW_STAGE_CHANGED');
  return {ref,b64:exported.b64_string,revision:final.revision,textLength:want.compact.length};
}
async function clearStage(b,call,stage) {
  // A newer stage revision protects a subsequent holder during cleanup.
  try {
    await native(call,'batch_update_document',{document_id:b.stageId,write_control:{requiredRevisionId:stage.revision},
      requests:[{deleteContentRange:{range:{tabId,startIndex:1,endIndex:1+stage.textLength}}}]});
  } catch { /* The original verified bytes remain authoritative. */ }
}

const landed=(s,p)=>s.hash===p.nextHash && s.version!==p.baseVersion &&
  ['mtime:','rev:'].some(tag=>s.version.startsWith(tag) && p.baseVersion.startsWith(tag));
const sameGrant=(s,p)=>s.state.state==='pending' && s.state.attemptId===p.attemptId && s.body===mutexHeader+'\n'+format(p)+'\n';

/** Only a fixed, checked binding is reachable. reduce returns exact upload text and a domain receipt.
 * It runs again on each new base. Raw PUT has no retry. A stranded, unproved grant stays pending. */
export async function sharedRawTransaction(b,call,reduce) {
  check((b===production || b===isolated) && typeof call==='function','SHARED_RAW_WRITER_REQUIRED');
  await inspectBinding(b,call);
  const deadline=Date.now()+25000;
  for(let n=0;n<24 && Date.now()<deadline;n++) {
    const lock=await readLock(b,call);
    let before;
    try {before=await raw(b,call,lock.state.baseVersion?.startsWith('rev:')?'revision':'mtime');} catch(e) {if(e.message==='RAW_BASE_MOVED') continue; throw e;}
    if(lock.state.state==='pending') {
      if (landed(before,lock.state)) await transition(b,call,lock,idle(b));
      else await pause(Math.min(1500,150*(n+1)));
      continue;
    }
    const p=reduce(before.state,before.hash);
    if (p.text===null) return {...p.receipt,fileId:b.fileId,mimeType:'application/json',bytesHash:before.hash,providerVersion:before.version};
    check(typeof p.text==='string' && Buffer.byteLength(p.text)>0 && Buffer.byteLength(p.text)<=16384,'RAW_SIZE');
    const want=wantedExport(p.text);
    const policy=await uploadPolicy(call);
    const grant={state:'pending',targetId:b.fileId,attemptId:randomUUID(),baseHash:before.hash,baseVersion:before.version,nextHash:want.hash};
    check(grant.baseHash!==grant.nextHash,'RAW_NO_CHANGE');
    const acquired=await transition(b,call,lock,grant);
    if (!sameGrant(acquired,grant)) continue;
    let stage,upload;
    try {
      const sameBase=async()=>{
        const current=await raw(b,call);
        check(current.hash===before.hash && current.version===before.version,'RAW_BASE_MOVED');
      };
      await sameBase();
      stage=await stagedReference(b,call,want);
      upload=await chooseUpload(stage,policy,want);
      check(sameGrant(await readLock(b,call),grant),'RAW_GRANT_LOST');
      await sameBase();
    } catch(e) {
      // This execution has not invoked the original raw PUT. Release only our exact generation.
      if(upload?.cleanup) await upload.cleanup().catch(()=>{});
      if(stage) await clearStage(b,call,stage);
      await transition(b,call,acquired,idle(b));
      if(e.message==='RAW_BASE_MOVED') continue; throw e;
    }
    let acknowledged=false;
    try {
      const ack=await native(call,'update_file',{fileId:b.fileId,file_uri:upload.value,mime_type:'application/json'});
      acknowledged=(ack.id??ack.fileId)===b.fileId;
    } catch { /* Never resend this grant or switch transport after an ambiguous PUT. */ }
    finally {if(upload.cleanup) await upload.cleanup().catch(()=>{});}
    const after=await raw(b,call);
    check(landed(after,grant),'RAW_PENDING_UNCONFIRMED');
    await clearStage(b,call,stage);
    await transition(b,call,acquired,idle(b)); // Safe also when a peer already reconciled the same observed bytes.
    return {...p.receipt,fileId:b.fileId,mimeType:'application/json',bytesHash:after.hash,providerVersion:after.version,acknowledged,exactUploadedBytes:true};
  }
  throw Error('RAW_WRITER_BUSY');
}

function validateTestState(s) {
  check(s.schema==='jh.provider-isolated-test.v1' && Array.isArray(s.events) && s.events.every(e=>typeof e==='string') &&
    new Set(s.events).size===s.events.length && Number.isSafeInteger(s.revision) && s.revision===s.events.length,'RAW_TEST_SCHEMA');
  return s.events;
}
/** Explicit synthetic route. Its one argument cannot switch the bound file or introduce user records. */
export async function appendIsolatedFixture(event,call) {
  check(typeof event==='string' && /^cas-room-[ABCD]-[A-Za-z0-9-]{1,60}$/u.test(event),'RAW_TEST_EVENT_INVALID');
  return sharedRawTransaction(isolated,call,s=>{
    validateTestState(s);
    const added=!s.events.includes(event);
    const events=added?[...s.events,event]:s.events;
    return {text:added?JSON.stringify({...s,revision:s.revision+1,events},null,2)+'\n':null,
      receipt:{ok:true,status:added?'VERIFIED_STORED':'VERIFIED_EXISTING',event,revision:events.length,events}};
  });
}

export async function inspectSharedRawBinding(scope,call) {
  check(scope==='production' || scope==='isolated','RAW_ROUTE_SCOPE_INVALID');
  const b=scope==='production'?production:isolated;
  await inspectBinding(b,call);
  const lock=await readLock(b,call);
  const source=await raw(b,call);
  return {ok:true,status:'RAW_ROUTE_READ_VERIFIED',scope,fileId:b.fileId,folderId:b.folderId,
    stageId:b.stageId,mimeType:'application/json',coordinatorId:b.docId,mutexState:lock.state.state,providerVersion:source.version,bytesHash:source.hash,
    revision:source.state.revision,...(b===isolated?{events:validateTestState(source.state)}:{})};
}

// Only an explicit synthetic JSON request can become a synthetic write. Quoted
// examples and reserved markers with no unambiguous instruction stop before fallback.
export function naturalRawRequest(utterance,mode) {
  if(typeof utterance!=='string') return null;
  const text=utterance.normalize('NFC').trim()
    .replace(/^(?:(?:@?JH(?: Secure Live)?|에비서|카비서|편비서|인계비서)[,，]?\s*)/iu,'')
    .replace(/[.!。]+$/u,'').trim();
  if(/^(?:운영\s*)?(?:사진\s*)?(?:공용\s*원장|공용\s*작성\s*경로)(?:의)?\s*상태(?:를)?(?:\s*(?:조회해|확인해|보여\s*줘|알려\s*줘))?$/u.test(text))
    return {op:'raw_writer.status',scope:'production'};
  const prefix=/^(?:두\s*(?:대화)?방\s*)?공용\s*JSON(?:\s*원장)?\s*(?:동시\s*(?:저장\s*)?)?시험/iu;
  if (!prefix.test(text)) {
    if(/cas-room-[a-d]-/iu.test(text)) throw Error('RAW_TEST_COMMAND_REQUIRED');
    return null;
  }
  const command=text.replace(prefix,'').trim();
  if(/^(?:결과|상태|기록)(?:를|을)?(?:\s*(?:읽어|보여|조회해|확인해)(?:\s*(?:줘|주세요))?)?$/u.test(command))
    return {op:'raw_writer.status',scope:'isolated'};
  const marker=/^(?:표식\s+)?(cas-room-[ABCD]-[A-Za-z0-9-]{1,60})(?:(?:을|를)?\s+(?:저장해|기록해|추가해)(?:\s*(?:줘|주세요))?)?$/u.exec(command);
  check(marker && mode!=='read','RAW_TEST_COMMAND_REQUIRED');
  return {op:'raw_writer.test_append',scope:'isolated',event:marker[1]};
}

// RAW_WRITER_BUSY occurs before this invocation has dispatched any raw update.
// Keep one logical event across attempts; an ambiguous dispatch never enters this loop.
export async function retryBusyRoomWriter(work) {
  const until=Date.now()+120000;
  for(let attempt=1;;attempt++) {
    try {return await work();}
    catch(error) {
      if(error.message!=='RAW_WRITER_BUSY' || attempt>=4 || Date.now()>=until) throw error;
      await pause(120*attempt);
    }
  }
}
