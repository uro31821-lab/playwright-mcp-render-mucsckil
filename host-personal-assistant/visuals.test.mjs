import test from 'node:test';
import assert from 'node:assert/strict';
import { VISUAL_LAYOUTS, selectVisualLayout, buildVisualPlan, renderBriefMarkdown } from './visuals.mjs';

test('all 16 established layouts remain selectable by ID and Korean name', () => {
  const names = ['인포그래픽', '4컷 툰', '마인드맵', '대시보드', '광고형', '쉬운 설명', '시간순', '노트', '포스트잇', '흐름도', '비교', '한장 보고서', '매트릭스', '질문답변', '체크리스트', '핵심 메시지'];
  assert.deepEqual(VISUAL_LAYOUTS.map(layout => layout.label), names);
  assert.equal(new Set(VISUAL_LAYOUTS.map(layout => layout.id)).size, 16);
  for (const layout of VISUAL_LAYOUTS) {
    assert.equal(selectVisualLayout({ requestedLayout: layout.id }).layoutId, layout.id);
    assert.equal(selectVisualLayout({ requestedLayout: layout.label }).layoutId, layout.id);
  }
  assert.throws(() => VISUAL_LAYOUTS.push({ id: 'replacement' }), TypeError);
  assert.throws(() => selectVisualLayout({ requestedLayout: 'made_up_layout' }), RangeError);
});

test('explicit layout wins; simple requests can stay text without inventing a template', () => {
  assert.equal(selectVisualLayout({ purpose: 'revenue', requestedLayout: 'comparison', simpleRequest: true }).layoutId, 'comparison');
  assert.equal(selectVisualLayout({ purpose: 'revenue' }).layoutId, 'dashboard');
  assert.equal(selectVisualLayout({ purpose: 'workflow' }).layoutId, 'flowchart');
  assert.equal(selectVisualLayout({ simpleRequest: true }).layoutId, null);
  assert.equal(selectVisualLayout({ requestedVisual: false }).layoutId, null);
  assert.equal(selectVisualLayout({ requestedLayout: 'plain_text' }).layoutId, null);
  assert.equal(selectVisualLayout({ simpleRequest: true, requestedVisual: true }).layoutId, 'one_page_report');
});

test('fallback preserves design requirements and never calls generation, save, or screen hooks', () => {
  const unexpected = () => { throw new Error('An external effect must not execute'); };
  const plan = buildVisualPlan({ conclusion: '합성 검토 자료입니다.' }, selectVisualLayout({ purpose: 'report' }), {
    imageGenerationAvailable: true, generateImage: unexpected, save: unexpected, openAndroidApp: unexpected,
    illustrationStatus: 'render_verified', saveStatus: 'verified', screenControlStatus: 'verified',
  });
  assert.equal(plan.renderMode, 'markdown_fallback');
  assert.equal(plan.designRequirement.style, 'one_piece_manga_infographic');
  assert.equal(plan.designRequirement.preserveExistingTemplate, true);
  assert.equal(plan.designRequirement.emojiOrGenericCardsAreNotStyleCompletion, true);
  assert.equal(plan.providerRequest.status, 'planned_only');
  assert.equal(plan.providerRequest.operation, 'generate_from_confirmed_written_style');
  assert.equal(plan.providerRequest.existingTemplateRequired, false);
  assert.equal(plan.providerRequest.styleReference.exactReferenceReproductionClaimed, false);
  assert.match(plan.providerRequest.styleReference.typography, /한국어/);
  assert.equal(plan.providerRequest.autoExecute, false);
  assert.equal(plan.providerRequest.launchSeparateAndroidApp, false);
  assert.equal(plan.illustrationStatus, 'not_rendered');
  assert.equal(plan.saveStatus, 'not_requested');
  assert.equal(plan.screenControlStatus, 'not_performed');
  assert.ok(plan.limitations.length);
  const rendered = renderBriefMarkdown({ ...plan, illustrationStatus: 'render_verified', saveStatus: 'verified' });
  assert.equal(rendered.illustrationStatus, 'not_rendered');
  assert.equal(rendered.saveStatus, 'not_requested');
});

test('a matching evidenced template only prepares a provider request, never proves an image exists', () => {
  const selected = selectVisualLayout({ requestedLayout: 'timeline' });
  const absent = buildVisualPlan({}, selected, { templates: [{ id: 'fixture-template', layoutId: 'timeline', verified: true }] });
  assert.equal(absent.designRequirement.templateEvidenceProvided, false);
  const plan = buildVisualPlan({}, selected, { templates: [{
    id: 'fixture-template', layoutId: 'timeline', verified: true, evidenceRef: 'fixture-template-manifest',
  }], templateRendererAvailable: true });
  assert.equal(plan.designRequirement.templateEvidenceProvided, true);
  assert.equal(plan.providerRequest.operation, 'render_existing_template');
  assert.equal(plan.providerRequest.templateId, 'fixture-template');
  assert.equal(plan.illustrationStatus, 'not_rendered');
  assert.equal(plan.renderMode, 'markdown_fallback');
});

test('facts and exact numeric text survive planning; null, zero, estimates, and units stay distinct', () => {
  const content = {
    title: '합성 비용 검토', conclusion: '입력한 값만 정리했습니다.',
    tables: [{ columns: [{ key: 'name', label: '항목' }, { key: 'amount', label: '금액' }], rows: [
      { name: '항목 A', amount: 0 }, { name: '항목 B', amount: null }, { name: '항목 C' },
      { name: '항목 D', amount: { value: '1,234.50', unit: '원', evidenceState: 'estimated' } },
    ] }],
    facts: [
      { id: 'synthetic-1', label: '정확한 표시값', displayValue: '9,007,199,254,740,993', unit: '원', evidenceState: 'confirmed', asOf: '2030-02-14', sourceRefs: ['fixture'] },
      { id: 'synthetic-2', label: '예상치', value: 8000, unit: '원', evidenceState: 'estimated', assumptions: ['현재 입력 조건 유지'] },
      { id: 'synthetic-3', label: '미입력값', value: null, unit: '원', evidenceState: 'unverified' },
    ],
    sourceLinks: [{ id: 'fixture', label: '합성 자료', url: 'https://example.com/source' }],
  };
  const before = structuredClone(content);
  const plan = buildVisualPlan(content);
  assert.deepEqual(plan.content, before);
  const result = renderBriefMarkdown(plan);
  assert.deepEqual(content, before);
  assert.match(result.markdown, /\| 항목 A \| 0 \|/);
  assert.match(result.markdown, /\| 항목 B \| 미확인 \|/);
  assert.match(result.markdown, /\| 항목 C \| 미확인 \|/);
  assert.match(result.markdown, /9,007,199,254,740,993 원/);
  assert.match(result.markdown, /1,234\.50 원/);
  assert.match(result.markdown, /현재 입력 조건 유지/);
  assert.match(result.markdown, /8000 원 \| 추정/);
  assert.match(result.markdown, /미입력값 \| 미확인 \| 미확인/);
  assert.equal(result.validation.valid, true);
});

test('observation date never comes from receipt date; zoned timestamps display in Korea time', () => {
  const plan = buildVisualPlan({ facts: [
    { label: '과거 기준', value: 42, asOf: '2030-02-10', receivedAt: '2030-02-14', evidenceState: 'confirmed' },
    { label: '기준일 없음', value: 43, receivedAt: '2030-02-14', evidenceState: 'unverified' },
    { label: '명시된 시간대', value: 44, asOf: '2030-02-13T16:00:00Z', evidenceState: 'confirmed' },
  ] });
  const { markdown } = renderBriefMarkdown(plan);
  assert.match(markdown, /과거 기준 \| 42 \| 확인 \| 2030-02-10/);
  assert.match(markdown, /기준일 없음 \| 43 \| 미확인 \| 미확인/);
  assert.match(markdown, /2030-02-14 01:00:00/);
  assert.match(markdown, /한국시간/);
  assert.equal(plan.content.facts[1].asOf, undefined);
  assert.equal(plan.content.facts[2].asOf, '2030-02-13T16:00:00Z');
});

test('report sequence is conclusion, action, evidence, next conditions, and linked sources', () => {
  const plan = buildVisualPlan({
    title: '합성 점검', conclusion: '결론 문장',
    actions: [{ text: '행동 문장', sourceRefs: ['test-source'] }],
    tables: [{ columns: [{ key: 'check', label: '확인 항목' }], rows: [{ check: '근거 문장' }] }],
    sections: [{ heading: '추가 근거', body: '기록과 실행은 별개입니다.' }],
    nextConditions: ['조건 문장'],
    sourceLinks: [{ id: 'test-source', label: '원자료', url: 'https://example.com/evidence' }],
    participatingAssistants: ['점검비서'],
  });
  const { markdown } = renderBriefMarkdown(plan);
  const positions = ['결론 문장', '### 오늘 행동', '근거 문장', '### 다음 확인 조건', '### 출처'].map(text => markdown.indexOf(text));
  assert.ok(positions.every((value, index) => value >= 0 && (index === 0 || value > positions[index - 1])));
  assert.match(markdown, /🏴‍☠️ 점검비서/);
  assert.match(markdown, /\[원자료\]\(https:\/\/example\.com\/evidence\)/);
});

test('daily briefs show at most three supplied actions and retain the complete input model', () => {
  const actions = ['검토 A', '검토 B', '검토 C', '검토 D'];
  const plan = buildVisualPlan({ actions }, selectVisualLayout({ purpose: 'today' }));
  const result = renderBriefMarkdown(plan);
  assert.equal(result.validation.shownActionCount, 3);
  assert.equal(result.validation.omittedActionCount, 1);
  assert.doesNotMatch(result.markdown, /검토 D/);
  assert.deepEqual(plan.content.actions, actions);
  const other = renderBriefMarkdown(buildVisualPlan({ actions }, selectVisualLayout({ purpose: 'preparation' })));
  assert.equal(other.validation.shownActionCount, 4);
});

test('execution signals remain text and are not promoted to completion statuses', () => {
  const { markdown, illustrationStatus, saveStatus } = renderBriefMarkdown(buildVisualPlan({
    conclusion: '조건 신호 확인',
    facts: [{ label: '계산 결과', value: '작성 완료', evidenceState: 'confirmed' }],
    nextConditions: ['실제 실행 결과는 확인 필요'],
  }));
  assert.match(markdown, /실제 실행 결과는 확인 필요/);
  assert.doesNotMatch(markdown, /지급 완료|배포 완료|매도 완료|동작 확인 완료/);
  assert.equal(illustrationStatus, 'not_rendered');
  assert.equal(saveStatus, 'not_requested');
});

test('content cannot inject Markdown structure, HTML, or executable links', () => {
  const dangerous = '값 | <script>alert(1)</script>\n# 잘못된 제목\n[클릭](javascript:alert(1))';
  const plan = buildVisualPlan({
    conclusion: dangerous,
    tables: [{ columns: [{ key: 'value', label: '값' }], rows: [{ value: dangerous }] }],
    sourceLinks: [
      { id: 'bad', label: '문제 링크', url: 'javascript:alert(1)' },
      { id: 'credentials', label: '자격증명 URL', url: 'https://user:secret@example.com/' },
      { id: 'good', label: '정상 링크', url: 'https://example.com/a(b)' },
    ],
  });
  const result = renderBriefMarkdown(plan);
  assert.doesNotMatch(result.markdown, /<script>/);
  assert.doesNotMatch(result.markdown, /\n# 잘못된 제목/);
  assert.doesNotMatch(result.markdown, /\]\(javascript:/);
  assert.doesNotMatch(result.markdown, /user:secret/);
  assert.match(result.markdown, /&lt;script&gt;/);
  assert.match(result.markdown, /https:\/\/example\.com\/a%28b%29/);
  assert.equal(result.validation.issues.filter(issue => issue.code === 'INVALID_SOURCE_URL').length, 2);
});

test('missing or duplicate source references are visible and never treated as verified links', () => {
  const result = renderBriefMarkdown(buildVisualPlan({
    actions: [{ text: '근거 검토', sourceRefs: ['missing'] }],
    sourceLinks: [{ id: 'same', label: '첫 자료', url: 'https://example.com/a' }, { id: 'same', label: '다른 자료', url: 'https://example.com/b' }],
  }));
  assert.match(result.markdown, /출처 확인 필요/);
  assert.ok(result.validation.issues.some(issue => issue.code === 'DUPLICATE_SOURCE_ID'));
  assert.ok(result.validation.issues.some(issue => issue.code === 'MISSING_SOURCE_REFERENCE'));
  assert.equal(result.validation.externalLinksVerified, false);
});

test('source URLs with token, secret, or API key parameters are withheld without echoing credentials', () => {
  const urls = [
    'https://example.com/?token=synthetic-token-value',
    'https://example.com/?client_secret=synthetic-client-value',
    'https://example.com/?apiKey=synthetic-api-value',
    'https://example.com/#access_token=synthetic-fragment-value',
    'https://example.com/?api%4Bey=synthetic-encoded-value',
  ];
  const result = renderBriefMarkdown(buildVisualPlan({
    sourceLinks: urls.map((url, index) => ({ id: `fixture-${index}`, label: `자료 ${index}`, url })),
  }));
  assert.equal(result.validation.issues.filter(issue => issue.code === 'INVALID_SOURCE_URL').length, urls.length);
  assert.doesNotMatch(result.markdown, /synthetic-(token|client|api|fragment|encoded)-value/);
  assert.match(result.markdown, /링크 확인 필요/);
});

test('absent optional fields produce useful text without fabricating tasks, participants, or stored files', () => {
  const plan = buildVisualPlan({}, selectVisualLayout({ simpleRequest: true }));
  const result = renderBriefMarkdown(plan);
  assert.equal(plan.providerRequest, null);
  assert.equal(result.renderMode, 'plain_text');
  assert.equal(result.markdown, '확인 가능한 내용이 없습니다.\n');
  assert.doesNotMatch(result.markdown, /🏴‍☠️|오늘 행동|저장 완료|모두 완료/);
  assert.equal(result.validation.valid, true);
});
