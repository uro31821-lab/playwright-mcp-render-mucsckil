/**
 * ChatGPT host bridge. The process has no connector credentials or network
 * implementation. Its authenticated parent services the allowlisted Library
 * RPCs and preserves prepared_event plus native CAS attempts before writes.
 * Host configuration is supplied separately on FD 3 or --host-config, never
 * merged from the conversation request on stdin. A logical thread is a host
 * reference, not proof of a platform authentication session.
 */
import { createInterface } from 'node:readline';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const codeOf = error => /^[A-Z][A-Z0-9_]{0,95}$/.test(error?.code ?? '') ? error.code : 'HOST_RPC_ERROR';

/**
 * Read the initial request with receive() once, then use call() for RPCs.
 * Calls are serialized so a concurrent planner cannot consume another call's
 * response. The parent replies with {callId,result} or {callId,error:{code}}.
 * This is a transport, not an authenticated tool or an authorization grant.
 */
export function createRpc(input, output, { maxLineBytes = 16 * 1024 * 1024 } = {}) {
  if (!input || !output || !Number.isSafeInteger(maxLineBytes) || maxLineBytes < 1)
    fail('HOST_RPC_STREAM_REQUIRED');
  const reader = createInterface({ input, crlfDelay: Infinity });
  const rows = reader[Symbol.asyncIterator]();
  let queue = Promise.resolve();
  let closed = false;
  const send = message => {
    if (closed) fail('HOST_RPC_CLOSED');
    output.write(JSON.stringify(message) + '\n');
  };
  async function receive() {
    if (closed) fail('HOST_RPC_CLOSED');
    const row = await rows.next();
    if (row.done || Buffer.byteLength(row.value, 'utf8') > maxLineBytes) fail('HOST_RPC_INPUT_MISSING');
    let value;
    try { value = JSON.parse(row.value); } catch { fail('HOST_RPC_INVALID_JSON'); }
    if (!record(value)) fail('HOST_RPC_OBJECT_REQUIRED');
    return value;
  }
  function call(operation, args) {
    const next = queue.then(async () => {
      if (typeof operation !== 'string' || !operation.trim() || !record(args)) fail('HOST_RPC_CALL_INVALID');
      const callId = randomUUID();
      send({ type: 'host_call', callId, operation, args });
      const reply = await receive();
      if (reply.callId !== callId) fail('HOST_RPC_REPLY_MISMATCH');
      if (Object.hasOwn(reply, 'error')) {
        const code = codeOf(reply.error);
        const error = Object.assign(new Error(code), { code });
        if (Number.isInteger(reply.error?.status)) error.status = reply.error.status;
        throw error;
      }
      if (!Object.hasOwn(reply, 'result')) fail('HOST_RPC_REPLY_MISSING');
      return reply.result;
    });
    queue = next.catch(() => {});
    return next;
  }
  return Object.freeze({
    receive, call,
    notify(type, value = {}) {
      if (typeof type !== 'string' || !/^[a-z][a-z_]*$/.test(type) || ['host_call', 'result'].includes(type) ||
          !record(value) || Object.hasOwn(value, 'type')) fail('HOST_RPC_NOTICE_INVALID');
      send({ type, ...value });
    },
    sendResult(result) { send({ type: 'result', result }); },
    close() { if (!closed) { closed = true; reader.close(); } },
  });
}

async function originalModule(path, expectedSha256) {
  if (typeof path !== 'string' || !isAbsolute(path)) fail('ORIGINAL_MODULE_PATH_REQUIRED');
  if (expectedSha256 !== undefined) {
    if (!/^[a-f0-9]{64}$/.test(expectedSha256) ||
        createHash('sha256').update(readFileSync(path)).digest('hex') !== expectedSha256)
      fail('ORIGINAL_MODULE_CHANGED');
  }
  return import(pathToFileURL(path).href);
}

function configuration(argv) {
  let bytes;
  if (argv.length === 0) bytes = readFileSync(3);
  else {
    if (argv.length !== 2 || argv[0] !== '--host-config' || !isAbsolute(argv[1])) fail('HOST_CONFIG_ARGUMENT_INVALID');
    bytes = readFileSync(argv[1]);
  }
  if (bytes.length > 2 * 1024 * 1024) fail('HOST_CONFIG_TOO_LARGE');
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); } catch { fail('HOST_CONFIG_INVALID'); }
  if (!record(value)) fail('HOST_CONFIG_INVALID');
  return value;
}

export async function runTaskCli(input, output, config) {
  const rpc = createRpc(input, output);
  try {
    if (!record(config)) fail('HOST_CONFIG_REQUIRED');
    // Read the conversation request before a journal constructor can emit RPC.
    // Otherwise that first JSON line could be consumed as a Library response.
    const request = await rpc.receive();
    if (request.op === 'review_meals') {
      if (Object.keys(request).length !== 1 || !config.mealStatement) fail('HOST_MEAL_STATEMENT_REQUIRED');
      const { reviewMeals } = await import('./meal-review.mjs');
      const result = { ok: true, status: 'statement_reviewed', review: reviewMeals(config.mealStatement) };
      rpc.sendResult(result);
      return result;
    }
    const [taskApi, hub, providerModule, hostModule] = await Promise.all([
      originalModule(config.tasksModule, config.tasksModuleSha256),
      originalModule(config.hubModule, config.hubModuleSha256),
      import('./library-task-provider.mjs'),
      import('./chatgpt-task-host.mjs'),
    ]);
    if (typeof hub.dispatch !== 'function') fail('ORIGINAL_HUB_DISPATCH_REQUIRED');
    const rawLibrary = Object.freeze({
      read: args => rpc.call('LIBRARY_READ_CURRENT', args),
      replace: args => rpc.call('LIBRARY_REPLACE_IF_VERSION', args),
    });
    let journal = null;
    if (config.taskJournalRecordFileId && ['record_progress', 'continue', 'choose_number', 'choose_confirmed', 'inspect_event'].includes(request.op)) {
      const { createJournaledTaskLibrary } = await import('./library-task-journal.mjs');
      journal = await createJournaledTaskLibrary({ library: rawLibrary, taskFileId: config.fileId,
        recordFileId: config.taskJournalRecordFileId, trustedScope: config.trustedScope });
    }
    const library = journal?.library ?? Object.freeze({ read: rawLibrary.read,
      async replace() { fail('TASK_HOST_JOURNAL_REQUIRED'); } });
    const priorAttempts = journal?.priorAttempts ?? config.priorAttempts ?? [];
    const provider = providerModule.createLibraryTaskProvider({
      taskApi, library, trustedScope: config.trustedScope, fileId: config.fileId,
      priorAttempts,
    });
    const host = hostModule.createChatGPTTaskHost({
      provider, taskApi, dispatch: hub.dispatch, trustedScope: config.trustedScope,
      available: config.available, operationsRegistry: config.operationsRegistry,
      source: config.source, allowedTransitions: config.allowedTransitions,
      verifiedEvidenceRefs: config.verifiedEvidenceRefs,
      priorAttempts, priorEvents: config.priorEvents, writesEnabled: journal !== null,
      taskBinding: journal?.taskBinding, displayedMenu: config.displayedMenu,
      confirmedSelection: config.confirmedSelection,
      resolveChoice: args => rpc.call('A2UI_CHOICE_RESOLVE',args),
      onPreparedEvent: prepared => {
        // An already recorded event is validated by the original reducer as a
        // duplicate. It must not allocate a new journal entry or native write.
        if (!prepared.previouslyRecorded) journal?.prepare(prepared);
        rpc.notify('prepared_event', prepared);
      },
    });
    if(['kms_review','kms_sync','memory_handoff','assistant_flow','sag_review','learning_review'].includes(request.op)){
      const sync=request.op==='kms_sync';
      const id=config.kmsFileId;
      if(Object.keys(request).length!==1||!id||[config.fileId,config.taskJournalRecordFileId].includes(id)||
        (sync&&config.allowEvidenceSync!==true))fail('KMS_HOST_CONTEXT_REQUIRED');
      const {reviewKms}=await import('./kms-resume.mjs');
      const api={};
      const hashes=config.knowledgeHashes;
      const root=resolve(config.tasksModule,'../ai-native/e7/references/kms/skills/jh-operational-learning/scripts');
      for(const part of ['contract','ingest','query','maintenance']){
        if(!hashes?.[part])fail('KMS_PIN_REQUIRED');
        Object.assign(api,await originalModule(resolve(root,'knowledge-'+part+'.mjs'),hashes[part]));
      }
      const options={host,scope:config.trustedScope,api,id,sync,
        readCurrent:args=>rpc.call('EVIDENCE_READ_CURRENT',args),
        store:{read:args=>rpc.call('KMS_READ',args),replace:args=>rpc.call('KMS_REPLACE_IF_VERSION',args)}};
      let result;
      if(['memory_handoff','assistant_flow','sag_review','learning_review'].includes(request.op)){
        const root=resolve(config.tasksModule,'../../../jh-ebiseo-assist/scripts');
        if(!config.memoryHashes?.context||!config.memoryHashes?.runtime)fail('MEMORY_PIN_REQUIRED');
        await originalModule(resolve(root,'context.mjs'),config.memoryHashes.context);
        const ebiseo=await originalModule(resolve(root,'installed-runtime.mjs'),config.memoryHashes.runtime);
        const {memoryHandoff}=await import('./memory-handoff.mjs');
        const flow=request.op!=='memory_handoff'?{settings:config.taskDirections,
          schedule:await originalModule(resolve(config.tasksModule,'../ai-native/e7/src/explore-schedule.mjs'),
            '34815f702697611695117ed4d6a4e7a5e138ad817b990b640c5e8bb823d7b194')}:null;
        result=await memoryHandoff({host,flow,scope:config.trustedScope,invocation:config.memoryInvocation,
          ebiseo,states:config.memoryStates,manager:host.reviewAssignment,kmsOptions:options,
          target:config.developmentTarget,getPull:args=>rpc.call('DEVELOPMENT_PULL_READ',args)});
        if(request.op==='learning_review'){
          const {reviewLearning}=await import('./learning-review.mjs');
          result=await reviewLearning({flow:result,scope:config.trustedScope,binding:config.learningReview,
            readTask:args=>rpc.call('LEARNING_TASK_READ',args),
            readContext:args=>rpc.call('LEARNING_CONTEXT_READ',args),
            readView:()=>host.run({op:'resume_view'})});
        }
        if(request.op==='sag_review'){
          if(!isAbsolute(config.reviewDirectory??''))fail('SAG_DIRECTORY_REQUIRED');
          const {reviewAssignments}=await import('./sag-replies.mjs');
          const {FileRunStore}=await import('../host-goal-execution/store.mjs');
          result=await reviewAssignments({flow:result,scope:config.trustedScope,
            config:config.assignmentReview,store:new FileRunStore(config.reviewDirectory),
            readReceipt:actor=>rpc.call('CURRENT_ROLE_RECEIPT',{actor}),
            readView:()=>host.run({op:'resume_view'})});
        }
      }else result=await reviewKms(options);
      rpc.sendResult({ok:true,...result});
      return result;
    }
    if(request.op==='resume_evidence'){
      if(Object.keys(request).length!==1)fail('RESUME_INPUT_INVALID');
      const {reviewResume}=await import('./resume-evidence.mjs');
      const result=await reviewResume(host,args=>rpc.call('EVIDENCE_READ_CURRENT',args),config.previousEvidence);
      rpc.sendResult({ok:true,...result});
      return result;
    }
    const result = await host.run(request);
    rpc.sendResult({ ok: true, ...result });
    return result;
  } catch (error) {
    rpc.sendResult({ ok: false, error: { code: codeOf(error) } });
    return { ok: false, error: { code: codeOf(error) } };
  } finally { rpc.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await runTaskCli(process.stdin, process.stdout, configuration(process.argv.slice(2)));
    if (result.ok === false) process.exitCode = 1;
  } catch (error) {
    process.stdout.write(JSON.stringify({ type: 'result', result: { ok: false, error: { code: codeOf(error) } } }) + '\n');
    process.exitCode = 1;
  }
}
