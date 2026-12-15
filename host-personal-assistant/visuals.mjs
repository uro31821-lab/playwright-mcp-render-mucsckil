/**
 * Personal-assistant presentation contract.
 *
 * Pure planning and Markdown rendering only. Existing visual templates, image
 * generation, persistence and screen control belong to explicit host adapters.
 * A provider being available is never evidence that an illustration was made.
 */

export const VISUAL_LAYOUTS = Object.freeze([
  { id: 'infographic', label: '인포그래픽', purpose: '여러 핵심 정보 요약' },
  { id: 'four_panel_comic', label: '4컷 툰', purpose: '상황·문제·해결·행동 이야기' },
  { id: 'mindmap', label: '마인드맵', purpose: '개념·인물·주제 관계' },
  { id: 'dashboard', label: '대시보드', purpose: '여러 지표와 상태 점검' },
  { id: 'advertisement', label: '광고형', purpose: '한 가지 안내 강조' },
  { id: 'easy_explanation', label: '쉬운 설명', purpose: '어려운 내용의 비유 설명' },
  { id: 'timeline', label: '시간순', purpose: '사건·일정·진행 경과' },
  { id: 'note', label: '노트', purpose: '독서·공부·기록' },
  { id: 'sticky_notes', label: '포스트잇', purpose: '아이디어·짧은 메모' },
  { id: 'flowchart', label: '흐름도', purpose: '절차와 조건 분기' },
  { id: 'comparison', label: '비교', purpose: '선택지 조건·장단점·가격' },
  { id: 'one_page_report', label: '한장 보고서', purpose: '결론·근거·다음 행동' },
  { id: 'matrix', label: '매트릭스', purpose: '여러 기준의 교차 비교' },
  { id: 'question_answer', label: '질문답변', purpose: '반복 질문과 짧은 답' },
  { id: 'checklist', label: '체크리스트', purpose: '준비·점검·실행 항목' },
  { id: 'key_message', label: '핵심 메시지', purpose: '가장 중요한 결론 한 가지' },
].map(Object.freeze));

const LAYOUT_BY_ID = new Map(VISUAL_LAYOUTS.map(layout => [layout.id, layout]));
const LAYOUT_BY_LABEL = new Map(VISUAL_LAYOUTS.map(layout => [layout.label, layout]));
const PURPOSE_LAYOUT = Object.freeze({
  summary: 'infographic', overview: 'infographic', story: 'four_panel_comic',
  relationship: 'mindmap', relationships: 'mindmap', concept: 'mindmap',
  metrics: 'dashboard', status: 'dashboard', revenue: 'dashboard',
  weekly: 'dashboard', weekly_review: 'dashboard', monthly: 'dashboard', monthly_review: 'dashboard',
  announcement: 'advertisement', explain: 'easy_explanation', explanation: 'easy_explanation',
  chronology: 'timeline', schedule: 'timeline', reading: 'note', study: 'note',
  ideas: 'sticky_notes', brainstorm: 'sticky_notes', procedure: 'flowchart', workflow: 'flowchart',
  compare: 'comparison', options: 'comparison', report: 'one_page_report',
  criteria: 'matrix', qa: 'question_answer', faq: 'question_answer',
  preparation: 'checklist', today: 'checklist', today_tasks: 'checklist',
  daily: 'checklist', daily_review: 'checklist', message: 'key_message',
  '오늘 할 일': 'checklist', '오늘 정리': 'checklist',
  '이번 주 점검': 'dashboard', '이번 달 점검': 'dashboard',
});
const DAILY_PURPOSES = new Set(['today', 'today_tasks', 'daily', 'daily_review', '오늘 할 일', '오늘 정리']);
const STATUS_LABELS = Object.freeze({ confirmed: '확인', estimated: '추정', unverified: '미확인' });
const DESIGN_MOTIFS = Object.freeze(['캐릭터 삽화', '해적선', '바다', '밀짚모자', '보물지도', '현상수배 포스터', '해적 깃발', '보물상자', '전보벌레', '양피지', '말풍선']);
const CONTENT_ARRAY_FIELDS = Object.freeze([
  'actions', 'tables', 'facts', 'sections', 'nextConditions', 'sourceLinks', 'participatingAssistants',
]);

function assertRecord(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new TypeError(`${name} must be an object`);
}

function array(value) { return Array.isArray(value) ? value : []; }
function has(object, key) { return object != null && Object.hasOwn(object, key); }
function nonempty(value) { return typeof value === 'string' && value.trim().length > 0; }

/** Explicit layout wins. plain_text is an output mode, never a 17th template. */
export function selectVisualLayout(request = {}) {
  assertRecord(request, 'request');
  const purpose = typeof (request.purpose ?? request.intent) === 'string'
    ? (request.purpose ?? request.intent).trim().toLowerCase() : '';
  const requested = request.requestedLayout ?? request.layoutId ?? request.layout;
  let layout = null;
  let reason;
  let explicit = false;
  if (requested !== undefined && requested !== null && requested !== '') {
    if (typeof requested !== 'string') throw new TypeError('requestedLayout must be a string');
    explicit = true;
    const key = requested.trim();
    if (key === 'plain_text') reason = 'explicit_plain_text';
    else {
      layout = LAYOUT_BY_ID.get(key) ?? LAYOUT_BY_LABEL.get(key);
      if (!layout) throw new RangeError(`Unknown visual layout: ${key}`);
      reason = 'explicit_layout';
    }
  } else if (request.requestedVisual === false || request.visualRequested === false ||
    ((request.simpleRequest === true || request.simple === true) &&
      request.requestedVisual !== true && request.visualRequested !== true)) {
    reason = 'simple_or_text_request';
  } else {
    layout = LAYOUT_BY_ID.get(purpose) ?? LAYOUT_BY_LABEL.get(purpose) ??
      LAYOUT_BY_ID.get(PURPOSE_LAYOUT[purpose]);
    reason = layout ? 'purpose_match' : 'default_report';
    layout ??= LAYOUT_BY_ID.get('one_page_report');
  }
  return {
    layoutId: layout?.id ?? null,
    label: layout?.label ?? '간결한 글',
    reason, explicit, purpose,
    visualRequested: Boolean(layout),
  };
}

function normalizeSelection(selection) {
  if (selection === undefined || selection === null) return selectVisualLayout();
  if (typeof selection === 'string') return selectVisualLayout({ requestedLayout: selection });
  assertRecord(selection, 'selection');
  if (selection.layoutId === null) return {
    ...selectVisualLayout({ purpose: selection.purpose, requestedLayout: 'plain_text' }),
    explicit: selection.explicit === true,
  };
  if (selection.layoutId !== undefined) {
    const canonical = selectVisualLayout({ requestedLayout: selection.layoutId, purpose: selection.purpose });
    return { ...canonical, explicit: selection.explicit === true, reason: selection.reason ?? canonical.reason };
  }
  return selectVisualLayout(selection);
}

/**
 * capabilities is descriptive only: neither callbacks nor external tools run.
 * Existing templates require a matching layout, an ID, and an evidence ref.
 * Their presence prepares a request but does not mean rendering succeeded.
 */
export function buildVisualPlan(content = {}, selection, capabilities = {}) {
  assertRecord(content, 'content');
  assertRecord(capabilities, 'capabilities');
  const selected = normalizeSelection(selection);
  const exactContent = structuredClone(content);
  const matchingTemplate = array(capabilities.templates).find(template =>
    template && template.layoutId === selected.layoutId && nonempty(template.id) &&
    template.verified === true && nonempty(template.evidenceRef));
  const designRequirement = {
    style: 'one_piece_manga_infographic',
    preserveExistingTemplate: true,
    layoutCatalogVersion: '3.2',
    templateId: matchingTemplate?.id ?? null,
    templateEvidenceRef: matchingTemplate?.evidenceRef ?? null,
    templateEvidenceProvided: Boolean(matchingTemplate),
    motifs: [...DESIGN_MOTIFS],
    illustrationsRequiredForStyleCompletion: true,
    emojiOrGenericCardsAreNotStyleCompletion: true,
    accuracyBeforeDecoration: true,
    statusTextRequiredWithColor: true,
    referencePolicy: 'exact_asset_when_available_otherwise_confirmed_written_style',
    writtenStyle: {
      reference: 'JH GPT inline visual output v3.4; user-confirmed v3.2 design contract',
      character: '밀짚모자 해적 캐릭터 삽화',
      setting: '푸른 바다와 배',
      panels: '양피지 또는 나무 프레임',
      accents: '절제된 지도와 보물 장식',
      typography: '크게 읽히는 한국어 글씨',
      exactReferenceReproductionClaimed: false,
    },
  };
  const providerRequest = selected.layoutId === null ? null : {
    status: 'planned_only',
    operation: matchingTemplate ? 'render_existing_template' : 'generate_from_confirmed_written_style',
    layoutId: selected.layoutId,
    layoutLabel: selected.label,
    templateId: matchingTemplate?.id ?? null,
    existingTemplateRequired: false,
    styleReference: structuredClone(designRequirement.writtenStyle),
    style: designRequirement.style,
    designMotifs: [...DESIGN_MOTIFS],
    target: 'chat_inline',
    preserveRightPane: true,
    launchSeparateAndroidApp: false,
    autoExecute: false,
    providerAvailable: capabilities.imageGenerationAvailable === true || capabilities.templateRendererAvailable === true,
    accuracyRequirements: {
      preserveTextNumbersUnitsSourcesAndEvidenceStates: true,
      authoritativeTextOrTableRequired: true,
      neverTreatImageTextAsVerifiedData: true,
    },
    content: structuredClone(exactContent),
  };
  const limitations = selected.layoutId === null ? [] : [matchingTemplate
    ? '기존 템플릿을 이용할 출력 계획을 준비했습니다. 실제 삽화는 아직 생성하지 않았습니다.'
    : '확정된 원피스 서술형 스타일로 출력 계획을 준비했습니다. 실제 삽화는 아직 생성하지 않았으며 정확한 내용은 본문과 표로 제공합니다.'];
  return {
    schemaVersion: '1.0', timezone: 'Asia/Seoul',
    selectedLayout: selected.layoutId, selection: selected, content: exactContent,
    renderMode: selected.layoutId === null ? 'plain_text' : 'markdown_fallback',
    designRequirement, providerRequest,
    illustrationStatus: 'not_rendered', saveStatus: 'not_requested',
    screenControlStatus: 'not_performed', limitations,
  };
}

function scalarText(value) {
  if (value === null || value === undefined) return '미확인';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  if (Array.isArray(value)) return value.map(scalarText).join(' · ');
  if (typeof value === 'object') {
    if (has(value, 'displayValue') || has(value, 'value')) {
      const result = factValue(value);
      const state = STATUS_LABELS[value.evidenceState ?? value.state];
      return state ? `${result} (${state})` : result;
    }
    return JSON.stringify(value);
  }
  return '미확인';
}

// Content is plain text; only this module supplies Markdown structural syntax.
function escapeText(value) {
  return scalarText(value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\`*_\[\]{}()!#|~$]/g, '\\$&')
    .replace(/^(\s*)([-+])/gm, '$1\\$2')
    .replace(/^(\s*\d+)\./gm, '$1\\.');
}

function cell(value) { return escapeText(value).replace(/\r?\n/g, ' / '); }

function factValue(fact) {
  const raw = has(fact, 'displayValue') ? fact.displayValue : fact.value;
  const text = scalarText(raw);
  if (raw === null || raw === undefined) return text;
  const unit = typeof fact.unit === 'string' ? fact.unit.trim() : '';
  return unit && !text.endsWith(unit) ? `${text} ${unit}` : text;
}

function displayAsOf(value) {
  if (value === null || value === undefined || value === '') return '미확인';
  if (typeof value !== 'string') return scalarText(value);
  // Convert only timestamps with an explicit zone. Date-only values stay dates.
  const iso = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!iso) return value;
  const [, year, month, day, hour, minute, second = '0'] = iso;
  const monthNumber = Number(month), dayNumber = Number(day);
  const days = new Date(Date.UTC(Number(year), monthNumber, 0)).getUTCDate();
  const instant = new Date(value);
  if (monthNumber < 1 || monthNumber > 12 || dayNumber < 1 || dayNumber > days ||
    Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59 || Number.isNaN(instant.getTime())) return value;
  const formatted = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(instant);
  return `${formatted} (한국시간)`;
}

function safeLink(url) {
  if (typeof url !== 'string' || !url || /[\u0000-\u0020\u007f]/.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (!['https:', 'http:', 'sandbox:'].includes(parsed.protocol) || parsed.username || parsed.password) return null;
    if (parsed.protocol === 'sandbox:' && (parsed.hostname || !parsed.pathname.startsWith('/'))) return null;
    if (parsed.protocol !== 'sandbox:' && !parsed.hostname) return null;
    if (parsed.protocol !== 'sandbox:' && !/^https?:\/\//i.test(url)) return null;
    const sensitiveKey = /(?:token|secret|api[_-]?key|password|passwd|authorization|credential|signature)/i;
    const fragmentParams = new URLSearchParams(parsed.hash.slice(1));
    if ([...parsed.searchParams.keys(), ...fragmentParams.keys()].some(key => sensitiveKey.test(key))) return null;
    return url.replace(/[()<>]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  } catch { return null; }
}

function sourceRegistry(content, issues) {
  const sources = new Map();
  for (const [index, source] of array(content.sourceLinks).entries()) {
    if (!source || typeof source !== 'object' || !nonempty(source.id)) {
      issues.push({ code: 'INVALID_SOURCE', path: `sourceLinks[${index}]` });
      continue;
    }
    if (sources.has(source.id)) {
      issues.push({ code: 'DUPLICATE_SOURCE_ID', path: `sourceLinks[${index}].id` });
      continue;
    }
    const url = safeLink(source.url);
    if (!url) issues.push({ code: 'INVALID_SOURCE_URL', path: `sourceLinks[${index}].url` });
    const label = nonempty(source.label) ? source.label : source.id;
    sources.set(source.id, { ...source, link: url ? `[${cell(label)}](${url})` : `${cell(label)} (링크 확인 필요)` });
  }
  return sources;
}

function sourceSuffix(refs, sources, issues, path) {
  const list = array(refs);
  if (!list.length) return '';
  const links = list.map(ref => {
    const source = sources.get(ref);
    if (source) return source.link;
    issues.push({ code: 'MISSING_SOURCE_REFERENCE', path, sourceId: ref });
    return `${cell(ref)} (출처 확인 필요)`;
  });
  return ` — ${links.join(' · ')}`;
}

function renderTable(table, issues, tableIndex) {
  if (!table || typeof table !== 'object') {
    issues.push({ code: 'INVALID_TABLE', path: `tables[${tableIndex}]` });
    return '표 구조 확인 필요';
  }
  const columns = array(table.columns).map(column => typeof column === 'string' ? { key: column, label: column } : column);
  if (!columns.length || columns.some(column => !column || !nonempty(column.key))) {
    issues.push({ code: 'INVALID_TABLE_COLUMNS', path: `tables[${tableIndex}].columns` });
    return '표 열 정보 확인 필요';
  }
  const rows = array(table.rows);
  const lines = [
    `| ${columns.map(column => cell(column.label ?? column.key)).join(' | ')} |`,
    `| ${columns.map(() => '---').join(' | ')} |`,
    ...rows.map(row => `| ${columns.map(column => cell(has(row, column.key) ? row[column.key] : undefined)).join(' | ')} |`),
  ];
  return `${nonempty(table.title) ? `### ${escapeText(table.title)}\n\n` : ''}${lines.join('\n')}`;
}

/**
 * Produces text, not an image/file/verified screen. Link validation is syntactic;
 * callers retain responsibility for source provenance and external verification.
 */
export function renderBriefMarkdown(plan) {
  assertRecord(plan, 'plan');
  assertRecord(plan.content, 'plan.content');
  const content = plan.content;
  const blocks = [], issues = [];
  for (const key of CONTENT_ARRAY_FIELDS) {
    if (content[key] !== undefined && content[key] !== null && !Array.isArray(content[key]))
      issues.push({ code: 'INVALID_CONTENT_ARRAY', path: key });
  }
  const sources = sourceRegistry(content, issues);
  const assistants = [...new Set(array(content.participatingAssistants).filter(nonempty))];
  if (assistants.length) blocks.push(`🏴‍☠️ ${assistants.map(escapeText).join(' · ')}`);
  if (nonempty(content.title)) blocks.push(`## ${escapeText(content.title)}`);
  if (content.conclusion !== null && content.conclusion !== undefined && content.conclusion !== '')
    blocks.push(escapeText(content.conclusion));

  const actions = array(content.actions);
  const actionLimit = DAILY_PURPOSES.has(plan.selection?.purpose) ? 3 : actions.length;
  const shownActions = actions.slice(0, actionLimit);
  if (shownActions.length) {
    const items = shownActions.map((action, index) => {
      const text = typeof action === 'string' ? action : action?.text;
      return `${index + 1}. ${cell(text)}${sourceSuffix(action?.sourceRefs, sources, issues, `actions[${index}].sourceRefs`)}`;
    });
    blocks.push(`### 오늘 행동\n\n${items.join('\n')}`);
  }
  for (const [index, table] of array(content.tables).entries()) blocks.push(renderTable(table, issues, index));

  const facts = array(content.facts);
  if (facts.length) {
    const lines = ['| 항목 | 값 | 상태 | 기준일 | 근거 |', '| --- | --- | --- | --- | --- |'];
    for (const [index, rawFact] of facts.entries()) {
      const fact = rawFact && typeof rawFact === 'object' ? rawFact : {};
      if (fact !== rawFact) issues.push({ code: 'INVALID_FACT', path: `facts[${index}]` });
      const state = STATUS_LABELS[fact.evidenceState] ?? '미확인';
      if (fact.evidenceState && !STATUS_LABELS[fact.evidenceState])
        issues.push({ code: 'INVALID_EVIDENCE_STATE', path: `facts[${index}].evidenceState` });
      const reference = sourceSuffix(fact.sourceRefs ?? fact.sourceIds, sources, issues, `facts[${index}].sourceRefs`);
      lines.push(`| ${cell(fact.label ?? fact.id)} | ${cell(factValue(fact))} | ${state} | ${cell(displayAsOf(fact.asOf))} | ${reference ? reference.slice(3) : '미확인'} |`);
    }
    blocks.push(`### 근거와 확인 상태\n\n${lines.join('\n')}`);
    const assumptions = facts.flatMap(fact => array(fact?.assumptions).map(text => `- ${cell(fact.label ?? fact.id)}: ${cell(text)}`));
    if (assumptions.length) blocks.push(`추정에 사용한 가정\n\n${assumptions.join('\n')}`);
  }

  for (const [index, section] of array(content.sections).entries()) {
    if (!section || typeof section !== 'object') {
      issues.push({ code: 'INVALID_SECTION', path: `sections[${index}]` });
      continue;
    }
    const body = has(section, 'body') ? escapeText(section.body) : '확인 필요';
    blocks.push(`${nonempty(section.heading) ? `### ${escapeText(section.heading)}\n\n` : ''}${body}`);
  }
  if (array(content.nextConditions).length)
    blocks.push(`### 다음 확인 조건\n\n${content.nextConditions.map(item => `- ${cell(item)}`).join('\n')}`);
  if (sources.size) blocks.push(`### 출처\n\n${[...sources.values()].map(source => `- ${source.link}`).join('\n')}`);
  if (array(plan.limitations).length)
    blocks.push(`### 표시 범위\n\n${plan.limitations.map(escapeText).join('\n\n')}`);
  if (!blocks.length) blocks.push('확인 가능한 내용이 없습니다.');

  return {
    markdown: `${blocks.join('\n\n')}\n`,
    renderMode: plan.selectedLayout === null ? 'plain_text' : 'markdown_fallback',
    illustrationStatus: 'not_rendered', saveStatus: 'not_requested', screenControlStatus: 'not_performed',
    validation: {
      scope: 'content_and_link_syntax', externalLinksVerified: false,
      valid: issues.length === 0, issues,
      shownActionCount: shownActions.length, omittedActionCount: actions.length - shownActions.length,
    },
  };
}
