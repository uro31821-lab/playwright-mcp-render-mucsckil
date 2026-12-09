/** Public synthetic data only. Never use this fixture as actual clinic revenue. */
export function revenueFixture() {
  const scope = {clinicRef: 'synthetic-clinic', basisRef: 'synthetic-gross'};
  return {taskId: 'synthetic-a2ui-pilot', sourceRevision: 'synthetic-v1', asOf: '2026-12-09', ...scope,
    selectedPeriod: '2026-12', periods: [
      {id: '2026-12', label: '2026년 12월', kind: 'current', calendar: {
        mode: 'chat_month_calendar', date: '2026-12-09', through: '2026-12-08', ...scope,
        confirmed: true, complete: true, currency: 'KRW', cumulativeRevenue: 12000000,
        sourceRef: '합성 예시: 12월 8일까지 누계', closures: [],
        ownerDays: {confirmed: true, date: '2026-12-09', actualWorkdays: 6, totalWorkdays: 22,
          sourceRef: '합성 예시: 진료일 집계'},
        priorYearLookup: {status: 'read', ...scope, records: [{month: '2025-12', ...scope,
          currency: 'KRW', kind: 'final_month_total', amount: 40000000,
          sourceRef: '합성 예시: 전년 12월 마감'}]}
      }},
      {id: '2026-11', label: '2026년 11월', kind: 'closed', month: '2026-11', amount: 42000000,
        actualWorkdays: 20, sourceRef: '합성 예시: 11월 확정 마감'},
      {id: '2026-10', label: '2026년 10월', kind: 'closed', month: '2026-10', amount: 38000000,
        actualWorkdays: 20, sourceRef: '합성 예시: 10월 확정 마감'}
    ]};
}

export const syntheticSession = () => ({owner: 'a'.repeat(64), aud: 'https://synthetic.example.invalid',
  client: 'synthetic-client', resource: 'https://synthetic.example.invalid/mcp', notebookGrant: 'synthetic-owner-grant'});
export const syntheticMetadata = {'openai/session': 'synthetic-chat', 'openai/subject': 'synthetic-subject'};
