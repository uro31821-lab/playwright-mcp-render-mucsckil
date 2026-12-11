import {createHmac,timingSafeEqual} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openSync,closeSync,lstatSync,fstatSync,realpathSync,constants} from 'node:fs';
import {isAbsolute,resolve,join} from 'node:path';
import {bindInfographicIntent,inspectBoundInfographic} from './infographic-contract.mjs';

// Offline durable guard, NOT a provider executor or authorization layer.
// The future authenticated bridge supplies a trusted owner/chat binding and
// explicit generation intent. No method contacts Google, starts a worker,
// stores a PNG or authorizes delivery. Only a fresh atomic reservation may
// later be considered by that separately reviewed bridge.
export const LEDGER_CAPACITY=1024;
const MAX_LIFETIME=3600000;
const unavailable=()=>{throw Error('infographic_ledger_unavailable');};
const result=(status,extra={})=>({status,...extra,startsGeneration:false,deliveryAuthorized:false,
  providerVerified:false,sourceVerified:false});
const goodTime=n=>Number.isSafeInteger(n)&&n>=0;
function equalHex(a,b){
  return typeof a==='string'&&/^[a-f0-9]{64}$/u.test(a)&&
    typeof b==='string'&&/^[a-f0-9]{64}$/u.test(b)&&
    timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
}

export function openInfographicLedger(directory,key,{create=false,clock=Date.now,capacity=LEDGER_CAPACITY}={}){
  // Explicit initialization is create-only. Normal recovery must never
  // silently replace a lost or unreadable ledger with an empty one.
  if(process.platform==='win32'||typeof directory!=='string'||!isAbsolute(directory)||
     !Buffer.isBuffer(key)||key.length!==32||typeof create!=='boolean'||
     typeof clock!=='function'||!Number.isInteger(capacity)||capacity<1||capacity>LEDGER_CAPACITY)
    unavailable();
  let db,secret,fd;
  const file=join(directory,'private-infographic-replay.sqlite');
  try{
    const dir=lstatSync(directory);
    if(!dir.isDirectory()||dir.isSymbolicLink()||(dir.mode&0o077)||
       realpathSync(directory)!==resolve(directory)||
       (typeof process.getuid==='function'&&dir.uid!==process.getuid()))unavailable();
    fd=openSync(file,constants.O_RDWR|constants.O_NOFOLLOW|(create?(constants.O_CREAT|constants.O_EXCL):0),0o600);
    const st=fstatSync(fd);
    if(!st.isFile()||st.nlink!==1||(st.mode&0o077)||
       (typeof process.getuid==='function'&&st.uid!==process.getuid()))unavailable();
    closeSync(fd);fd=undefined;
    secret=createHmac('sha256',key).update('JH-infographic-replay-ledger-v1').digest();
    const mac=value=>createHmac('sha256',secret).update(JSON.stringify(value)).digest('hex');
    const keyCheck=mac(['ledger-key-check']);
    db=new DatabaseSync(file);
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;');
    if(create){
      db.exec("BEGIN IMMEDIATE; CREATE TABLE ledger_meta(version INTEGER NOT NULL, key_check TEXT NOT NULL, capacity INTEGER NOT NULL); CREATE TABLE infographic_replay(operation_key TEXT PRIMARY KEY, chat_key TEXT NOT NULL, intent_key TEXT NOT NULL, request_key TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('prepared','generation_started','generation_uncertain','artifact_received','cancelled')), receipt_key TEXT);");
      db.prepare('INSERT INTO ledger_meta VALUES(1,?,?)').run(keyCheck,capacity);
      db.exec('COMMIT');
    }
    const meta=db.prepare('SELECT version,key_check,capacity FROM ledger_meta').all();
    if(meta.length!==1||meta[0].version!==1||meta[0].capacity!==capacity||
       !equalHex(meta[0].key_check,keyCheck))unavailable();
    if(db.prepare('PRAGMA quick_check').get()?.quick_check!=='ok')unavailable();

    function transaction(fn){
      try{
        db.exec('BEGIN IMMEDIATE');
        try{const value=fn();db.exec('COMMIT');return value;}
        catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}
      }catch{unavailable();}
    }
    function identity(input,currentBinding){
      const bound=bindInfographicIntent(input);
      if(!bound||bound.intent.chatBindingSha256!==currentBinding)return null;
      const i=bound.intent;
      return {bound,operation:mac(['operation',i.operationId]),
        chat:mac(['chat',i.chatBindingSha256]),intent:mac(['intent',bound.requestDigest]),
        request:mac(['same-chat-request',i.chatBindingSha256,i.notebookId,i.sourceSha256,i.preferences])};
    }
    const read=id=>db.prepare('SELECT * FROM infographic_replay WHERE operation_key=?').get(id);
    const match=(row,id)=>!!row&&row.chat_key===id.chat&&row.intent_key===id.intent&&row.request_key===id.request&&
      row.expires===id.bound.intent.expiresAt;
    function time(){
      const now=clock();
      if(!goodTime(now))unavailable();
      return now;
    }
    function classify(row,now){
      if(now>=row.expires)return result('operation_expired');
      if(row.state==='generation_started'||row.state==='generation_uncertain')
        return result('original_generation_status_required');
      if(row.state==='artifact_received')return result('original_artifact_required');
      if(row.state==='cancelled')return result('operation_cancelled');
      if(row.state==='prepared')return result('prepared_only');
      unavailable();
    }
    function prepare(input,currentBinding){
      const id=identity(input,currentBinding);
      if(!id)return result('operation_unavailable');
      return transaction(()=>{
        const now=time(),row=read(id.operation);
        if(row)return match(row,id)?classify(row,now):result('operation_unavailable');
        if(now>=id.bound.intent.expiresAt)return result('operation_expired');
        if(id.bound.intent.expiresAt-now>MAX_LIFETIME)return result('operation_unavailable');
        // Replacing a request ID or expiry cannot bypass replay protection.
        if(db.prepare('SELECT 1 FROM infographic_replay WHERE request_key=?').get(id.request))
          return result('operation_unavailable');
        if(db.prepare('SELECT count(*) AS n FROM infographic_replay').get().n>=capacity)
          return result('ledger_full');
        db.prepare("INSERT INTO infographic_replay VALUES(?,?,?,?,?,'prepared',NULL)")
          .run(id.operation,id.chat,id.intent,id.request,id.bound.intent.expiresAt);
        return result('prepared_only');
      });
    }
    function recover(input,currentBinding){
      const id=identity(input,currentBinding);
      if(!id)return result('operation_unavailable');
      try{
        const row=read(id.operation);
        return match(row,id)?classify(row,time()):result('operation_unavailable');
      }catch{unavailable();}
    }
    function change(input,currentBinding,action){
      const id=identity(input,currentBinding);
      if(!id)return result('operation_unavailable');
      return transaction(()=>{
        const row=read(id.operation),now=time();
        if(!match(row,id))return result('operation_unavailable');
        if(now>=row.expires)return result('operation_expired');
        if(action==='reserve'&&row.state==='prepared'){
          const updated=db.prepare("UPDATE infographic_replay SET state='generation_started' WHERE operation_key=? AND state='prepared'").run(id.operation);
          if(updated.changes!==1)unavailable();
          // Durably committed BEFORE the future provider action. A crash or
          // lost response cannot make this request eligible again.
          return result('reservation_recorded',{reservationRecorded:true});
        }
        if(action==='uncertain'&&row.state==='generation_started'){
          db.prepare("UPDATE infographic_replay SET state='generation_uncertain' WHERE operation_key=? AND state='generation_started'").run(id.operation);
          return result('original_generation_status_required');
        }
        if(action==='cancel'&&row.state==='prepared'){
          db.prepare("UPDATE infographic_replay SET state='cancelled' WHERE operation_key=? AND state='prepared'").run(id.operation);
          return result('operation_cancelled');
        }
        return classify(row,now);
      });
    }
    function recordArtifact(input,currentBinding,receipt,bytes){
      const id=identity(input,currentBinding);
      if(!id)return result('operation_unavailable');
      // Validate the exact original file and receipt. Never store bytes,
      // prompt, identity, or a caller-supplied provider-success flag.
      const verified=inspectBoundInfographic({...id.bound,state:'artifact_received'},currentBinding,receipt,bytes,time());
      if(verified.status!=='bound_png_structure_verified')return result(verified.status);
      const receiptKey=mac(['artifact',id.intent,verified.sha256,verified.byteLength]);
      return transaction(()=>{
        const row=read(id.operation),now=time();
        if(!match(row,id))return result('operation_unavailable');
        if(now>=row.expires)return result('operation_expired');
        if(row.state==='artifact_received')return row.receipt_key===receiptKey?
          result('original_artifact_recorded'):result('receipt_unverified');
        if(!['generation_started','generation_uncertain'].includes(row.state))return classify(row,now);
        db.prepare("UPDATE infographic_replay SET state='artifact_received',receipt_key=? WHERE operation_key=? AND state IN ('generation_started','generation_uncertain')").run(receiptKey,id.operation);
        return result('original_artifact_recorded');
      });
    }
    // Deliberately no prune/reset method: an expired row remains a replay
    // tombstone. Capacity exhaustion is fail-closed until an explicit
    // reviewed retention/migration policy is implemented.
    return Object.freeze({prepare,recover,reserve:(i,c)=>change(i,c,'reserve'),
      markUncertain:(i,c)=>change(i,c,'uncertain'),cancel:(i,c)=>change(i,c,'cancel'),recordArtifact,
      close(){try{db.close();}finally{secret.fill(0);}}});
  }catch{
    if(fd!==undefined)try{closeSync(fd);}catch{}
    if(db)try{db.close();}catch{}
    secret?.fill(0);
    unavailable();
  }
}
