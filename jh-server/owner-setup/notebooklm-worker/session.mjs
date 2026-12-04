const UI = {
  account: /^(?:Google 계정|Google Account):/i,
  share: /^(?:노트북 공유|Share notebook)$/i,
  close: /^(?:닫기|Close)$/i,
  restricted: /^(?:제한됨|Restricted)$/i,
  owner: /^(?:소유자|Owner)$/i,
  add: /^(?:출처 추가|Add sources?)$/i,
  upload: /^(?:파일 업로드|Upload files?)$/i,
  pasted: /^(?:복사된 텍스트|Copied text|Pasted text)$/i,
  query: /^(?:쿼리 상자|Query box|Chat input)$/i,
  submit: /^(?:제출|Submit|Send)$/i,
  stop: /^(?:생성 중지|Stop generating)$/i,
  selectedSuffix: /(?: 선택$|^Select )/i,
  selectAll: /^(?:모든 출처 선택|Select all sources)$/i,
};
const normalized = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
const escapeRE = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fail = reason => { throw new Error(reason); };

export function notebookId(raw) {
  try {
    const url = new URL(raw);
    const match = /^\/(?:u\/\d{1,4}\/)?notebook\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/?$/i.exec(url.pathname);
    const keys = [...url.searchParams.keys()];
    if (url.protocol !== 'https:' || !['notebook.google.com', 'notebooklm.google.com'].includes(url.hostname) ||
        url.port || url.username || url.password || url.hash || keys.some(k => k !== 'authuser') || keys.length > 1 ||
        (keys.length && !/^\d{1,4}$/.test(url.searchParams.get('authuser')))) return null;
    return match?.[1].toLowerCase() ?? null;
  } catch { return null; }
}

// Report only the state of the first-party page shown by the browser; OAuth
// state, user ids, parameters and page content must never enter diagnostics.
export function providerPage(raw, product, expected) {
  let url;
  try {url=new URL(raw);} catch {return 'other';}
  if (url.protocol!=='https:' || url.username || url.password || url.port) return 'other';
  if (url.hostname==='accounts.google.com') {
    return /(?:^|\/)(?:accountchooser|selectaccount|chooseaccount)(?:\/|$)/i.test(url.pathname) ?
      'google_account_selection_required':'google_sign_in_required';
  }
  if (product==='gemini') return url.hostname==='gemini.google.com'?'gemini':'other';
  if (!['notebook.google.com','notebooklm.google.com'].includes(url.hostname)) return 'other';
  const target = notebookId(expected);
  if (target && notebookId(raw) === target) return 'target_notebook';
  // A first-party empty notebook opens a source chooser on the same notebook.
  // Never accept its transient query as a configured target or as readiness.
  const picker = url.searchParams.getAll('addSource');
  if (target && picker.length === 1 && picker[0] === 'true') {
    url.searchParams.delete('addSource');
    if (notebookId(url.href) === target) return 'target_source_picker';
  }
  if (/^\/(?:u\/\d+\/?)?$/.test(url.pathname)) return 'notebook_home';
  return 'other';
}

async function activeAccount(page, expected) {
  const matches = page.getByRole('button', {name:UI.account}).or(page.getByRole('link', {name:UI.account}));
  await matches.waitFor({state:'visible', timeout:12000});
  const label = await matches.getAttribute('aria-label') || await matches.getAttribute('title');
  if (!new RegExp('\\('+escapeRE(expected)+'\\)', 'i').test(label ?? '')) fail('owner_account_unverified');
}

export async function verifyOwnerPages(notebook, gemini, settings) {
  const notebookLocation = () => providerPage(notebook.url(),'notebook',settings.notebookUrl);
  const location=notebookLocation();
  const geminiLocation=providerPage(gemini.url(),'gemini');
  const categories=[location,geminiLocation];
  for (const reason of ['google_account_selection_required','google_sign_in_required','notebook_home']) {
    if (categories.includes(reason)) fail(reason);
  }
  if (!['target_notebook','target_source_picker'].includes(location) || geminiLocation !== 'gemini') fail('other_provider_page');
  await activeAccount(gemini, settings.ownerEmail);
  async function dismissSourcePicker() {
    if (notebookLocation() !== 'target_source_picker') fail('other_provider_page');
    const picker = notebook.locator('mat-dialog-container:visible')
      .filter({has:notebook.getByRole('button',{name:UI.upload})})
      .filter({has:notebook.getByRole('button',{name:UI.pasted})});
    const close = picker.getByRole('button',{name:UI.close});
    await close.waitFor({state:'visible',timeout:5000});
    if (notebookLocation() !== 'target_source_picker') fail('other_provider_page');
    await close.click({timeout:5000});
    await notebook.waitForURL(url => providerPage(url.href,'notebook',settings.notebookUrl) === 'target_notebook',{timeout:5000});
  }
  let dismissed = false;
  if (notebookLocation() === 'target_source_picker') {
    await dismissSourcePicker();
    dismissed = true;
  }
  try {
    await activeAccount(notebook, settings.ownerEmail);
  } catch (error) {
    // The welcome dialog can appear after DOMContentLoaded. Only handle an
    // observed, first-party chooser once; preserve real account failures.
    if (dismissed || error.message === 'owner_account_unverified' ||
        notebookLocation() !== 'target_source_picker') throw error;
    await dismissSourcePicker();
    await activeAccount(notebook, settings.ownerEmail);
  }
  if (notebookLocation() !== 'target_notebook') fail('other_provider_page');
  const title = await notebook.locator('input:visible').evaluateAll(inputs => inputs.map(el=>el.value));
  if (!title.includes(settings.notebookTitle)) fail('notebook_title_unverified');
  await notebook.getByRole('button', {name:UI.share}).click();
  const dialog = notebook.locator('mat-dialog-container:visible, [role="dialog"]:visible').filter({has:notebook.locator('.recipient-email')}).last();
  try {
    const row = dialog.locator('.recipient-email');
    await row.first().waitFor({state:'visible'});
    if (await row.count() !== 1 || normalized(await row.innerText()).toLowerCase() !== settings.ownerEmail.toLowerCase())
      fail('private_owner_unverified');
    const roles = (await dialog.getByRole('combobox').allInnerTexts()).map(normalized);
    if (roles.length !== 2 || !roles.some(r=>UI.restricted.test(r)) || !roles.some(r=>UI.owner.test(r))) fail('sharing_unverified');
  } finally {
    await dialog.getByRole('button', {name:UI.close}).click();
  }
}

function sourceCheckboxes(notebook) {
  return notebook.getByRole('checkbox', {name:UI.selectedSuffix});
}

async function selectOnly(notebook, name) {
  const targetRE = new RegExp('^(?:'+escapeRE(name)+' 선택|Select '+escapeRE(name)+')$','i');
  const target = notebook.getByRole('checkbox',{name:targetRE});
  await target.waitFor({state:'attached',timeout:45000});
  // Source processing and Angular rerendering can replace checkboxes and move their position.
  // Resolve each by its accessible source name, then independently check all final states.
  const checks = sourceCheckboxes(notebook);
  const names = await checks.evaluateAll(els=>els.map(el=>el.getAttribute('aria-label')));
  if (names.some(n=>!n) || new Set(names).size!==names.length || !names.some(n=>targetRE.test(n))) fail('sources_unverified');
  for (const n of names) {
    if (UI.selectAll.test(n)) continue;
    const control = notebook.getByRole('checkbox',{name:n,exact:true});
    if ((await control.isChecked()) !== targetRE.test(n)) await control.click();
  }
  const selected = await checks.evaluateAll(els=>els.filter(el=>el.checked===true||el.getAttribute('aria-checked')==='true').map(el=>el.getAttribute('aria-label')));
  const individual = selected.filter(n=>!UI.selectAll.test(n));
  if (individual.length !== 1 || !targetRE.test(individual[0])) fail('single_source_unverified');
}

const pageMarker = /^(?:(?:(?:page|페이지)\s+|p\.\s*)?\p{Nd}+(?:\s*(?:\/|of)\s*\p{Nd}+)?(?:\s*(?:쪽|페이지))?\.?|\(\p{Nd}+\)|\[\p{Nd}+\])$/iu;
const sentenceBreak = /(?<=[.!?。])\s+/u;
const wordStart = /^[\p{L}\p{M}\p{N}_]/u;
const wordEnd = /[\p{L}\p{M}\p{N}_]$/u;

function containsPassage(source, text, requireSentenceStart = false) {
  for (let at = source.indexOf(text); at !== -1; at = source.indexOf(text, at + 1)) {
    const before = source.slice(Math.max(0, at - 3), at);
    const after = source.slice(at + text.length, at + text.length + 2);
    if (wordStart.test(text) && wordEnd.test(before)) continue;
    if (wordEnd.test(text) && wordStart.test(after)) continue;
    if (!requireSentenceStart || at === 0 || /[.!?。]\s+$/u.test(before)) return true;
  }
  return false;
}

// Return only contiguous text from both the clicked citation and the input PDF.
export function originalQuote(raw, original, answer = '') {
  const lines = raw.split(/\r?\n/u).map(normalized).filter(line => line && !pageMarker.test(line));
  const body = lines.join(' ');
  if (!/[\p{L}\p{N}]/u.test(body)) return null;
  const reply = normalized(answer);
  const bodyMatches = containsPassage(original, body);
  if (bodyMatches && (!reply || containsPassage(reply, body))) return body.slice(0, 2048).trim();

  // A citation panel can add headings or wrap one sentence across multiple lines.
  // A fallback fragment needs corroboration from the reply or a full source sentence.
  const fragments = [...new Set([...body.split(sentenceBreak), ...lines.flatMap(line => line.split(sentenceBreak))])]
    .filter(text => text !== body && !pageMarker.test(text) && /[\p{L}\p{N}]/u.test(text))
    .sort((a, b) => b.length - a.length);
  const isSentence = text => /[.!?。]$/u.test(text);
  for (const text of fragments) {
    if ((text === reply || (isSentence(text) && containsPassage(reply, text))) && containsPassage(original, text))
      return text.slice(0, 2048).trim();
  }
  if (bodyMatches) return body.slice(0, 2048).trim();
  for (const text of fragments) {
    if (isSentence(text) && containsPassage(original, text, true)) return text.slice(0, 2048).trim();
  }
  return null;
}

async function collectCitations(notebook, answerNode, fileName, original, answer) {
  const buttons = answerNode.getByRole('button', {name:/^\d+\s*:/});
  const labels = await buttons.evaluateAll(els=>els.map(el=>el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText));
  const citePattern = new RegExp('^(\\d+)\\s*:\\s*'+escapeRE(fileName)+'$');
  // The provider places the source label on the inner citation chip in some releases.
  const names = await answerNode.getByRole('button', {name: citePattern}).count();
  if (!names || names > 100 || names !== labels.length) fail('source_citation_unverified');
  const citations = [];
  const citationControls = answerNode.getByRole('button', {name:citePattern});
  for (let i=0; i<names; ++i) {
    const element = citationControls.nth(i);
    const index = normalized(await element.innerText());
    await element.click();
    const panel = notebook.locator('nb-popover-content.citation-tooltip:visible');
    await panel.waitFor({state:'visible'});
    const title = normalized(await panel.locator('.citation-tooltip-title').innerText());
    if (title !== fileName) fail('source_citation_unverified');
    const body = await panel.locator('.citation-tooltip-text').innerText();
    const quote = originalQuote(body, original, answer);
    if (!quote || !/^\d+$/.test(index)) fail('source_citation_unverified');
    if (!citations.some(c=>c.title===title && c.quote===quote)) citations.push({title,quote});
    await notebook.keyboard.press('Escape');
    await panel.waitFor({state:'hidden',timeout:4000});
  }
  if (citations.length > 30) fail('source_citation_unverified');
  return citations;
}

export async function executeOnNotebook(notebook, gemini, settings, job, bytes, original) {
  if (!original) fail('original_unreadable');
  await verifyOwnerPages(notebook,gemini,settings);
  const sourceButton = notebook.getByRole('button',{name:job.fileName,exact:true});
  if (await sourceButton.count()) fail('existing_source_identity_unverified');
  await notebook.getByRole('button',{name:UI.add}).click();
  const picker = notebook.waitForEvent('filechooser',{timeout:10000});
  const [chooser] = await Promise.all([picker,notebook.getByRole('button',{name:UI.upload}).click()]);
  await chooser.setFiles({name:job.fileName,mimeType:'application/pdf',buffer:bytes},{timeout:30000});
  await sourceButton.waitFor({state:'visible',timeout:60000});
  await selectOnly(notebook,job.fileName);
  await verifyOwnerPages(notebook,gemini,settings);
  const userTurns=notebook.locator('chat-message .from-user-message-inner-content [role="heading"]');
  const baseline=await userTurns.count();
  const input=notebook.getByRole('textbox',{name:UI.query});
  await input.fill(job.question);
  await input.locator('xpath=ancestor::*[.//button[@aria-label="제출" or @aria-label="Submit" or @aria-label="Send"]][1]').first()
    .getByRole('button',{name:UI.submit}).click();
  const submitted=userTurns.nth(baseline);
  await submitted.waitFor({state:'visible',timeout:18000});
  if ((await submitted.innerText()).trim()!==job.question || await userTurns.count()!==baseline+1) fail('question_unverified');
  const response=submitted.locator('xpath=ancestor::chat-message[1]/following-sibling::*[1][self::chat-message]')
    .locator('.to-user-message-inner-content .message-text-content');
  await response.getByRole('button',{name:new RegExp('^\\d+\\s*:\\s*'+escapeRE(job.fileName)+'$')}).first()
    .waitFor({state:'visible',timeout:150000});
  await notebook.getByRole('button',{name:UI.stop}).waitFor({state:'hidden',timeout:150000});
  const body = response.locator('labs-tailwind-doc-viewer');
  const answer=(await (await body.count() === 1 ? body : response).innerText()).trim();
  if (!answer || answer.length>24000 || await userTurns.count()!==baseline+1) fail('answer_unverified');
  const citations=await collectCitations(notebook,response,job.fileName,original,answer);
  await verifyOwnerPages(notebook,gemini,settings);
  if (await userTurns.count()!==baseline+1 || notebookId(notebook.url())!==notebookId(settings.notebookUrl)) fail('notebook_changed');
  return {outcome:'completed',notebookUrl:settings.notebookUrl,notebookTitle:settings.notebookTitle,question:job.question,
    sourceSha256:job.sha256,sourceTitle:job.fileName,ownerMatched:true,restricted:true,answer,citations};
}
