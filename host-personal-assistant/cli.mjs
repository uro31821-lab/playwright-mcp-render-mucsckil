#!/usr/bin/env node
/** Explicit local JSON input -> result on stdout. No implicit file discovery,
 * overwrites, saved preferences, network access, or external execution. */
import {readFile} from 'node:fs/promises';
import {runPersonalAssistant, MODES} from './runtime.mjs';

const args = process.argv.slice(2);
const usage = `JH personal assistant (independent development module)\n\n` +
  `node host-personal-assistant/cli.mjs --input request.json [--context private-context.json] [--format json|markdown]\n` +
  `Use --input - to read JSON from stdin. Modes: ${MODES.join(', ')}\n`;
try {
  if (args.includes('--help')) { process.stdout.write(usage); }
  else {
    const options = {};
    for (let i = 0; i < args.length; i += 2) {
      if (!['--input', '--context', '--format'].includes(args[i]) || !args[i + 1] || options[args[i]]) {
        throw Object.assign(new Error('PERSONAL_CLI_ARGUMENTS_INVALID'), {code: 'PERSONAL_CLI_ARGUMENTS_INVALID'});
      }
      options[args[i]] = args[i + 1];
    }
    if (!options['--input'] || !['json', 'markdown'].includes(options['--format'] ?? 'json')) {
      throw Object.assign(new Error('PERSONAL_CLI_INPUT_REQUIRED'), {code: 'PERSONAL_CLI_INPUT_REQUIRED'});
    }
    async function stdin() {
      let content = '';
      for await (const chunk of process.stdin) {
        content += chunk;
        if (content.length > 2_000_000) throw Object.assign(new Error('PERSONAL_CLI_INPUT_TOO_LARGE'), {code: 'PERSONAL_CLI_INPUT_TOO_LARGE'});
      }
      return content;
    }
    const requestText = options['--input'] === '-' ? await stdin() : await readFile(options['--input'], 'utf8');
    const contextText = options['--context'] ? await readFile(options['--context'], 'utf8') : '{}';
    if (requestText.length > 2_000_000 || contextText.length > 2_000_000) {
      throw Object.assign(new Error('PERSONAL_CLI_INPUT_TOO_LARGE'), {code: 'PERSONAL_CLI_INPUT_TOO_LARGE'});
    }
    const result = runPersonalAssistant(JSON.parse(requestText), JSON.parse(contextText));
    process.stdout.write(options['--format'] === 'markdown' ? result.markdown + '\n' : JSON.stringify(result, null, 2) + '\n');
  }
} catch (error) {
  // Do not echo a private input, filesystem path, stack, or source content.
  process.stderr.write(JSON.stringify({ok: false, code: error.code ?? 'PERSONAL_CLI_INVALID_JSON_OR_INPUT'}) + '\n');
  process.exitCode = 1;
}
