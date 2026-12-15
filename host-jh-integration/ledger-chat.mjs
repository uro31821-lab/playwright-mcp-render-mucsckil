/** Deliberately read-only. The authenticated parent owns the two file bindings.
 * Never accept a mode, a filename or a write operation from chat. */
import { fileURLToPath } from 'node:url';
import { runLedger } from './ledger-cli.mjs';
import { createRpc } from './chatgpt-task-cli.mjs';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

export const names = Object.freeze({
  meal: 'JH_Personal_Meals_v1.json',
  maintenance: 'JH_Personal_Maintenance_v1.json'
});
export function identify(text) {
  if (typeof text !== 'string' || text.length > 120) return null;
  const q = text.normalize('NFC').replace(/\s+/gu,'').replace(/[?!.]+$/u,'');
  const match = /^(금요일모임|금요모임|식비|식사비|식사커피|관리비)(?:정산|장부|원장)?(?:현황|내역|합계|총액|얼마|얼마야|조회|확인|보여줘|알려줘|어떻게됐어)(?:해줘|보여줘|알려줘|해|요)?$/u.exec(q);
  return match ? match[1] === '관리비' ? 'maintenance' : 'meal' : null;
}
const won = n => n.toLocaleString('ko-KR')+'원';
export function present(mode, data) {
  const empty = mode === 'meal' ? !data.rows.length : !data.length;
  if (empty) return ['현재 원장에 조회할 내역이 없습니다. 이전 정산 내역과 잔액은 별도 확인이 필요합니다.'];
  if (mode === 'maintenance') return data.map(row => {
    const charge = row.charged === null ? '부과액 미확인' : '부과 '+won(row.charged);
    const paid = row.paymentEvidence === 'no_payment_report' ? '납부 여부 미확인' :
      '신고 납부액 '+won(row.paid)+(row.balance === null ? '' : row.balance < 0 ?
        ' · 초과액 '+won(-row.balance) : ' · 기록상 잔액 '+won(row.balance));
    return [row.period,row.partyRef,charge,paid].join(' · ');
  });
  if (!data.complete) return ['확인된 소계 '+won(data.knownSubtotal)+' · 미확인 '+data.missing.length+'개 항목 · 최종 합계 보류'];
  const split = data.perPerson;
  return [data.rows.length+'건 · 합계 '+won(data.total),
    data.participants+'인 기준 1인당 '+won(split.wholeWonPerPerson)+(split.remainderWon ? ' · 남은 금액 '+won(split.remainderWon) : '')];
}
export async function queryLedger(rpc, bindings, request) {
  const mode = identify(request?.text);
  if (!mode || Object.keys(request).length !== 1) return {status:'unmatched',readOnly:true};
  const ledger = bindings?.[mode];
  if (!ledger?.libraryFileId || ledger.name !== names[mode] || ledger.ownerScope !== 'personal-jh' ||
      !ledger.ledgerId || !ledger.providerId || ledger.libraryFileId === bindings[mode==='meal'?'maintenance':'meal']?.libraryFileId)
    throw Object.assign(new Error('BINDING_REQUIRED'),{code:'BINDING_REQUIRED'});
  const result = await runLedger({call(op,args){
    if (op !== 'LEDGER_READ' || args.fileId !== ledger.libraryFileId) throw new Error('READ_ONLY');
    return rpc.call(op,args);
  }},{mode,ledger,participants:bindings.participants,trusted:{
    ownerScope:ledger.ownerScope,ledgerBindings:{[mode]:ledger},allowLedgerWrite:false
  }},{mode,action:'summary'});
  return {status:'ready',readOnly:true,mode,storeVersion:result.storeVersion,revision:result.revision,
    title:mode==='meal'?'금요일 모임 · 현재 회차':'관리비 · 전체 기록',lines:present(mode,result.summary)};
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rpc=createRpc(process.stdin,process.stdout);
  try {
    if(process.argv[2]!=='--host-config'||!isAbsolute(process.argv[3])) throw new Error('CONFIG_REQUIRED');
    const bindings=JSON.parse(await readFile(process.argv[3],'utf8'));
    rpc.sendResult(await queryLedger(rpc,bindings,await rpc.receive()));
  } catch(e) {rpc.sendResult({status:'blocked',readOnly:true,code:e.code??'READ_FAILED'});}
  finally {rpc.close();}
}
