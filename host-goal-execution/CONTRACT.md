# Goal execution development contract

This independent module is based on `jh-fix3-secure-server` commit `98edbfef842fcccc30c521aea617f1aa5c3b8bce`. It adds orchestration for an existing user goal; it does not replace JH authentication, peer transport, memory stores, or effect verification. Integration into the running server is a later stage.

## Goal specification

`normalizeGoal(input)` validates and returns a JSON-only object:

```json
{
  "goalId": "goal-example",
  "ownerScope": "owner-example",
  "threadId": "thread-example",
  "request": "Prepare a usable result",
  "constraints": [],
  "allowedActions": ["prepare", "verify"],
  "tasks": [
    {"id":"prepare","role":"development","action":"prepare","dependsOn":[],"input":{},"environmentRef":"local-v1","required":true,"effect":"none"}
  ],
  "criteria": [
    {"id":"usable-output","taskId":"prepare","description":"The actual output can be read","kind":"artifact","required":true}
  ]
}
```

IDs and action/role names are bounded tokens. Graphs must be acyclic, task and criterion IDs unique, and all references must resolve. Every required task needs at least one required criterion. `allowedActions` is supplied by the trusted host from the existing user scope; the planner cannot grant it. `effect` is `none` or `protected`; protected handlers use the existing JH guard.

## Model API (model.mjs)

- `normalizeGoal(input)`
- `fingerprint(value)` — deterministic SHA-256 of canonical JSON
- `createRun(goal, at)` — `{schema:'jh.goal-run.v1',goal,revision:0,status:'pending',createdAt:at,updatedAt:at,tasks:{[id]:{status:'pending',attempts:0,fingerprint:null,result:null,review:null,failure:null}},events:[]}`
- `readyTasks(run)` — pending tasks whose dependencies are all `verified`, in specification order
- `summarizeRun(run)` — current counts, unmet criteria, and overall status. Overall `completed` requires all required tasks verified; unresolved optional tasks cannot cause a false claim that every task completed.

## Verification API (verification.mjs)

- `verifyTaskResult(task, result, criteria, context, review)` is async. `context` is `{goalId,ownerScope,threadId,attempt,fingerprint}`. `result` is executor-produced JSON `{output,artifacts:[{ref}],evidence:[{criterionId,kind,ref,goalId,taskId,attempt,fingerprint}],participation?:{mode:'local'|'peer',actor,requestRef?,replyRef?,resultRef?}}`.
- `review({task,result,criteria,context})` is an injected trusted verifier, required for success. It returns `{checks:[{criterionId,status:'passed'|'failed'|'unknown',evidenceRefs:[...],note?}]}`. A positive review without matching evidence is insufficient. Artifact criteria additionally require a referenced artifact in `result.artifacts`. Ref strings are opaque references, not proof of existence; the verifier must independently read/check them.
- Return `{status:'verified'|'needs_revision'|'unknown',checks:[...],missing:[...],reason,participation}`. Participation can claim peer work only after request/reply/result references and verification; names alone do not imply delegation. Native peer calculation and `returned_to_model` must not be claimed as externally verified model work without its real result.
- `failureFingerprint({taskId,input,environmentRef,code})`
- `canRetry({previousFailure,input,environmentRef,code,attempts,maxAttempts})` allows retry only after changed input/environment and within budget; `unknown` external outcomes are reconciled, not retried.
- `summarizeMetrics(events)` derives observed interventions, repairs, failures, verified tasks, actual peer replies; it produces no invented improvement percentage.
- `backgroundStatus(receipt)` only reports active background execution when a supplied, host-verified receipt includes configured/active, a job reference, and checkedAt; absent receipt means session-only.

## Runtime ownership (root)

The runtime owns state writes, transitions, bounded concurrency, cancellation, interrupted-run recovery, and explicit resume changes. It persists a task as running before calling its executor. It calls verified dependent tasks automatically in the same invocation. It will not dispatch an action outside allowedActions. It invokes a repair handler only on a failed review and uses returned changed input for a bounded retry. Unknown external outcomes stay unknown until readback/reconciliation resolves them.

## JH adapter ownership (jh-adapter.mjs)

Create opt-in adapters around the existing ordinary-peer service, read-only `contextWithJH`, and `runProtectedJHAction` / `reconcileProtectedJHAction`. Preserve owner/session/request identity and upstream verification levels. No startup effect or production registration. Host-supplied planner gets a short request plus scoped context and returns tasks/criteria; the caller retains IDs and allowedActions. Native answers remain available without creating a goal run.

## Parallel file ownership

- Model agent: `model.mjs`, `model.test.mjs` only.
- Verification agent: `verification.mjs`, `verification.test.mjs` only.
- Adapter agent: `jh-adapter.mjs`, `jh-adapter.test.mjs` only.
- Integration owner: runtime, persistence, CLI, integration tests, documentation and CI. Only this owner changes the common contract.

Use Node.js standard-library ESM and `node --test`. Do not put real user identifiers, memory, settings, tokens or private attachment links in this public source repository. Test fixtures must be synthetic. No production merge, deployment, installation or messages to others are part of this development request.
