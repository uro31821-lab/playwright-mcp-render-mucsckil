/** Build a detached candidate from the observed JH source. Never edit the
 * installed plugin, change its version, publish it, or apply it to a server. */
import {cp, lstat, mkdir, readFile, readdir, realpath, writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {basename, dirname, isAbsolute, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = new URL('./', import.meta.url);
const pin = JSON.parse(await readFile(new URL('hub-source.json', root), 'utf8'));
const digest = value => createHash('sha256').update(value).digest('hex');
const fail = code => { throw Object.assign(new Error(code), {code}); };
const modules = ['runtime.mjs', 'host-adapter.mjs', 'context-reader.mjs', 'response.mjs', 'followup-host.mjs', 'jh-hub-entry.mjs',
  'evidence.mjs', 'investment.mjs', 'finance.mjs', 'reviews.mjs', 'visuals.mjs'];
const inside = (parent, child) => { const path = relative(parent, child); return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path)); };
async function rejectSymlinks(directory) {
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    if (entry.isSymbolicLink()) fail('PERSONAL_CANDIDATE_SOURCE_SYMLINK');
    if (entry.isDirectory()) await rejectSymlinks(resolve(directory, entry.name));
  }
}
async function plannedRealPath(path) {
  let ancestor = path;
  const missing = [];
  while (true) {
    try { return resolve(await realpath(ancestor), ...missing); }
    catch (error) {
      if (error.code !== 'ENOENT' || dirname(ancestor) === ancestor) throw error;
      missing.unshift(basename(ancestor)); ancestor = dirname(ancestor);
    }
  }
}
function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) fail('PERSONAL_HUB_PATCH_ANCHOR_CHANGED');
  return source.replace(before, after);
}

export function patchHubCli(source) {
  if (digest(source) !== pin.sourceFiles['jh-assistant-hub/scripts/cli.mjs']) fail('PERSONAL_HUB_SOURCE_CHANGED');
  let text = "import {attachPersonalAssistant,bindPersonalAssistantSnapshot,continuePersonalAssistant} from './personal-assistant/jh-hub-entry.mjs';\n" + source;
  text = replaceOnce(text,
    'createTaskStore, validateTaskStore, applyTaskEvent, listTasks, getTask, resolveMenuSelection }',
    'createTaskStore, validateTaskStore, applyTaskEvent, listTasks, getTask, resolveMenuSelection, feedDayKst }');
  text = replaceOnce(text, 'function assignmentPlan(input,host) {',
    "const personalTaskApi={validateTaskStore,feedDayKst,applyTaskEvent,getTask,resolveMenuSelection};\nfunction personalRead(plan,input,host) {\n  return attachPersonalAssistant(plan,input,host,{taskApi:personalTaskApi});\n}\n\nfunction assignmentPlan(input,host) {");
  text = replaceOnce(text, "  'ordinary.route': ['input'],",
    "  'ordinary.route': ['input'],\n  'ordinary.personal_followup': ['input'],");
  text = replaceOnce(text, "    case 'ordinary.route': {",
    "    case 'ordinary.personal_followup': {\n      ordinaryBinding(request.input);\n      host?.checkManagedTask?.(request.input);\n      return continuePersonalAssistant(request.input,host,{taskApi:personalTaskApi,planRoute:input=>assignmentPlan(input,host)});\n    }\n    case 'ordinary.route': {");
  text = replaceOnce(text,
    'return observedStep(request,observeOrdinaryDispatch(request,host,()=>assignmentPlan(request.input,host)),host);',
    'return personalRead(observedStep(request,observeOrdinaryDispatch(request,host,()=>assignmentPlan(request.input,host)),host),request.input,host);');
  // The existing single-task trial branch remains unchanged and is not a route
  // to this reader. There is no new mutation or trial API.
  text = replaceOnce(text, "  } else if (mode==='management') {",
    "  } else if (mode==='personal-assistant') {\n    if (!['ordinary.route','ordinary.personal_followup'].includes(request?.op)) fail('PERSONAL_HUB_READ_OPERATION_REQUIRED');\n    const snapshot=await readJson(createReadStream(null,{fd:3,autoClose:false}));\n    host=bindPersonalAssistantSnapshot(snapshot);\n  } else if (mode==='management') {");
  text = replaceOnce(text, "    case '--management-host': run=main('management'); break;",
    "    case '--personal-assistant-host': run=main('personal-assistant'); break;\n    case '--management-host': run=main('management'); break;");
  return text;
}

const hubInstructions = "\n\n## 현재 개인 업무 자료로 점검하기\n\n오늘 할 일·이번 주 점검·이번 달 점검·매출 분석은 [개인 업무의 기존 호스트 연결](references/personal-assistant.md)을 따른다. 현재 발화의 뜻을 확정한 뒤 기존 주담당을 유지하고 `ordinary.route`의 `input.personalAssistant`에 범위를 전달한다. 개발·기능 설명·인용·중지·다른 전문 업무의 짧은 후속에는 이 읽기를 시작하지 않는다. 반환 본문은 기존 `ordinary.reply` 검사로 연결하며 준비된 결과를 실제 표시·장부 저장으로 보고하지 않는다.\n";
const routingInstructions = `\n\n## 개인 업무의 확인된 자료 사용\n\n“오늘 할 일”, “이번 주 점검”, “이번 달 점검”은 기존 비서관리비서 배정을, 매출 분석은 기존 매출비서 배정을 유지하며 [개인 업무 호스트 연결](../jh-assistant-hub/references/personal-assistant.md)의 읽기 경로를 쓴다. 호스트가 요청의 뜻을 해석한 뒤에만 today/week/month/revenue를 지정한다. 열비서·카비서 등 진행 중인 다른 업무의 “오늘/계속/2번”을 이 기능으로 가로채지 않는다. 현재 질문의 선택지는 같은 질문·대화·요청의 선택 계약으로 확인한다.\n`;

export async function buildHubCandidate({baseSkillsRoot, outputSkillsRoot}) {
  if (!isAbsolute(baseSkillsRoot ?? '') || !isAbsolute(outputSkillsRoot ?? '')) fail('PERSONAL_CANDIDATE_ABSOLUTE_PATH_REQUIRED');
  const base = await realpath(baseSkillsRoot);
  // Resolve the nearest existing ancestor before creating any directories: an
  // alias outside the source must not make mkdir write inside the live source.
  const output = await plannedRealPath(resolve(outputSkillsRoot));
  if (inside(base, output) || inside(output, base) || output.split(sep).includes('.codex')) fail('PERSONAL_CANDIDATE_MUST_BE_DETACHED');
  try { await lstat(output); fail('PERSONAL_CANDIDATE_ALREADY_EXISTS'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  // A copied symlink could otherwise make a later write change the source or
  // another path outside this detached candidate. Reject before copying.
  await rejectSymlinks(base);
  const bytes = {};
  for (const [path, expected] of Object.entries(pin.sourceFiles)) {
    bytes[path] = await readFile(resolve(base, path));
    if (digest(bytes[path]) !== expected) fail('PERSONAL_HUB_SOURCE_CHANGED');
  }
  const code = {};
  for (const name of modules) code[name] = await readFile(new URL(name, root), 'utf8');
  code['finance.mjs'] = replaceOnce(code['finance.mjs'],
    "'../jh-server/owner-setup/a2ui/vendor/revenue-v466.mjs'", "'../../../jh-maechul-biseo/scripts/revenue.mjs'");
  const patched = patchHubCli(bytes['jh-assistant-hub/scripts/cli.mjs'].toString());
  const flow = await readFile(new URL('HUB_INTEGRATION.md', root), 'utf8');
  await mkdir(dirname(output), {recursive: true});
  const realParent = await realpath(dirname(output));
  if (inside(base, realParent) || realParent.split(sep).includes('.codex')) fail('PERSONAL_CANDIDATE_MUST_BE_DETACHED');
  await cp(base, output, {recursive: true, errorOnExist: true, force: false, dereference: false});
  const target = resolve(output, 'jh-assistant-hub/scripts/personal-assistant');
  await mkdir(target, {recursive: false});
  const producedFiles = {};
  const put = async (path, content) => {
    const file = resolve(output, path);
    if (!inside(output, await realpath(dirname(file)))) fail('PERSONAL_CANDIDATE_TARGET_ESCAPE');
    await writeFile(file, content, {flag: constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW});
    producedFiles[path] = digest(content);
  };
  for (const [name, content] of Object.entries(code)) await put(`jh-assistant-hub/scripts/personal-assistant/${name}`, content);
  await put('jh-assistant-hub/scripts/cli.mjs', patched);
  await put('jh-assistant-hub/SKILL.md', bytes['jh-assistant-hub/SKILL.md'].toString() + hubInstructions);
  await put('jh-natural-assistant-routing/SKILL.md', bytes['jh-natural-assistant-routing/SKILL.md'].toString() + routingInstructions);
  await put('jh-assistant-hub/references/personal-assistant.md', flow);
  for (const [path, expected] of Object.entries(pin.sourceFiles))
    if (digest(await readFile(resolve(base, path))) !== expected) fail('PERSONAL_HUB_SOURCE_CHANGED_DURING_BUILD');
  const manifest = {schema: 'jh.personal-assistant.hub-candidate.v1', basedOn: pin,
    effects: {installed: false, merged: false, published: false, existingSourceModified: false}, producedFiles};
  await writeFile(resolve(output, 'personal-assistant-candidate.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 4 || args[0] !== '--base-skills' || args[2] !== '--output') fail('PERSONAL_CANDIDATE_ARGUMENTS');
    const result = await buildHubCandidate({baseSkillsRoot: args[1], outputSkillsRoot: args[3]});
    process.stdout.write(JSON.stringify({ok: true, files: Object.keys(result.producedFiles).length, effects: result.effects}) + '\n');
  } catch (error) {
    process.stderr.write(JSON.stringify({ok: false, code: error.code ?? 'PERSONAL_CANDIDATE_FAILED'}) + '\n');
    process.exitCode = 1;
  }
}
