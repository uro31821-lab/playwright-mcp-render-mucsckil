#!/usr/bin/env node
import { runLocalDemo } from './demo.mjs';
import { FileRunStore } from './store.mjs';
import { GoalRuntime } from './runtime.mjs';
import { join } from 'node:path';

const [command, ...args] = process.argv.slice(2);
function option(name) {
  const index = args.indexOf(name);
  if (index < 0 || !args[index + 1] || args[index + 1].startsWith('--'))
    throw new Error(`Missing ${name}`);
  return args[index + 1];
}
try {
  let result;
  if (command === 'demo') {
    const report = await runLocalDemo(option('--directory'));
    result = { ...report.summary, metrics: report.metrics, background: report.background,
      deliverable: report.deliverable, executionEnvironment: 'local-development-files' };
  } else if (command === 'inspect') {
    const runtime = new GoalRuntime({ store: new FileRunStore(join(option('--directory'), 'state')) });
    const report = await runtime.inspect(option('--owner'), option('--goal'));
    result = { ...report.summary, metrics: report.metrics, background: report.background };
  } else throw new Error('Usage: cli.mjs demo --directory PATH | inspect --directory PATH --owner ID --goal ID');
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} catch (cause) {
  process.stderr.write(JSON.stringify({ status: 'failed', code: cause.code ?? 'GOAL_CLI_ERROR', message: cause.message }) + '\n');
  process.exitCode = 1;
}
