/** Exact chat grammar. Only the authenticated parent supplies source, date,
 * preview approval and bindings. The text cannot authorize a mutation. */
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRpc} from './chatgpt-task-cli.mjs';
import {serveSession} from './ledger-session-cli.mjs';
import {queryLedger,identify,names} from './ledger-chat.mjs';
import {reviewMeals} from './meal-review.mjs';
import {decodeLibraryRead} from '../host-personal-assistant/library-ledger-provider.mjs';
import {applyMealEntry,applyMaintenanceEntry,summarizeMealLedger,summarizeMaintenanceLedger} from '../host-personal-assistant/finance.mjs';
const hash=s=>createHash('sha256').update(s).digest('hex');
const hold=reason=>({status:'review',reason,readOnly:true});
const validDay=d=>/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
function won(s){
  if(!/^(?:0|[1-9]\d{0,8}|[1-9]\d{0,2}(?:,\d{3}){1,2})$/.test(s)) throw Error('AMOUNT');
  return Number(s.replaceAll(',',''));
}
export function parseInput(raw,today){
  if(typeof raw!=='string'||raw.length>160||/[\r\n]/.test(raw))return null;
  const q=raw.normalize('NFC').trim().replace(/ +/g,' ');
  const meal=/^(?:금요일 모임 |금요 모임 )?(오늘|\d{4}-\d{2}-\d{2}) (?:식사비?|점심|식비) ([\d,]+)원(?: 커피(?:값)? ([\d,]+)원)? (기록|정정|수정)(?:해줘)?$/.exec(q);
  const coffee=/^(?:금요일 모임 |금요 모임 )?(오늘|\d{4}-\d{2}-\d{2}) 커피(?:값)? ([\d,]+)원 (기록|정정|수정)(?:해줘)?$/.exec(q);
  const charge=/^(\d{4}-(?:0[1-9]|1[012])) ([가-힣A-Za-z0-9_-]{1,30}) 관리비(?: 부과)? ([\d,]+)원 (기록|정정|수정)(?:해줘)?$/.exec(q);
  try {
    if(charge&&!/입금|납부|송금|테스트|예시|전체|합계/.test(charge[2]))return {mode:'maintenance',period:charge[1],partyRef:charge[2],amount:won(charge[3]),correct:charge[4]!=='기록'};
    const m=meal||coffee;
    if(!m)return null;
    const date=m[1]==='오늘'?today:m[1];
    if(!validDay(date))return null;
    const fields=meal?{mealAmount:won(m[2])}:{coffeeAmount:won(m[2])};
    if(meal&&m[3])fields.coffeeAmount=won(m[3]);
    return {mode:'meal',date,fields,correct:m.at(-1)!=='기록'};
  }catch{return null;}
}
// Read only the checked statement layout. Notes after the basis column
// can contain commas. The input digest pins the entire original table.
export async function historyCheck(rpc,binding){
  if(!binding?.fileId)throw Error('NO_HISTORY');
  const data=await rpc.call('HISTORY_READ',{fileId:binding.fileId});
  const row=data.results?.[0];
  if(data.results?.length!==1||row.library_file_id!==binding.fileId||String(row.version_id)!==binding.version||
    row.has_more!==false||hash(row.content.join('\n'))!==binding.digest)throw Error('HISTORY_CHANGED');
  const lines=row.content.join('\n').split('\n');
  const cells=i=>{
    const matches=lines.filter(l=>l.startsWith(i+','));
    if(matches.length!==1)throw Error('STATEMENT_LAYOUT');
    return matches[0].split(',');
  };
  const record=i=>{
    const [,,count,meals,coffee,total,share]=cells(i);
    if(![count,meals,coffee,total,share].every(x=>/^\d+$/.test(x)))throw Error('STATEMENT_LAYOUT');
    return {count:+count,meals:+meals,coffee:+coffee,total:+total,share:+share};
  };
  const opening={...record(4),end:cells(4)[1].split(' ~ ')[1]};
  const subtotal=record(17), cumulative=record(18);
  if(subtotal.count!==11)throw Error('STATEMENT_LAYOUT');
  const rows=Array.from({length:subtotal.count},(_,j)=>{
    const r=cells(j+5);
    return {...record(j+5),date:r[1].split(' ')[0],
      basis:r[7]==='사용자 직접 입력'?'direct':r[7]==='당시 사진 판독 답'?'indirect':null};
  });
  const review=reviewMeals({sourceRef:'library:'+binding.fileId+':v'+binding.version,
    participants:Number(cells(1)[6]),opening,rows,subtotal,cumulative});
  return {review,rows};
}
export function planEntry(parsed,state,sourceRef){
  const meal=parsed.mode==='meal';
  if(meal)summarizeMealLedger(state,{participants:1});else summarizeMaintenanceLedger(state);
  if(state.events.some(e=>e.sourceRef===sourceRef))return hold('SOURCE_ALREADY_USED');
  const matches=state.entries.filter(e=>meal?e.date===parsed.date:
    e.kind==='charge'&&e.period===parsed.period&&e.partyRef===parsed.partyRef);
  if(matches.length>1)return hold('MULTIPLE_TARGETS');
  const prev=matches[0];
  if(meal&&prev&&prev.cycleId!==state.currentCycleId)return hold('OTHER_CYCLE');
  if(!prev&&parsed.correct)return hold('NO_CORRECTION_TARGET');
  const fields=meal?parsed.fields:{amount:parsed.amount};
  const keys=Object.keys(fields);
  if(prev&&keys.every(k=>prev[k]===fields[k]))return hold('SAME_VALUE');
  if(prev&&!parsed.correct&&keys.some(k=>prev[k]!==null&&prev[k]!==fields[k]))return hold('CORRECTION_REQUIRED');
  const token=hash(sourceRef);
  const entry={sourceRef,eventId:'chat-'+token,entryId:prev?.id??'row-'+token,
    expectedRevision:state.revision,...fields,...(meal?
    {operation:parsed.correct?'correct':'record',cycleId:state.currentCycleId??'cycle-'+token,date:parsed.date}:
    {operation:prev?'correct_charge':'record_charge',partyRef:parsed.partyRef,period:parsed.period})};
  const next=(meal?applyMealEntry:applyMaintenanceEntry)(state,entry).state;
  const row=next.entries.find(e=>e.id===entry.entryId);
  const values=r=>meal?{date:r.date,mealAmount:r.mealAmount,coffeeAmount:r.coffeeAmount}:
    {period:r.period,partyRef:r.partyRef,amount:r.amount};
  return {entry,before:prev?values(prev):null,after:values(row)};
}
export async function routeInput(rpc,bindings,ctx,text){
  if(ctx.intent!=='personal')return hold('NOT_PERSONAL');
  const lookup=identify(text);
  if(lookup)return queryLedger(rpc,bindings,{text});
  if(typeof text==='string'&&/^금요일 모임 (과거 검산|이전 내역|검산표) 보여줘$/.test(text)){
    const {review:{sourceRef,...history}}=await historyCheck(rpc,bindings.history);
    return {status:'history',readOnly:true,history};
  }
  const p=parseInput(text,ctx.todayKst);
  if(!p)return {status:'unmatched',readOnly:true};
  const {mode}=p,ledger=bindings[mode];
  if(ledger?.name!==names[mode]||ledger.ownerScope!=='personal-jh'||!ctx.sourceRef||
    !['preview','persist'].includes(ctx.action))return hold('SCOPE');
  if(mode==='meal'){
    if(new Date(p.date).getUTCDay()!==5&&!/^금(?:요일|요) 모임 /.test(text.trim()))
      return hold('CONFIRM_MEAL_GROUP');
    const {review:h,rows}=await historyCheck(rpc,bindings.history);
    if(p.date<=h.through){
      const past=rows.find(r=>r.date===p.date);
      return {...hold('HISTORICAL_PERIOD'),date:p.date,previous:past?
        {mealAmount:past.meals,coffeeAmount:past.coffee,basis:past.basis}:null};
    }
  }
  const response=await rpc.call('LEDGER_READ',{read:[{ref_id:ledger.libraryFileId,mode:'full'}]});
  const snap=decodeLibraryRead(response,{...ledger,mode});
  if(!snap.complete)return hold('INCOMPLETE');
  const plan=planEntry(p,snap.state,ctx.sourceRef);
  if(!plan.entry)return plan;
  const context={threadRef:ctx.threadRef,taskId:ctx.taskId,sourceRef:ctx.sourceRef,mode,
    expectedStoreVersion:snap.storeVersion,entry:plan.entry};
  const fingerprint=hash(JSON.stringify([text,context,ledger,bindings.guardFileId,plan.before,plan.after]));
  if(ctx.action==='persist'&&(ctx.allowLedgerWrite!==true||ctx.approvedFingerprint!==fingerprint))
    return hold('PREVIEW_CHANGED');
  const result=await serveSession(rpc,bindings,{...context,workspaceDirectory:ctx.workspaceDirectory,
    action:ctx.action,allowLedgerWrite:ctx.action==='persist'});
  if(result.status==='proposed'&&result.storeVersion!==snap.storeVersion)return hold('PREVIEW_CHANGED');
  return {status:result.status,code:result.code,mode,before:plan.before,after:plan.after,
    readOnly:ctx.action==='preview',writeVerified:result.writeVerified===true,
    ...(result.status==='proposed'?{hostOnly:{fingerprint,context}}:{})};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const rpc=createRpc(process.stdin,process.stdout);
  try{
    const [b,path,c,scope]=process.argv.slice(2);
    if(b!=='--bindings'||c!=='--host-context'||!isAbsolute(path)||!isAbsolute(scope))throw Error('CONFIG');
    const load=async p=>JSON.parse(await readFile(p,'utf8'));
    const req=await rpc.receive();
    if(Object.keys(req).length!==1||typeof req.text!=='string')throw Error('TEXT_ONLY');
    rpc.sendResult(await routeInput(rpc,await load(path),await load(scope),req.text));
  }catch{rpc.sendResult(hold('VERIFY_ORIGINAL'));}
  finally{rpc.close();}
}
