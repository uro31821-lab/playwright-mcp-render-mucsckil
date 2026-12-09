/** Concrete MCP inputs for the read-only revenue view.
 * Business checks remain in revenue-model.mjs; this schema never supplies facts,
 * confirms a source, changes a number, or manufactures a workday count.
 */
export const CALENDAR_SOURCE_UNCERTAINTY_FLAGS = Object.freeze(['partial', 'hypothetical', 'corrected']);

const realDay = value => {
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
};

export function createRevenueRequestSchema(z) {
  const text = max => z.string().min(1).max(max)
    .regex(/^(?=.*\S)[^\u0000-\u001f\u007f]+$/u, '비어 있거나 제어 문자가 있는 문자열은 사용할 수 없습니다.');
  const day = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/)
    .refine(realDay, '실제로 존재하는 YYYY-MM-DD 날짜가 필요합니다.')
    .describe('한국 날짜 기준 YYYY-MM-DD. 시각이나 UTC 변환 날짜를 넣지 않습니다.');
  const reportDay = day.refine(value => value >= '1001-01-01' && value <= '9998-12-31',
    '집계 기준 날짜는 1001-01-01부터 9998-12-31까지입니다.');
  const month = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/)
    .refine(value => value >= '1001-01' && value <= '9998-12', '지원되는 연월이 필요합니다.')
    .describe('한국 날짜 기준 연월 YYYY-MM.');
  const won = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
    .describe('원(KRW) 단위의 0 이상 안전 정수. 만원 단위나 추정액으로 바꾸지 않습니다.');
  const workdays = z.number().int().min(0).max(31)
    .describe('원자료로 확인한 진료일 수. 0과 미확인은 다르며 주말만 빼서 생성하지 않습니다.');
  const currency = z.literal('KRW').describe('원화 집계만 지원합니다.');
  const clinicRef = text(200).describe('같은 병원 단위의 집계 범위를 식별하는 참조. 환자 식별자가 아닙니다.');
  const basisRef = text(200).describe('매출 포함 범위·회계 기준을 식별하는 참조. 모든 비교 자료에 같은 기준을 사용합니다.');
  const sourceRef = text(1024).describe('실제로 확인한 원자료의 HTTPS 링크 또는 비밀값이 없는 문서 참조. 인증 토큰·환자별 정보를 넣지 않습니다.');
  const optionalScope = { clinicRef: clinicRef.optional(), basisRef: basisRef.optional(), currency: currency.optional() };
  const confirmation = {
    confirmed: z.boolean().optional().describe('원자료의 확인 상태를 그대로 전달합니다. false를 true로 바꾸지 않습니다.'),
    complete: z.boolean().optional().describe('집계의 완결 상태. false 또는 누락을 임의로 확정하지 않습니다.'),
    superseded: z.boolean().optional().describe('다른 자료로 대체된 원본이면 true. 대체된 수치를 확정 실적으로 사용하지 않습니다.')
  };
  const uncertainty = Object.fromEntries(CALENDAR_SOURCE_UNCERTAINTY_FLAGS.map(key => [key,
    z.boolean().optional().describe('기존 원자료의 미확정·가정·정정 표시. false는 보존하며 true인 실적은 계산기가 거절합니다.')
  ]));
  // Match validGoalTerms / the existing monthly-goal source contract. A goal is
  // not used by this screen; incomplete known fields stay incomplete rather than
  // being filled in or promoted to an owner-confirmed target.
  const goal = z.object({
    month: month.optional(), currency: currency.optional(), amount: won.optional(),
    status: text(80).optional().describe('기존 목표 상태를 그대로 전달합니다. owner_confirmed 여부와 관계없이 이 화면의 계산에는 사용하지 않습니다.'),
    clinicRef: clinicRef.optional(), basisRef: basisRef.optional(),
    targetRef: text(1024).optional(), sourceRef: sourceRef.optional(), superseded: z.boolean().optional()
  }).strict().describe('기존 매출비서의 선택 목표 원입력. 이 화면의 계산·표시·자료 버전에서는 제외합니다.');

  const priorFields = {
    month, clinicRef, basisRef,
    sourceRef: sourceRef.optional(),
    actualWorkdays: workdays.nullable().optional()
      .describe('기존 월별 원행의 실제 진료일. 이 화면의 전년 금액 비교와 자료 버전에서는 사용하지 않습니다.'),
    ...confirmation, ...uncertainty
  };
  const priorRecord = z.union([
    z.object({ ...priorFields, kind: z.literal('final_month_total'), currency, amount: won }).strict(),
    z.object({ ...priorFields,
      // Keep the exclusion in the advertised JSON Schema as well as Zod. A
      // malformed final total must never pass through the nonfinal branch.
      kind: text(80).regex(/^(?!final_month_total$)/).optional()
        .describe('확정 월 마감액 이외의 원자료 종류. 생략하거나 다른 종류이면 전년 확정 실적으로 채택하지 않습니다.'),
      currency: currency.optional(), amount: z.number().finite().nullable().optional()
        .describe('비확정 원자료에 기록된 유한 수치. 소수도 그대로 유지하되 확정 실적으로 계산하지 않습니다.')
    }).strict()
  ]).describe('전년 비교 원행. final_month_total만 정수 원화 확정액 조건을 적용하며, 다른 자료는 확정 비교를 보류합니다.');
  const records = z.array(priorRecord).max(240);
  const priorYearLookup = z.union([
    z.object({ status: z.literal('read'), clinicRef, basisRef,
      currency: currency.optional(), records }).strict(),
    z.object({ status: z.enum(['not_checked', 'access_denied', 'read_failed']),
      ...optionalScope, records: records.optional() }).strict()
  ]).describe('read는 원문 조회 완료(빈 records도 가능), not_checked는 미조회, access_denied는 접근 불가, read_failed는 조회 실패입니다. 상태를 서로 대체하지 않습니다.');

  const ownerDays = z.object({
    date: day.optional(),
    confirmed: z.boolean().optional().describe('사용자가 해당 날짜의 진료일 집계를 확인했는지 여부. false는 그대로 보존합니다.'),
    sourceRef,
    actualWorkdays: workdays.nullable().optional().describe('전일까지 실제로 경과한 진료일 수. 확인하지 못했으면 생략합니다.'),
    totalWorkdays: workdays.nullable().optional().describe('휴진 등을 반영하여 확인한 이번 달 전체 진료일 수. 미확인 값은 생성하지 않습니다.'),
    ...optionalScope
  }).strict().describe('선택 사항인 사용자 확인 진료일 근거. 자료가 없으면 ownerDays 자체를 생략합니다.');

  const holidays = z.object({
    month: month.optional(),
    dates: z.array(day).max(31),
    sourceUrl: sourceRef.describe('조회한 공휴일 원자료 링크. 계산기는 공식 HTTPS 출처·대상 월·조회일·완전성을 확인한 경우에만 달력으로 사용합니다.'),
    checkedOn: day.optional(),
    complete: z.boolean().optional().describe('해당 월 공휴일 목록을 모두 확인했는지 여부. 미확인 목록에 true를 붙이지 않습니다.')
  }).strict().describe('선택 사항인 공휴일 확인 자료. 없거나 미확정이면 공식 달력으로 간주하지 않습니다.');

  const calendarFields = {
    mode: z.literal('chat_month_calendar').optional(),
    kind: z.literal('actual').optional(),
    month: month.optional(),
    date: reportDay.describe('오늘에 해당하는 한국 날짜. 누계에는 이날 매출을 포함하지 않습니다.'),
    through: day.describe('date의 정확히 전날인 누계 마감일. 매월 1일에는 전월 마지막 날짜입니다.'),
    cumulativeRevenue: won.describe('이번 달 1일부터 through까지 확인된 누계 매출, 원(KRW). 월 예상액이 아닙니다.'),
    sourceRef,
    closures: z.array(day).max(31).describe('현재 월의 추가 휴진 날짜. 알려진 추가 휴진이 없다는 입력은 빈 배열이며, 누락을 빈 배열로 추정하지 않습니다.'),
    clinicRef, basisRef,
    currency: currency.optional(),
    ...confirmation, ...uncertainty,
    holidays: holidays.nullable().optional(),
    ownerDays: ownerDays.nullable().optional(),
    priorYearLookup: priorYearLookup.nullable().optional(),
    goal: goal.nullable().optional()
  };
  const calendar = z.object(calendarFields).strict();
  const periodFields = { id: month, label: text(80).optional(), ...optionalScope, ...confirmation, ...uncertainty };
  const current = z.object({ ...periodFields, kind: z.literal('current'), calendar }).strict()
    .describe('asOf가 속한 진행 중인 월. id와 calendar.date의 연월이 같아야 합니다.');
  const closed = z.object({ ...periodFields, kind: z.literal('closed'), month, amount: won,
    actualWorkdays: workdays.nullable().optional(), sourceRef,
    priorYearLookup: priorYearLookup.nullable().optional() }).strict()
    .describe('asOf보다 이전에 마감된 월. month와 id가 같고 amount는 확정 월 마감액이어야 합니다.');
  const canonicalRequest = z.object({
    taskId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/)
      .describe('기존 작업 ID. 같은 작업의 재조회에는 원래 값을 유지합니다.'),
    sourceRevision: text(200).describe('확인한 원자료 버전. 같은 수치 원본의 재조회에는 원래 값을 유지합니다.'),
    asOf: reportDay, clinicRef, basisRef,
    currency: currency.optional(),
    selectedPeriod: month.describe('화면에서 선택할 연월. periods에 존재하는 id여야 합니다.'),
    periods: z.array(z.union([current, closed])).min(1).max(12)
      .describe('같은 병원·회계 기준의 중복 없는 월별 집계, 최대 12개.')
  }).strict().describe('이미 작업·원자료 버전이 정해진 기존 A2UI 요청.');

  // Only this source object discards unrelated output fields. The known goal
  // and uncertainty fields are explicit in the wire schema and survive parsing;
  // the builder validates source flags before projecting display inputs.
  // Nested evidence and the request envelope reject undefined fields instead.
  const calendarSource = z.object({
    kind: z.literal('calendar_source'),
    calendar: z.object(calendarFields).strip()
      .describe('기존 매출비서의 원입력. 화면에 필요한 원자료만 사용하며 목표·계산 결과는 제외합니다.')
  }).strict().describe('내부 작업 ID를 입력하지 않고 기존 월 달력 원자료로 화면을 만듭니다.');
  return z.union([canonicalRequest, calendarSource]);
}
