/** Hand-authored synthetic projections only; no live menu, price or booking. */
const base = 'https://example.invalid/jh-a2ui/synthetic/choices/';

export function choicesFixture(domain = 'food') {
  if (!['food', 'shopping', 'reservation'].includes(domain)) throw new Error('Unknown synthetic domain');
  const labels = {food: ['가상 메뉴 A', '가상 메뉴 B'], shopping: ['가상 상품 A', '가상 상품 B'],
    reservation: ['가상 예약안 A', '가상 예약안 B']}[domain];
  const threadId = 'synthetic-choice-thread-' + domain, taskId = 'synthetic-choice-task-' + domain;
  const createdAt = '2026-12-10T09:05:00+09:00';
  return {domain,
    source: {ref: base + domain + '/source', label: '가상 선택 원장 · 합성 검증 자료',
      ownerScope: 'personal-jh', threadId, activeTaskId: taskId, storeRevision: 7,
      recordedAt: '2026-12-10T09:06:00+09:00', observedAt: '2026-12-10T09:10:00+09:00'},
    task: {id: taskId, label: '가상 ' + domain + ' 선택 비교', lead: domain, threadId,
      status: 'awaiting_user', mode: 'assist', conditionRevision: 2,
      menu: {id: 'synthetic-menu-' + domain, threadId, createdAt, sourceRef: base + domain + '/menu',
        choices: labels.map((label, index) => ({id: 'choice-' + (index ? 'b' : 'a'), label,
          value: {kind: 'synthetic_' + domain, opaqueRef: 'synthetic-original-only-' + domain + '-' + index,
            option: {variant: index ? 'B' : 'A', suppliedAmount: index ? '100/3' : '0', extra: null},
            originalFlags: [false, true]}}))}, pendingEffectIds: []},
    details: labels.map((label, index) => ({choiceId: 'choice-' + (index ? 'b' : 'a'),
      fields: [{label: '제공된 항목', value: label},
        {label: '제공된 조건', value: index ? '가상 조건 B' : '가상 조건 A'},
        {label: '추가 확인 사항', value: null}],
      sources: [{ref: base + domain + '/choice-' + (index ? 'b' : 'a'), label: label + ' 합성 원자료'}]})),
    selectedChoiceId: null};
}
