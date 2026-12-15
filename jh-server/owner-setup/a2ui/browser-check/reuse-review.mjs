import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const targets = {
  ops: ['mcp-counts-detail-keyboard', 'openai-reopen-scope-neutral', 'catalog-and-host-text-fallback'],
  device: ['camera-response-isolation'],
  choices: ['food-explicit-handoff', 'reservation-text-refusal'],
  handoff: ['pickle-refund-and-support', 'text-and-legacy-alternative']
};

// This is a local test decision. Browser observations cannot attest a phone or a payment.
export function reviewReuse(read, lesson, revision) {
  const held = {decision:'review_required', phone:'not_run', authorizesExecution:false};
  if (!Number.isSafeInteger(revision) || revision < 1 || lesson?.taskRevision !== revision ||
      lesson.ok !== true || lesson.readOnly !== true || lesson.authorizesExecution !== false ||
      lesson.automaticReuse !== false || lesson.activatesRule !== false ||
      lesson.operation !== 'a2ui.ops.links' || lesson.status !== 'paired_observations' ||
      lesson.previousFailure !== 'SOURCE_LINK_CLICK_TIMEOUT' || lesson.evidenceCount !== 2 ||
      lesson.explore?.decision !== 'reuse_existing_test' ||
      !['source_hit_area','open_original_once','keyboard_focus'].every(k=>Array.isArray(lesson.checks) && lesson.checks.includes(k))) return held;
  const results = [];
  for (const [name, cases] of Object.entries(targets)) {
    try {
      const bytes = read(name);
      const r = JSON.parse(bytes);
      if (r.schema !== 'JH_A2UI_'+name.toUpperCase()+'_SYNTHETIC_BROWSER_V1' ||
          r.synthetic !== true || r.realTaskData !== false || r.phoneAcceptance !== 'not_run' ||
          r.productionChanged !== false || r.hostToolCalls !== 0 || r.externalNetworkRequests !== 0 ||
          r.status !== 'passed' || r.failed !== 0 || !Array.isArray(r.cases) || r.passed !== r.cases.length ||
          new Set(r.cases.map(c=>c.id)).size !== r.passed || r.cases.some(c=>c.status !== 'passed')) throw Error();
      for (const suffix of cases) {
        const hit = r.cases.find(c=>c.id === name+'-'+suffix)?.observations?.source;
        if (hit?.returnVerified !== true || hit.actualNavigation !== false ||
            !hit.destination.startsWith('https://example.invalid/jh-a2ui/synthetic/'+(name==='handoff'?'pickle':name)+'/')) throw Error();
      }
      results.push({name, passed:r.passed, checked:cases.length, sha256:createHash('sha256').update(bytes).digest('hex')});
    } catch { results.push({name, reviewRequired:true}); }
  }
  return {...held, taskRevision:revision, results, candidate:'a2ui.source-return',
    decision:results.some(r=>r.reviewRequired) ? 'review_required' : 'retain_browser_check'};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [root, file, revision] = process.argv.slice(2);
  const result = reviewReuse(name=>readFileSync(join(root,name,'receipt.json')),
    JSON.parse(readFileSync(file)), Number(revision));
  console.log(JSON.stringify(result,null,2));
  if (result.decision === 'review_required') process.exitCode = 1;
}
