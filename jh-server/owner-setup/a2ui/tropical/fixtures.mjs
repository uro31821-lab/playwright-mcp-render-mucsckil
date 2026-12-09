/** Synthetic A/B/C/D only. No real instrument, account, position or market data. */
export function tropicalFixture() {
  const asOf = '2026-12-09', previous = '2026-12-08';
  const periods = [5, 10, 20, 50, 150, 200];
  const averages = values => Object.fromEntries(periods.map((period, index) => [String(period), String(values[index])]));
  const instrument = (id, state) => {
    const ref = kind => 'https://example.invalid/jh-a2ui/synthetic/tropical/' + id + '/' + kind;
    const formed = state === 'new' ? asOf : '2026-11-10';
    const signalDate = state === 'completed' ? '2026-11-20' : asOf;
    const sources = ['market', 'analysis', 'cycle'].map(kind => ({ref: ref(kind),
      label: '합성 ' + id + ' · ' + kind, instrumentId: id, asOf, kind}));
    const activeSignal = state === 'partial';
    if (state === 'partial' || state === 'completed') {
      sources.push(...['signal', 'execution'].map(kind => ({ref: ref(kind),
        label: '합성 ' + id + ' · ' + kind, instrumentId: id, asOf: signalDate, kind})));
    }
    const result = {
      as_of: asOf, previous_date: previous, status: 'computed_on_caller_verified_series',
      previous_averages: averages(state === 'new' ? [117500, 118000, 117000, 115000, 110000, 100000]
        : [121500, 119500, 118000, 115000, 110000, 100000]),
      averages: averages(activeSignal ? [121000, 119500, 118000, 115000, 110000, 100000]
        : [119000, 118000, 117000, 115000, 110000, 100000]),
      aligned: true, new_alignment: state === 'new', down_crosses: activeSignal ? [5] : [],
      up_crosses: [], above: activeSignal ? [10, 20, 50, 150, 200] : periods,
      order_authorized: false
    };
    return {id, label: '가상 ' + id, market: 'SYNTHETIC', sources,
      quote: {instrumentId: id, date: asOf, value: '120000', sourceRef: ref('market')},
      series: [
        {instrumentId: id, date: '2026-12-07', close: '117000', sourceRef: ref('market')},
        {instrumentId: id, date: previous, close: state === 'new' ? '118000' : '122000', sourceRef: ref('market')},
        {instrumentId: id, date: asOf, close: '120000', sourceRef: ref('market')}
      ],
      marketEvidence: {instrumentId: id, asOf, verified: true, session: 'regular', sourceRefs: [ref('market')]},
      analysis: {instrumentId: id, sourceRef: ref('analysis'), result},
      cycle: {instrumentId: id, sourceRef: ref('cycle'), status: 'active', formed_on: formed,
        base_quantity: '100', remaining_quantity: state === 'partial' ? '90' : state === 'completed' ? '75' : '100',
        completed: state === 'completed' ? [5] : [], pending: activeSignal ? [5] : [],
        filled: activeSignal ? {'5': '10'} : state === 'completed' ? {'5': '25'} : {}},
      profitCalculation: {instrumentId: id, asOf, sourceRef: ref('analysis'), result: state === 'new'
        ? {status: 'not_after_formation', theoretical_quantity: null, order_authorized: false, risk_liquidation_assessed: false}
        : {status: 'calculated', stages: activeSignal ? [5] : [], theoretical_quantity: activeSignal ? '15' : '0',
          whole_share_quantity: activeSignal ? 15 : 0, requires_rounding_policy: false,
          order_authorized: false, risk_liquidation_assessed: false}},
      signalEvidence: state === 'partial' || state === 'completed'
        ? [{instrumentId: id, cycleFormedOn: formed, stage: 5, date: signalDate, sourceRef: ref('signal')}] : [],
      executions: state === 'partial' || state === 'completed'
        ? [{instrumentId: id, cycleFormedOn: formed, sourceRef: ref('execution'), date: signalDate, stage: 5,
          state: activeSignal ? 'partial' : 'completed', quantity: activeSignal ? '10' : '25',
          verification: activeSignal ? 'owner_reported' : 'broker_verified'}] : []};
  };
  const uncertain = {id: 'D', label: '가상 D', market: 'SYNTHETIC', sources: [],
    marketEvidence: {instrumentId: 'D', asOf, verified: false, session: 'unknown', sourceRefs: []},
    analysis: {instrumentId: 'D', result: {as_of: asOf, previous_date: previous, status: 'candidate_only',
      averages: {'5': '100/3'}, previous_averages: {}, aligned: null, new_alignment: null,
      down_crosses: [], up_crosses: [], above: [], order_authorized: false}}};
  return {asOf, selectedInstrumentId: 'B', instruments: [instrument('A', 'new'), instrument('B', 'partial'),
    instrument('C', 'completed'), uncertain]};
}
