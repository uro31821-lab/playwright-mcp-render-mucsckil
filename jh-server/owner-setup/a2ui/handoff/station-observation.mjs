import {
  ADAPTER, CLOCK_SKEW_MS, MAX_RESULT_BYTES, plainObject, normalizeCheckoutResult,
  workerInfo, receiptOutcomeForState, safeReasons
} from '../../station-checkout/contract.mjs';
import {normalizeReceiverHealth} from '../../station-web/health.mjs';
import {phoneReasons} from '../../station-web/phone-contract.mjs';
import {checkoutDraftForUrl, matchesCheckoutDraft} from '../../station-checkout/selection.mjs';

// This adapter reads the original owner/chat-scoped queue. It never opens a
// phone channel, enqueues an action or fetches a merchant transaction. The
// existing status getter may perform its ordinary expiry maintenance.
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const HEX = /^[a-f0-9]{64}$/u;
const JOB_STATES = ['queued', 'claimed', 'completed', 'needs_user', 'failed', 'outcome_unknown', 'expired', 'cancelled', 'result_expired'];
const HEALTH_STATES = ['ready', 'worker_not_connected', 'worker_paused', 'worker_reconnecting', 'worker_starting', 'worker_stopping', 'worker_probed'];
const PHONE_STATES = ['returned', 'outcome_unknown', 'working', 'ready', 'needs_user', 'ready_for_payment', 'user_control', 'closed', ...JOB_STATES];
const UNCERTAIN_STATES = ['queued', 'claimed', 'failed', 'outcome_unknown', 'expired', 'cancelled', 'result_expired'];
const SOURCE_REF = 'jh_station_checkout_status';
const exact = (value, required, optional = []) => plainObject(value) &&
  required.every(key => Object.hasOwn(value, key)) && Reflect.ownKeys(value).every(key =>
    typeof key === 'string' && (required.includes(key) || optional.includes(key)) &&
    Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'));
const line = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max &&
  value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);
const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
const sameWorker = (a, b) => !!a && !!b && ['workerId', 'hostname', 'adapter'].every(key => a[key] === b[key]);
const iso = value => timestamp(value) ? new Date(value).toISOString() : null;
const fail = code => {throw Object.assign(new Error(code), {code});};
const invalid = () => fail('A2UI_HANDOFF_STATION_INVALID_SOURCE');
const field = (label, value) => ({label, value});
const originalSources = result => result?.url ? [{ref: result.url, label: result.title || '원래 주문 준비 페이지'}] : [];

function checkAccess(raw) {
  if (raw?.status === 'owner_authorization_required') fail('A2UI_HANDOFF_STATION_AUTH_REQUIRED');
  if (raw?.status === 'chat_session_required') fail('A2UI_HANDOFF_STATION_CHAT_REQUIRED');
  if (['job_unavailable', 'service_unavailable'].includes(raw?.status)) fail('A2UI_HANDOFF_STATION_SOURCE_UNAVAILABLE');
}

function normalizeJob(raw, requestedJobId, now) {
  checkAccess(raw);
  if (!exact(raw, ['status', 'jobId', 'taskDigest'], ['worker', 'reason', 'result', 'outcome', 'phoneContinuationJobId']) ||
      !JOB_STATES.includes(raw.status) || raw.jobId !== requestedJobId || !HEX.test(raw.taskDigest) ||
      (Object.hasOwn(raw, 'phoneContinuationJobId') && !UUID.test(raw.phoneContinuationJobId)) ||
      (Object.hasOwn(raw, 'reason') && !safeReasons.includes(raw.reason))) invalid();
  const job = {status: raw.status, jobId: raw.jobId, taskDigest: raw.taskDigest};
  if (raw.phoneContinuationJobId) job.phoneContinuationJobId = raw.phoneContinuationJobId;
  if (raw.status === 'result_expired') {
    if (!['completed', 'needs_user', 'failed', 'outcome_unknown', 'expired', 'cancelled'].includes(raw.outcome) ||
        ['worker', 'reason', 'result'].some(key => Object.hasOwn(raw, key))) invalid();
    return {...job, outcome: raw.outcome};
  }
  if (Object.hasOwn(raw, 'outcome')) invalid();
  if (Object.hasOwn(raw, 'worker')) {
    const worker = workerInfo(raw.worker);
    if (!worker) invalid();
    job.worker = worker;
  }
  if (raw.reason) job.reason = raw.reason;
  if (Object.hasOwn(raw, 'result')) {
    if (!plainObject(raw.result) || !Object.hasOwn(raw.result, 'execution') || !job.worker) invalid();
    const {execution, ...body} = raw.result;
    const result = normalizeCheckoutResult(body);
    if (!result || receiptOutcomeForState(result.state) !== job.status ||
        !exact(execution, ['workerId', 'hostname', 'adapter', 'startedAt', 'finishedAt']) ||
        execution.adapter !== ADAPTER || !sameWorker(execution, job.worker) ||
        !timestamp(execution.startedAt) || !timestamp(execution.finishedAt) ||
        execution.startedAt > execution.finishedAt || execution.finishedAt > now + CLOCK_SKEW_MS ||
        Buffer.byteLength(JSON.stringify(raw.result), 'utf8') > MAX_RESULT_BYTES ||
        (job.reason && result.reason && job.reason !== result.reason)) invalid();
    job.result = {...result, execution: {...job.worker, startedAt: execution.startedAt, finishedAt: execution.finishedAt}};
  } else if (job.status === 'completed') invalid();
  return job;
}

function normalizeHealth(raw, now) {
  checkAccess(raw);
  if (!exact(raw, ['status', 'phoneControl', 'checkoutProfiles'], ['worker', 'lastSeenAt', 'health', 'heartbeatAgeMs']) ||
      !HEALTH_STATES.includes(raw.status)) invalid();
  const result = {status: raw.status};
  if (Object.hasOwn(raw, 'worker')) {
    result.worker = workerInfo(raw.worker);
    if (!result.worker) invalid();
  }
  if (Object.hasOwn(raw, 'lastSeenAt')) {
    if (!timestamp(raw.lastSeenAt) || raw.lastSeenAt > now + CLOCK_SKEW_MS) invalid();
    result.lastSeenAt = raw.lastSeenAt;
  }
  if (Object.hasOwn(raw, 'heartbeatAgeMs') && (!Number.isSafeInteger(raw.heartbeatAgeMs) || raw.heartbeatAgeMs < 0)) invalid();
  if (Object.hasOwn(raw, 'health') && !normalizeReceiverHealth(raw.health)) invalid();
  if (raw.status === 'ready' && (!result.worker || result.lastSeenAt == null)) invalid();
  const phone = raw.phoneControl;
  if (phone?.status === 'receiver_update_required' && exact(phone, ['status'])) {
    result.phoneControl = {status: phone.status};
  } else if (phone?.status === 'ready' && exact(phone, ['status', 'observedAt', 'worker']) &&
      timestamp(phone.observedAt) && phone.observedAt <= now + CLOCK_SKEW_MS && workerInfo(phone.worker)) {
    result.phoneControl = {status: 'ready', observedAt: phone.observedAt, worker: workerInfo(phone.worker)};
  } else invalid();
  const profiles = raw.checkoutProfiles;
  if (!exact(profiles, ['status', 'profiles'], ['observedAt']) ||
      !['configured', 'not_configured', 'unavailable'].includes(profiles.status) ||
      !Array.isArray(profiles.profiles) || profiles.profiles.length > 50 ||
      (profiles.status === 'configured') !== (profiles.profiles.length > 0) ||
      (profiles.status !== 'unavailable' && !timestamp(profiles.observedAt)) ||
      (Object.hasOwn(profiles, 'observedAt') && (!timestamp(profiles.observedAt) || profiles.observedAt > now + CLOCK_SKEW_MS))) invalid();
  const seen = new Set();
  result.checkoutProfiles = {status: profiles.status, profiles: profiles.profiles.map(profile => {
    if (!exact(profile, ['merchantId', 'reviewRevision', 'entryCount'], ['profileDigest']) ||
        typeof profile.merchantId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,79}$/u.test(profile.merchantId) ||
        seen.has(profile.merchantId) || !line(profile.reviewRevision, 160) ||
        !Number.isSafeInteger(profile.entryCount) || profile.entryCount < 1 || profile.entryCount > 51 ||
        (Object.hasOwn(profile, 'profileDigest') && !HEX.test(profile.profileDigest))) invalid();
    seen.add(profile.merchantId);
    return {...profile};
  }).sort((a, b) => a.merchantId.localeCompare(b.merchantId))};
  return result;
}

const PREPARATION = Object.freeze({
  active: '준비 진행 중', needs_user: '사용자 확인 필요', manual_payment: '직접 확인 단계',
  selection_mismatch: '선택 내용 불일치', review_changed: '조건 변경',
  review_required: '휴대폰에서 배송·할인·총액 확인 필요',
  delivery_unavailable: '배송 불가', delivery_unverified: '배송 조건 미확인', amount_mismatch: '금액 불일치',
  owner_options: '사용자 옵션 선택 필요', checking_options: '옵션 확인 중',
  options_confirmed: '옵션 확인됨', options_blocked: '옵션 확인 불가',
  stopped: '준비 중단', no_safe_step: '추가 확인 필요'
});
const reviewProblems = ['review_changed', 'selection_mismatch', 'delivery_unavailable', 'delivery_unverified', 'amount_mismatch'];
const heldSteps = ['active', 'stopped', 'no_safe_step', 'checking_options', 'options_blocked'];
function validateDraftState(raw) {
  if (!Object.hasOwn(raw, 'draft')) {
    if (Object.hasOwn(raw, 'canPrepare') || Object.hasOwn(raw, 'preparation')) invalid();
    return;
  }
  const {draft, canPrepare, preparation} = raw;
  if (!exact(draft, ['merchantId', 'url', 'product', 'modelCode', 'color', 'quantity', 'currency', 'state']) ||
      typeof canPrepare !== 'boolean' || (Object.hasOwn(raw, 'preparation') &&
        (typeof preparation !== 'string' || !Object.hasOwn(PREPARATION, preparation))) ||
      (canPrepare && ((preparation && preparation !== 'options_confirmed') ||
        raw.status !== 'ready' || raw.jobStatus !== 'completed'))) invalid();
  const choice = checkoutDraftForUrl(draft.url);
  if (!choice || !Object.entries(choice).every(([key, value]) => draft[key] === value)) invalid();
}
function draftNeedsReview(phone, job) {
  if (!phone?.draft) return false;
  if (reviewProblems.includes(phone.preparation)) return true;
  if (job.result && job.result.merchantId !== phone.draft.merchantId) return true;
  if (['ready_for_payment', 'user_control'].includes(job.result?.state)) {
    if (heldSteps.includes(phone.preparation)) return false;
    const expected = job.result.state === 'user_control' ? 'manual_payment' : 'review_required';
    return phone.preparation !== expected || !matchesCheckoutDraft(phone.draft, job.result.summary);
  }
  return ['manual_payment', 'review_required'].includes(phone.preparation);
}
function normalizePhone(raw, requestedChannelId, jobs, now) {
  checkAccess(raw);
  if (exact(raw, ['status', 'reason']) && raw.status === 'unavailable' && phoneReasons.includes(raw.reason))
    return {status: 'unavailable', reason: raw.reason};
  if (!exact(raw, ['status', 'channelId', 'jobId', 'jobStatus', 'expiresAt'], ['reason', 'draft', 'canPrepare', 'preparation']) ||
      !PHONE_STATES.includes(raw.status) || raw.channelId !== requestedChannelId ||
      !JOB_STATES.includes(raw.jobStatus) || !timestamp(raw.expiresAt) ||
      (Object.hasOwn(raw, 'reason') && !phoneReasons.includes(raw.reason))) invalid();
  validateDraftState(raw);
  const job = jobs.find(item => item.jobId === raw.jobId);
  if (!job || job.status !== raw.jobStatus) fail('A2UI_HANDOFF_STATION_CHANNEL_MISMATCH');
  const phone = {...raw};
  if (phone.expiresAt <= now) return {status: 'unavailable', reason: 'phone_expired'};
  if (raw.status === 'returned' && (job.status !== 'completed' || !['ready', 'ready_for_payment'].includes(job.result?.state))) invalid();
  if (!['returned', 'outcome_unknown', 'working'].includes(raw.status) && raw.status !== (job.result?.state ?? job.status)) invalid();
  return phone;
}

function jobPresentation(job) {
  const state = job.result?.state;
  if (job.status === 'result_expired') return ['expired', '원 결과 상세 보존 기간 경과', '남아 있는 원 작업 상태만 확인했습니다. 보존 기간 경과를 성공이나 취소로 바꾸지 않습니다.'];
  if (job.status === 'outcome_unknown') return ['unconfirmed', '실행 결과 미확인', '원 작업의 결과가 불명확합니다. 원 기록과 판매처 결과를 확인하기 전에는 같은 주문이나 결제를 반복하지 않습니다.'];
  if (job.status === 'failed') return ['failed', '원 작업 실패 기록', 'PC 작업 실패가 기록되어 있습니다. 이미 발생한 외부 효과가 없었다는 뜻은 아니며, 원 결과를 먼저 확인합니다.'];
  if (['expired', 'cancelled'].includes(job.status)) return [job.status === 'expired' ? 'expired' : 'closed',
    job.status === 'expired' ? '원 작업 대기 기한 경과' : '원 작업 대기 취소', 'Station 작업 상태입니다. 판매처 주문 취소·결제 취소·환급의 증거는 아닙니다.'];
  if (['queued', 'claimed'].includes(job.status)) return ['pending', job.status === 'queued' ? '원 작업 접수' : 'PC 작업 처리 중',
    '현재 조회한 원 작업 기록의 단계입니다. 이 화면이 판매처 거래 조회나 새 실행을 시작한 것은 아닙니다.'];
  if (job.reason === 'checkout_review_changed' || job.result?.reason === 'checkout_review_changed') return ['waiting_user', '주문 내용 또는 금액 변경',
    '같은 주문창의 새 총액과 선택 조건을 다시 확인해야 합니다. 이전 확인으로 결제를 진행할 권한은 없습니다.'];
  if (state === 'user_control') return ['waiting_user', '사용자 직접 조작 단계', '원 실행기가 사용자 제어로 넘긴 기록입니다. 실제 결제 결과는 별도로 확인해야 합니다.'];
  if (state === 'ready_for_payment') return ['waiting_user', '결제 내용 확인 단계', '원 화면의 총액과 최종 버튼을 관찰한 기록입니다. 결제 준비 단계이며 구매 완료 기록은 아닙니다.'];
  if (state === 'closed') return ['closed', 'Station 작업창 닫힘', '작업창이 닫혔다는 기록입니다. 판매처 주문 취소·환급 여부는 별도 원본으로 확인합니다.'];
  if (job.status === 'needs_user') return ['waiting_user', job.result?.handoff?.reason === 'authentication' ? '사용자 인증 대기' :
    job.result?.handoff?.reason === 'challenge' ? '사용자 보안 확인 대기' : '사용자 확인 필요',
    '원 작업에서 사용자 확인이 필요합니다. 인증·입력은 기존 해당 작업의 사용자 전용 경로에서 처리합니다.'];
  return ['ready', '주문 준비 기록 확인', '원 PC 단계의 준비 결과입니다. 현재 판매처 결과를 재조회하거나 거래 완료를 확인한 상태는 아닙니다.'];
}

/** Review scope and historical approval subject from the normalized receipt.
 * Never collect input values or prepare a final payment/approval operation. */
function stationReviewFields(job,{open,uncertain,changed,showTerms}) {
  const result=job.result,summary=result?.summary,reason=result?.handoff?.reason;
  const directCheck=uncertain?'현재 단계 미확인 · 기존 원 결과 확인 우선':
    changed?'변경된 주문 내용·금액·선택 조건의 재검토':
    reason==='authentication'?'원 서비스 로그인·본인인증을 사용자가 직접 확인':
    reason==='challenge'?'원 서비스 보안 확인을 사용자가 직접 수행':
    ['ready_for_payment','user_control'].includes(result?.state)?'최신 주문 조건·총액·최종 결제를 원 서비스 화면에서 직접 확인':
    result?.state==='ready'?'원 작업창의 옵션·필수 입력 항목 확인':
    result?.state==='needs_user'?'원 작업창의 사용자 확인 항목 확인':'원 작업 기록과 현재 상태 대조';
  const fields=[
    field('이번 선택의 범위',open?'기존 사용자 작업창 연결 준비만':'같은 업무의 원 기록 조회만 준비'),
    field('승인·외부 실행', '인증·결제·예약 확정 또는 외부 실행 승인이 아님'),
    field('원 기록 단계',jobPresentation(job)[1]),
    field('다음 확인',directCheck)
  ];
  if(!showTerms)return fields;
  fields.push(field('입력·승인 위치','해당 서비스의 사용자 전용 화면 · 비밀번호·OTP·카드정보는 대화에 입력하지 않음'),
    field('원 결과 기록 시각',result?iso(result.execution.finishedAt):null),
    field('원 기록 판매처',summary?.merchant??null),
    field('원 기록 상품·업무',summary?.purpose??null),
    field('원 기록 총액',summary?`${summary.amount.toLocaleString('ko-KR')}원 (KRW)`:null),
    field('관찰된 최종 버튼',result?.finalControl?result.finalControl.label+' · 사용자 직접 조작 전용':null));
  const conditions=summary?.selectedOptions??[];
  const available=20-fields.length;
  const shown=conditions.length>available?available-1:available;
  conditions.slice(0,shown).forEach((value,i)=>fields.push(field('원 선택 조건 '+(i+1),value)));
  if(conditions.length>shown)fields.push(field('추가 원 선택 조건',`${conditions.length-shown}개 · 전체 조건은 원 작업창에서 확인`));
  return fields;
}

function jobRecord(job, index, checkedAt) {
  const [state, statusLabel, initialDetail] = jobPresentation(job), result = job.result;
  const fields = [], sources = originalSources(result);
  let detail = initialDetail;
  if (result) {
    fields.push(field('기록 제목', result.title || null));
    if (result.summary) {
      const summary = result.summary;
      fields.push(field('판매처', summary.merchant), field('상품·업무', summary.purpose),
        field('원 기록 총액', `${summary.amount.toLocaleString('ko-KR')}원 (KRW)`));
      const shown = summary.selectedOptions.slice(0, 20 - fields.length);
      shown.forEach((value, i) => fields.push(field(`선택 조건 ${i + 1}`, value)));
      if (shown.length < summary.selectedOptions.length)
        detail += ` 표시 한도로 선택 조건 ${summary.selectedOptions.length - shown.length}개를 생략했습니다. 전체 조건은 같은 원 작업창에서 확인합니다.`;
    }
    if (result.controls.length) detail += ` 원 기록의 조작 항목 ${result.controls.length}개는 기존 작업창에서 확인합니다.`;
  }
  return {id: `station-record-${index}`, label: index === 0 ? '원 작업 기록' : `후속 작업 기록 ${index}`,
    state, statusLabel, detail, recordedAt: result ? iso(result.execution.finishedAt) : null, checkedAt, fields, sources};
}

/** The caller supplies only locators; every observed state comes from the
 * original Station service, with its own owner/chat authorization unchanged. */
export async function projectStationHandoff(request, {service, session, metadata, now: startedAt,
  clock = startedAt === undefined ? Date.now : () => startedAt} = {}) {
  const now = startedAt === undefined ? clock() : startedAt;
  if (!exact(request, ['domain', 'jobId'], ['channelId']) || request.domain !== 'station' ||
      !UUID.test(request.jobId) || (request.channelId != null && !HEX.test(request.channelId)) || !timestamp(now))
    fail('A2UI_HANDOFF_STATION_INVALID_REQUEST');
  const checkout = service?.checkout;
  if (!checkout || typeof checkout.status !== 'function' || typeof session !== 'function')
    fail('A2UI_HANDOFF_STATION_UNAVAILABLE');
  const call = async (method, args) => {
    try {return await checkout[method](args, session, metadata);}
    catch {fail('A2UI_HANDOFF_STATION_UNAVAILABLE');}
  };
  // After a complete, authorized original job read, a supplemental connection
  // outage may hide current progress but must not erase its historical receipt.
  // Explicit access denial, malformed data and unexpected exceptions still fail.
  const supplemental = async (method,args) => {
    if (typeof checkout[method] !== 'function') return {missing:true};
    let raw;
    try {raw=await checkout[method](args,session,metadata);}
    catch (error) {
      if (['ETIMEDOUT','ECONNRESET','ECONNREFUSED','EPIPE','EHOSTUNREACH','ENETUNREACH',
        'UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT'].includes(error?.code)) return {missing:true};
      fail('A2UI_HANDOFF_STATION_UNAVAILABLE');
    }
    if (exact(raw,['status']) && raw.status==='service_unavailable') return {missing:true};
    return {missing:false,raw};
  };
  const jobs = [], visited = new Set();
  let next = request.jobId, sourceSession = null, sourceMerchant = null, sourceWorker = null;
  while (next) {
    if (visited.has(next) || jobs.length >= 8) fail('A2UI_HANDOFF_STATION_CONTINUATION_INVALID');
    visited.add(next);
    const job = normalizeJob(await call('status', {jobId: next}), next, now);
    if (job.worker) {
      if (sourceWorker && !sameWorker(sourceWorker, job.worker)) fail('A2UI_HANDOFF_STATION_CONTINUATION_INVALID');
      sourceWorker = job.worker;
    }
    if (job.result) {
      if (sourceSession && sourceSession !== job.result.sessionId) fail('A2UI_HANDOFF_STATION_CONTINUATION_INVALID');
      if (sourceMerchant && job.result.merchantId && sourceMerchant !== job.result.merchantId) fail('A2UI_HANDOFF_STATION_CONTINUATION_INVALID');
      sourceSession = job.result.sessionId;
      sourceMerchant = job.result.merchantId || sourceMerchant;
    }
    jobs.push(job);
    next = job.phoneContinuationJobId;
  }
  const phoneRead = request.channelId ? await supplemental('phone',{operation:'status',channelId:request.channelId}) : null;
  const phoneMissing = phoneRead?.missing === true;
  let phone = phoneRead && !phoneMissing ? normalizePhone(phoneRead.raw,request.channelId,jobs,now) : null;
  const healthRead = await supplemental('health',{});
  const healthMissing = healthRead.missing;
  const health = healthMissing ? null : normalizeHealth(healthRead.raw,now);
  // A live channel may expire while the final receiver read is pending.
  // Preserve the original status action, but retire the phone resolution.
  if (phone?.expiresAt !== undefined) {
    const finishedAt = clock();
    if (!timestamp(finishedAt)) invalid();
    if (phone.expiresAt <= finishedAt) phone = {status: 'unavailable', reason: 'phone_expired'};
  }
  const latest = jobs.at(-1), checkedAt = iso(now), records = jobs.map((job, i) => jobRecord(job, i, checkedAt));
  const draftChanged = draftNeedsReview(phone, latest);
  const changed = draftChanged || latest.reason === 'checkout_review_changed' || latest.result?.reason === 'checkout_review_changed';
  const phoneUncertain = phone && (['unavailable', 'outcome_unknown', 'working', ...UNCERTAIN_STATES].includes(phone.status) ||
    phone.jobId !== latest.jobId || draftChanged || heldSteps.includes(phone.preparation));
  const progressGap = healthMissing || phoneMissing || health?.status !== 'ready' || phone?.status === 'unavailable';
  const uncertain = UNCERTAIN_STATES.includes(latest.status) || !latest.result || !!phoneUncertain || progressGap;
  if (progressGap) {
    // A prior receipt is historical, not evidence of the current execution
    // stage. Queue states without a receipt have no confirmed result time.
    const lastReceipt = [...jobs].reverse().find(job=>job.result);
    const missing = [];
    if (healthMissing || health?.status !== 'ready') missing.push('실행기 연결');
    if (phoneMissing || phone?.status === 'unavailable') missing.push('휴대폰 채널');
    records.unshift({id:'station-progress-gap',label:'현재 진행 상황',state:'unconfirmed',
      statusLabel:'현재 단계 미확인',
      detail:'현재 '+missing.join('·')+' 응답이 확인되지 않았습니다. 아래 원 작업 기록은 확인된 당시 기록이며 현재 진행이나 거래 완료를 뜻하지 않습니다. 원 결과 확인 전 재전송·재결제하지 않습니다.',
      recordedAt:lastReceipt ? iso(lastReceipt.result.execution.finishedAt) : null,checkedAt,
      fields:[field('마지막 실행기 결과 기록',lastReceipt ? jobPresentation(lastReceipt)[1] : null),
        field('마지막 결과 기록 시각',lastReceipt ? iso(lastReceipt.result.execution.finishedAt) : null)],sources:originalSources(lastReceipt?.result)});
  }
  const userRequired = ['ready', 'needs_user', 'ready_for_payment', 'user_control'].includes(latest.result?.state);
  if (phone) {
    const returned = phone.status === 'returned', closed = phone.status === 'closed';
    const fields = [field('채널 기한', iso(phone.expiresAt))];
    if (phone.draft) {
      const label = draftChanged && !reviewProblems.includes(phone.preparation) ? '선택과 원기록 대조 필요' :
        PREPARATION[phone.preparation] ?? (phone.canPrepare ? '준비 전' : '상태 확인 필요');
      fields.push(field('원래 선택', [phone.draft.product, phone.draft.color, phone.draft.quantity + '개'].join(' · ')),
        field('모델', phone.draft.modelCode), field('준비 상태', label));
    }
    records.push({id: 'station-phone', label: '기존 휴대폰 채널', state: returned ? 'completed_record' : closed ? 'closed' : phoneUncertain ? 'unconfirmed' : 'waiting_user',
      statusLabel: returned ? '같은 작업으로 복귀' : closed ? '기존 작업창 닫힘' :
        reviewProblems.includes(phone.preparation) ? PREPARATION[phone.preparation] :
        phoneUncertain ? '휴대폰 진행 확인 필요' : PREPARATION[phone.preparation] ?? '기존 사용자 작업 단계',
      detail: returned ? '같은 업무로 돌아온 기록입니다. 구매·결제 성공을 뜻하지 않습니다.' :
        '기존 채널의 상태만 읽었습니다. 이 화면은 인증이나 결제를 실행하지 않으며 비공개 화면·입력을 받지 않습니다.',
      recordedAt: null, checkedAt, fields, sources: []});
  }
  if (phoneMissing) records.push({id:'station-phone',label:'기존 휴대폰 채널',state:'unconfirmed',
    statusLabel:'휴대폰 응답 미확인',detail:'현재 채널 상태를 확인할 수 없습니다. 기존 작업 기록을 유지하며 새 채널을 열지 않습니다.',
    recordedAt:null,checkedAt,fields:[],sources:[]});
  const receiverReady = health?.status === 'ready' && health.phoneControl.status === 'ready' &&
    sameWorker(health.worker, latest.worker) && sameWorker(health.worker, health.phoneControl.worker);
  records.push({id: 'station-receiver', label: '원 실행기 연결', state: receiverReady ? 'ready' : 'unconfirmed',
    statusLabel: receiverReady ? '휴대폰 채널 수신 준비 확인' : healthMissing ? '원 실행기 응답 미확인' : '휴대폰 연결 준비 미확인',
    detail: '수신기 준비 상태와 개별 주문·인증·결제 결과는 별도로 확인합니다. 기존 작업 기록만 조회했으며 판매처 결과를 새로 조회하지 않았습니다.',
    recordedAt: iso(health?.lastSeenAt), checkedAt,
    fields: [field('검토된 사이트 설정', healthMissing || health.checkoutProfiles.status === 'unavailable' ? '현재 확인 불가' : `${health.checkoutProfiles.profiles.length}개`)], sources: []});
  const canPrepareUserSurface = !uncertain && !changed && userRequired && receiverReady && !['returned', 'closed'].includes(phone?.status);
  const actions = [{id: 'inspect-record', label: changed ? '변경된 주문 내용 다시 확인' : '같은 작업 기록 다시 확인',
    intent: changed ? 'review_changed_terms' : 'inspect_result',
    detail: changed ? '같은 주문창의 새 조건을 검토합니다. 원 작업 기록 조회만 준비하며, 이전 확인이나 결제 권한을 넘기지 않습니다.' :
      '기존 작업 상태 조회를 준비합니다. 판매처 거래 조회·새 주문·재결제를 시작하지 않습니다.',
    fields: stationReviewFields(latest,{open:false,uncertain,changed,showTerms:!canPrepareUserSurface}), sources: originalSources(latest.result),
    resolution: {kind: 'station_status', tool: 'jh_station_checkout_status', arguments: {jobId: latest.jobId}}}];
  if (canPrepareUserSurface) {
    actions.push({id: 'open-user-surface', label: '같은 작업의 휴대폰 창으로 이어가기', intent: 'open_user_surface',
      detail: '기존 사용자 작업창 연결 요청만 준비합니다. 실제 연결은 원 도구가 다시 대조하며, 인증과 최종 결제는 사용자가 해당 화면에서 직접 처리합니다.',
      fields: stationReviewFields(latest,{open:true,uncertain,changed,showTerms:true}), sources: originalSources(latest.result),
      resolution: {kind: 'station_phone', tool: 'jh_station_phone', arguments: {operation: 'open', jobId: latest.jobId}}});
  }
  const {lastSeenAt: _lastSeenAt, phoneControl, ...healthConditions} = health ?? {status:'service_unavailable',phoneControl:{status:'unavailable'}};
  const {observedAt: _phoneObservedAt, ...phoneConditions} = phoneControl;
  return {
    domain: 'station', identity: {kind: 'checkout', jobId: request.jobId},
    revisionInputs: {jobId: request.jobId, channelId: request.channelId ?? null, jobs, phone:phoneMissing ? {status:'service_unavailable'} : phone,
      receiver: {...healthConditions, phoneControl: phoneConditions}},
    source: {ref: SOURCE_REF, label: '기존 Station 작업 기록', recordedAt: latest.result ? iso(latest.result.execution.finishedAt) : null,
      observedAt: checkedAt, kind: 'station_records', freshnessLabel: progressGap ? '원 작업 기록 조회 · 현재 진행 단계 미확인 · 판매처 거래 결과 재확인 없음' : '원 작업 기록 조회 · 현재 판매처 거래 결과 재확인 없음'},
    subject: {label: '같은 주문·예약 준비 작업', kind: 'checkout'}, records, actions,
    safety: {requiresResultInspection: uncertain, requiresNewReview: changed, userControlsRequired: userRequired && !progressGap,
      currentExternalResultVerified: false, automaticReplayAllowed: false}
  };
}
