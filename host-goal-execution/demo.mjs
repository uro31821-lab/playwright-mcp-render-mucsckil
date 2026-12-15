import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { GoalRuntime } from './runtime.mjs';
import { FileRunStore } from './store.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');
const sourceText = '# Example request\nPrepare a short report.\n# Completion\nRead the actual file before reporting completion.\n';

/** Local filesystem integration example; no account, model, browser or phone is contacted. */
export async function runLocalDemo(directory) {
  const root = resolve(directory);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const source = join(root, 'source.txt');
  try { await writeFile(source, sourceText, { flag: 'wx', mode: 0o600 }); }
  catch (cause) { if (cause.code !== 'EEXIST') throw cause; }
  const paths = { read: source, outline: join(root, 'outline.json'), checks: join(root, 'checks.json'),
    deliver: join(root, 'result.md') };
  const operation = (id, dependsOn) => ({ id, role: id === 'checks' ? 'evidence' : 'development', action: id,
    dependsOn, input: { source }, environmentRef: 'local-files-v1', effect: 'none', required: true });
  const tasks = [operation('read', []), operation('outline', ['read']), operation('checks', ['read']),
    operation('deliver', ['outline', 'checks'])];
  const evidenceResult = async (task, context) => {
    const content = await readFile(paths[task.id], 'utf8');
    const ref = `file:${paths[task.id]}`;
    return { output: { path: paths[task.id], sha256: digest(content) }, artifacts: [{ ref }],
      evidence: [{ criterionId: `artifact-${task.id}`, kind: 'artifact', ref,
        goalId: context.goalId, taskId: task.id, attempt: context.attempt, fingerprint: context.fingerprint }],
      participation: { mode: 'local', actor: task.role } };
  };
  const handlers = {
    read: { async execute({ task, context }) { await readFile(source, 'utf8'); return evidenceResult(task, context); } },
    outline: { async execute({ task, context }) {
      const content = await readFile(source, 'utf8');
      await writeFile(paths.outline, JSON.stringify({ headings: content.split('\n').filter(line => line.startsWith('# ')) }) + '\n', { mode: 0o600 });
      return evidenceResult(task, context);
    } },
    checks: { async execute({ task, context }) {
      const content = await readFile(source, 'utf8');
      await writeFile(paths.checks, JSON.stringify({ lines: content.trimEnd().split('\n').length,
        words: content.trim().split(/\s+/).length, sourceDigest: digest(content) }) + '\n', { mode: 0o600 });
      return evidenceResult(task, context);
    } },
    deliver: { async execute({ task, context }) {
      const outline = JSON.parse(await readFile(paths.outline, 'utf8'));
      const checks = JSON.parse(await readFile(paths.checks, 'utf8'));
      await writeFile(paths.deliver, '# Local goal execution result\n\n' +
        `- Source lines: ${checks.lines}\n- Source words: ${checks.words}\n\n` + outline.headings.join('\n') + '\n', { mode: 0o600 });
      return evidenceResult(task, context);
    } }
  };
  const review = async ({ task, result, criteria }) => {
    const ref = result.artifacts[0]?.ref;
    let passed = false;
    try {
      const actual = await readFile(paths[task.id], 'utf8');
      const currentSource = await readFile(source, 'utf8');
      passed = result.output.path === paths[task.id] && result.output.sha256 === digest(actual);
      if (task.id === 'outline') passed &&= JSON.stringify(JSON.parse(actual).headings) ===
        JSON.stringify(currentSource.split('\n').filter(line => line.startsWith('# ')));
      if (task.id === 'checks') passed &&= JSON.parse(actual).sourceDigest === digest(currentSource) &&
        JSON.parse(actual).words === currentSource.trim().split(/\s+/).length;
      if (task.id === 'deliver') passed &&= actual.includes(`Source lines: ${currentSource.trimEnd().split('\n').length}`) &&
        currentSource.split('\n').filter(line => line.startsWith('# ')).every(line => actual.includes(line));
    } catch { passed = false; }
    return { checks: criteria.map(criterion => ({ criterionId: criterion.id,
      status: passed ? 'passed' : 'failed', evidenceRefs: ref ? [ref] : [] })) };
  };
  const runtime = new GoalRuntime({ store: new FileRunStore(join(root, 'state')), handlers, review, maxConcurrency: 2 });
  try {
    await runtime.create({ goalId: 'local-demo', ownerScope: 'demo-owner', threadId: 'demo-thread',
      request: 'Read a source and prepare a checked report', constraints: ['Use local example files only'],
      allowedActions: ['read', 'outline', 'checks', 'deliver'], tasks,
      criteria: tasks.map(task => ({ id: `artifact-${task.id}`, taskId: task.id, kind: 'artifact',
        description: 'Independently read and check the real local file', required: true })) });
  } catch (cause) { if (cause.code !== 'GOAL_ALREADY_EXISTS') throw cause; }
  const report = await runtime.execute('demo-owner', 'local-demo');
  return { ...report, deliverable: paths.deliver };
}
