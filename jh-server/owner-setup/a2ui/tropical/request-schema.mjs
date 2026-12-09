/** Concrete display inputs. This schema neither verifies evidence nor fills in
 * missing prices, moving averages, execution quantities or order permissions.
 */
export function createTropicalRequestSchema(z) {
  const text = max => z.string().min(1).max(max)
    .regex(/^[^\u0000-\u001f\u007f]+$/u)
    .refine(value => value.trim() === value, '앞뒤 공백 없는 원문 참조가 필요합니다.');
  const day = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/)
    .refine(value => {
      const time = Date.parse(value + 'T00:00:00Z');
      return value >= '1001-01-01' && value <= '9998-12-31' && Number.isFinite(time) &&
        new Date(time).toISOString().slice(0, 10) === value;
    }, '실제로 존재하는 YYYY-MM-DD 날짜가 필요합니다.')
    .describe('원자료의 YYYY-MM-DD 날짜. 기준일 이후 자료를 섞지 않습니다.');
  const instrumentId = z.string().min(1).max(80).regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/)
    .describe('원자료의 종목 참조. 모든 하위 근거의 instrumentId가 같은 종목을 가리켜야 합니다.');
  const sourceRef = text(1024)
    .describe('확인한 HTTPS 원자료 링크 또는 비밀값 없는 문서 참조. 인증 토큰·계좌 비밀값을 넣지 않습니다.');
  const optionalSource = sourceRef.nullable().optional()
    .describe('원자료가 미확인이면 생략하거나 null. 새 출처를 만들어 채우지 않습니다.');
  const exact = z.union([
    z.string().min(1).max(80).regex(/^(?:\d+(?:\.\d+)?|\d+\/[1-9]\d*)$/),
    z.number().finite().min(0).max(Number.MAX_SAFE_INTEGER)
  ]).describe('0 이상 원래 수치. 정확한 정수·소수·분수 문자열을 우선 사용하며 반올림한 화면 수치를 원자료로 쓰지 않습니다.');
  const unknownExact = exact.nullable().optional();
  const whole = z.union([
    z.string().min(1).max(80).regex(/^\d+$/),
    z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
  ]).nullable().optional().describe('계산 결과가 이미 정수인 경우의 주수. 분수주를 반올림해 채우지 않습니다.');
  const stage = z.union([z.literal(5), z.literal(10), z.literal(20), z.literal(50)]);
  const period = z.union([stage, z.literal(150), z.literal(200)]);
  const stages = z.array(stage).max(4).nullable().optional();
  const periods = z.array(period).max(6).nullable().optional();
  const averages = z.object(Object.fromEntries(['5', '10', '20', '50', '150', '200']
    .map(key => [key, unknownExact]))).strict().nullable().optional()
    .describe('기존 계산 결과의 여섯 단순이동평균. 누락·null은 미확인이며 값을 계산하거나 추정하지 않습니다.');
  const source = z.object({
    ref: sourceRef, label: text(120), instrumentId, asOf: day,
    kind: z.enum(['market', 'analysis', 'cycle', 'signal', 'execution'])
  }).strict();
  const quote = z.object({instrumentId, date: day, value: unknownExact, sourceRef: optionalSource}).strict();
  const seriesPoint = z.object({instrumentId, date: day, close: unknownExact, sourceRef: optionalSource}).strict();
  const marketEvidence = z.object({
    instrumentId, asOf: day,
    verified: z.boolean().describe('실제 확인 여부를 보존합니다. 후보 자료의 false를 true로 바꾸지 않습니다.'),
    session: z.enum(['regular', 'intraday', 'after_hours', 'unknown']),
    sourceRefs: z.array(sourceRef).max(40).nullable().optional()
  }).strict();
  const analysisResult = z.object({
    as_of: day, previous_date: day,
    status: z.enum(['candidate_only', 'computed_on_caller_verified_series']),
    averages, previous_averages: averages,
    aligned: z.boolean().nullable().optional(), new_alignment: z.boolean().nullable().optional(),
    down_crosses: periods, up_crosses: periods, above: periods,
    order_authorized: z.literal(false)
  }).strict().describe('기존 evaluate_series 결과. 이 화면은 엔진을 실행하거나 후보 상태를 확인 상태로 승격하지 않습니다.');
  const analysis = z.object({instrumentId, sourceRef: optionalSource, result: analysisResult}).strict();
  const cycle = z.object({
    instrumentId, sourceRef: optionalSource,
    status: z.enum(['active', 'closed', 'awaiting_new_alignment', 'unknown']),
    formed_on: day.nullable().optional(), base_quantity: unknownExact, remaining_quantity: unknownExact,
    completed: stages, pending: stages,
    filled: z.object(Object.fromEntries(['5', '10', '20', '50'].map(key => [key, unknownExact])))
      .strict().nullable().optional()
  }).strict().describe('기존 사이클의 발생일·완료·대기·체결 수량 원자료. 이 요청은 사이클을 변경하지 않습니다.');
  const profitResult = z.object({
    status: z.enum(['calculated', 'no_active_profit_cycle', 'unknown_cycle', 'unverified_signal', 'not_after_formation']),
    stages, theoretical_quantity: unknownExact, whole_share_quantity: whole,
    requires_rounding_policy: z.boolean().nullable().optional(),
    order_authorized: z.literal(false), risk_liquidation_assessed: z.literal(false)
  }).strict().describe('기존 profit_requirement 결과. 이론 수량·정수 주수·반올림 정책 필요 여부를 보존하며 주문으로 해석하지 않습니다.');
  const profitCalculation = z.object({instrumentId, asOf: day, sourceRef: optionalSource, result: profitResult}).strict();
  const signal = z.object({instrumentId, cycleFormedOn: day, stage, date: day, sourceRef: optionalSource}).strict();
  const execution = z.object({
    instrumentId, cycleFormedOn: day.nullable().optional(), sourceRef: optionalSource,
    date: day.nullable().optional(), stage: stage.nullable().optional(),
    state: z.enum(['unfilled', 'partial', 'completed', 'unknown']), quantity: unknownExact,
    verification: z.enum(['owner_reported', 'broker_verified'])
      .describe('사용자 체결 보고와 브로커 확인을 구분합니다. 신호만으로 체결을 만들지 않습니다.')
  }).strict();
  const instrument = z.object({
    id: instrumentId, label: text(120), market: text(40),
    sources: z.array(source).max(40).nullable().optional(),
    quote: quote.nullable().optional(), series: z.array(seriesPoint).max(260).nullable().optional(),
    marketEvidence: marketEvidence.nullable().optional(), analysis: analysis.nullable().optional(),
    cycle: cycle.nullable().optional(), profitCalculation: profitCalculation.nullable().optional(),
    signalEvidence: z.array(signal).max(40).nullable().optional(),
    executions: z.array(execution).max(100).nullable().optional()
  }).strict();
  return z.object({
    asOf: day,
    selectedInstrumentId: instrumentId.describe('instruments 안에서 처음 표시할 종목의 id.'),
    instruments: z.array(instrument).min(1).max(30)
  }).strict().describe('현재 대화에서 확인한 종목 원자료와 기존 계산 결과. 전체 요청은 1 MiB 이하이며 내부 작업·자료·인증 ID는 서버가 생성합니다.');
}
