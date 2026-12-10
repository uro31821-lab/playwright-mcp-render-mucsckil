/** Read-only menu routing identity; never an approval or authentication grant. */
import {createHash} from 'node:crypto';

const MENU_FAMILIES = new Map([
  ['jh_a2ui_revenue', {prefix:'REV',label:'매출비서 · 기간 선택'}],
  ['jh_a2ui_tropical', {prefix:'TRD',label:'열비서 · 종목 선택'}],
  ['jh_a2ui_ops', {prefix:'OPS',label:'비서관리비서 · 작업 목록'}],
  ['jh_a2ui_choices', {prefix:'CHO',label:'담당 비서 · 선택 목록',domains:{food:'먹비서 · 메뉴 선택',shopping:'쇼핑비서 · 상품 선택',reservation:'예약비서 · 예약 선택'}}],
  ['jh_a2ui_device', {prefix:'DEV',label:'기기 설정 · 선택 목록',domains:{camera:'카비서 · 촬영 설정',audio:'이비서 · 음향 설정'}}],
  ['jh_a2ui_handoff', {prefix:'HOF',label:'비서관리비서 · 업무 이어가기',domains:{station:'JH 스테이션 · 업무 이어가기',pickle:'피클뮤즈 · 업무 이어가기'}}]
]);
export const MENU_REF_PATTERN = /^(?:REV|TRD|OPS|CHO|DEV|HOF)-[A-F0-9]{16}$/;
const digest = /^[a-f0-9]{64}$/;

export function menuScope(name, model, contextBinding) {
  const family=MENU_FAMILIES.get(name);
  if(!family || typeof model?.taskId!=='string' || !model.taskId.length ||
      typeof model.sourceRevision!=='string' || !model.sourceRevision.length ||
      typeof contextBinding!=='string' || !digest.test(contextBinding)) return null;
  const label = family.domains && Object.hasOwn(family.domains,model.domain)
    ? family.domains[model.domain] : family.label;
  const ref=family.prefix+'-'+createHash('sha256')
    .update(JSON.stringify([name,model.taskId,model.sourceRevision,contextBinding]))
    .digest('hex').slice(0,16).toUpperCase();
  return {ref,label};
}

/** A supplied original menu reference must match; older callers may omit it. */
export function menuScopeMatches(name,model,contextBinding,displayedChoice) {
  if(displayedChoice?.menuRef===undefined)return true;
  const scope=menuScope(name,model,contextBinding);
  return scope!==null && displayedChoice.menuRef===scope.ref;
}
