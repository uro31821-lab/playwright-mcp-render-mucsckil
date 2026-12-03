const finite = (value, name, { min = 0, required = false } = {}) => {
  if (value == null) {
    if (required) throw new Error(`${name}_REQUIRED`);
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) throw new Error(`INVALID_${name}`);
  return value;
};

const ratio = (current, baseline) => current == null || baseline == null || baseline === 0
  ? null : (current - baseline) / baseline;

const compare = (current, baseline) => ({ current, baseline, changeRate: ratio(current, baseline) });

const perVisit = (revenue, visits) => revenue == null || visits == null || visits === 0
  ? null : revenue / visits;

const classify = ({ revenueChange, visitChange, perVisitChange, hasBreakdown, oneOff }) => {
  if (oneOff) return 'one_off';
  if (revenueChange == null || visitChange == null || perVisitChange == null) return 'insufficient_data';
  const material = value => Math.abs(value) >= 0.05;
  if (material(visitChange) && material(perVisitChange)) return 'mixed';
  if (material(visitChange)) return 'patient_count';
  if (material(perVisitChange)) return hasBreakdown ? 'composition' : 'per_visit';
  return 'normal_range';
};

const actionFor = cause => ({
  patient_count: '같은 요일·시간대의 내원 감소가 반복되는지와 초진의 재진 전환 손실을 먼저 확인합니다.',
  per_visit: '환자를 더 받기보다 적정 검사·초음파·시술이 누락·지연됐는지 진료 구성을 확인합니다.',
  composition: '보험/비보험·초진/재진·검사/초음파/시술 구성 중 기준보다 낮아진 항목을 확인합니다.',
  mixed: '환자 수와 건당 매출을 따로 확인해 영향이 큰 한 가지부터 점검합니다.',
  one_off: '일회성 고매출·저매출 요인을 분리하고 반복 가능한 구조로 간주하지 않습니다.',
  normal_range: '하루 수치에 과잉 반응하지 말고 최근 5근무일 흐름을 유지 관찰합니다.',
  insufficient_data: '최근 5근무일 또는 같은 요일의 환자 수와 건당 매출을 한 가지 비교 자료로 추가 확인합니다.'
})[cause];

export function analyzeRevenue(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('INVALID_INPUT');
  const dailyRevenue = finite(input.dailyRevenue, 'DAILY_REVENUE');
  const dailyVisits = finite(input.dailyVisits, 'DAILY_VISITS');
  const cumulativeRevenue = finite(input.cumulativeRevenue, 'CUMULATIVE_REVENUE', { required: true });
  const actualWorkdays = finite(input.actualWorkdays, 'ACTUAL_WORKDAYS', { min: 1, required: true });
  const totalWorkdays = finite(input.totalWorkdays, 'TOTAL_WORKDAYS', { min: 1, required: true });
  if (actualWorkdays > totalWorkdays) throw new Error('WORKDAYS_OUT_OF_RANGE');

  const baseline = input.comparison?.sameWeekday ?? input.comparison?.recent5 ?? null;
  const baselineRevenue = finite(baseline?.revenue, 'BASELINE_REVENUE');
  const baselineVisits = finite(baseline?.visits, 'BASELINE_VISITS');
  const currentPerVisit = perVisit(dailyRevenue, dailyVisits);
  const baselinePerVisit = baseline?.perVisit == null
    ? perVisit(baselineRevenue, baselineVisits)
    : finite(baseline.perVisit, 'BASELINE_PER_VISIT');
  const revenueChange = ratio(dailyRevenue, baselineRevenue);
  const visitChange = ratio(dailyVisits, baselineVisits);
  const perVisitChange = ratio(currentPerVisit, baselinePerVisit);
  const mix = input.mix?.current ?? null;
  const hasBreakdown = Boolean(mix && Object.values(mix).some(value => typeof value === 'number' && Number.isFinite(value)));
  const oneOff = Boolean(input.events?.oneOffHighRevenue || input.events?.oneOffLowRevenue || input.events?.closure || input.events?.equipmentIssue);
  const cause = classify({ revenueChange, visitChange, perVisitChange, hasBreakdown, oneOff });
  const dailyAverage = cumulativeRevenue / actualWorkdays;
  const forecast = dailyAverage * totalWorkdays;

  return {
    schema: 'jh.hospital-revenue-analysis.v1',
    date: input.date ?? null,
    metrics: {
      dailyRevenue,
      dailyVisits,
      perVisitRevenue: currentPerVisit,
      cumulativeRevenue,
      actualWorkdays,
      totalWorkdays,
      dailyAverage,
      monthForecast: forecast,
      forecastStatus: 'estimate_current_average_continues'
    },
    comparison: {
      basis: input.comparison?.sameWeekday ? 'same_weekday' : input.comparison?.recent5 ? 'recent_5_workdays' : null,
      revenue: compare(dailyRevenue, baselineRevenue),
      visits: compare(dailyVisits, baselineVisits),
      perVisit: compare(currentPerVisit, baselinePerVisit)
    },
    cause: { code: cause, status: cause === 'insufficient_data' ? 'unconfirmed' : 'estimated' },
    sustainability: 'doctor_and_staff_burden_must_be_reviewed_before_action',
    excluded: ['cost', 'profit', 'tax', 'forced_diagnosis_or_procedure_growth'],
    lines: {
      judgment: `💡 오늘의 매출 판단: ${cause}`,
      action: `✅ 실제 행동: ${actionFor(cause)}`
    }
  };
}

