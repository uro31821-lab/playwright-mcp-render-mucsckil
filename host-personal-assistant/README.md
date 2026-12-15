# JH personal assistant — independent development module

This module implements a supplied personal-assistant operating guide as a **read-only coordinator, deterministic calculations, evidence rules, and chat presentation plan**. A detached integration candidate now connects the existing JH `ordinary.route` entry to the original task reader and the existing reply checker. An optional ledger executor separately requires an authenticated existing CAS provider. Importing the module or building the candidate does not update an installed plugin, the production router, an account, a phone, or a ledger.

**Current integration stage:** PR #342 was merged under integrated plan edition 30 revision 1, followed by goal-execution PR #343. The former pre-merge hold has been released. Source merge, plugin publication, actual host binding and live use are recorded separately; historical verification files describe their original runs.

## What it does

| Area | Implemented behavior |
| --- | --- |
| Evidence | Separates source dates, receipt dates, event dates, estimates, unknowns, current-sources-only scope, and conflicting records. |
| Investing | Separates positions, alignment records, signals, and executions; suppresses repeated instructions for a matched execution; excludes confirmed closed positions without inventing sale dates. Rules are supplied by the private owner context. |
| Revenue | Reuses the existing JH revenue calculator. Validates the original cutoff date, today's separately confirmed amount when needed, official calendar input, closures, zero workdays, and prior-year scope. |
| Payroll | Applies explicitly supplied annual increments once, caps the additional amount, preserves unknown items, and distinguishes known subtotal from complete gross total and payment. |
| Meals and maintenance | Returns immutable, revision-bound proposed ledger changes; handles corrections and duplicate events; separates charges, payments, settlement, and new cycles. |
| Daily, weekly, monthly reviews | Uses sourced current tasks, at most three priorities, actual completion/defer dates, and explicit unknown domains. No task or achievement is invented. |
| Clinic and life | Avoids recommending a confirmed existing method as new; preserves responsibility, workload, verification criteria, and unconfirmed delivery conditions. |
| Health and reading | Keeps measurement conditions and targets separate; does not interpolate missing health data; filters supplied book passages by edition and chapter boundary. |
| Visual output | Selects all 16 specified layouts, preserves the manga/One Piece design requirement, and renders accurate Markdown. Image creation, existing-template verification, saving, and screen control remain separate evidence states. |
| Existing hub candidate | Routes today/week/month/revenue reads through the original Tasks validator and fd 3 host snapshot. Keeps existing stop, verification, quoted, development, specialist and provider routes authoritative. |
| User response | Converts missing-input codes into Korean questions and timezone-aware display values into Korean time. Numbered choices remain bound to the current question, owner, conversation, source scope and expiration. |
| Existing numbered followup | Proposes original Tasks MENU/SELECT events on an already existing task. A confirmed value updates one allowed revenue field only after the original input/source fingerprint still matches. Further missing fields receive a sequential next MENU proposal; replay never recalculates. |
| Optional ledger executor | Recomputes from the original ledger, compares ledger and file versions, dispatches once, and requires independent readback. Missing provider or durable event history remains unsupported. |
| Library connector adapter | Calls the actual read, pinned materialize and conditional replace tools using host-bound existing ledger IDs. Reuses the initialized durable JH guard and authenticated readback evidence; creates no ledger or guard database. |

The module does not contain the owner's identity, diagnoses, staff details, holdings, or private source document. Pass those through the existing private JH owner context. Examples and tests use synthetic records only.

## Run locally

Node.js 20 or later is sufficient. There are no new package dependencies and no install step.

```bash
node host-personal-assistant/cli.mjs --help
node host-personal-assistant/cli.mjs --input host-personal-assistant/examples/today.json --format markdown
node host-personal-assistant/cli.mjs --input request.json --context /absolute/private/context.json
node --test host-personal-assistant/*.test.mjs
```

The CLI writes the result to standard output only. It never searches for private files, saves state, overwrites an existing file, calls a provider, or sends a message. An input file path or `--input -` is explicit. Private malformed input is not echoed in errors.

## Coordinator contract

```js
import {runPersonalAssistant} from './host-personal-assistant/runtime.mjs';

const result = runPersonalAssistant({
  mode: 'today',
  date: '2030-05-08', // explicit reporting date in Asia/Seoul
  input: {tasks: []},
  visual: {purpose: 'checklist'}
});
```

Modes are `today`, `week`, `month`, `revenue`, `payroll`, `meal`, `maintenance`, `investment`, `evidence`, `preference`, `completion`, `clinic`, `health`, `reading`, `idea`, `life`, `conversation`, and `visual`.

Every coordinator result contains the structured domain result, accurate brief content, visual plan, Markdown, and explicit effect flags. Its `effects` flags are false: a proposed ledger state is not a saved ledger; a provider request is not a generated image. The original numeric domain result is preserved alongside formatted display values. The separate optional `executePersonalEffects` API can confirm a saved event only from a correctly scoped provider readback; it is not called by the read-only route.

For current-upload-only work, supply:

```json
{"sourceScope":{"mode":"current_only","sourceRefs":["synthetic:current-upload"]}}
```

Evidence and review projections filter by that scope. Financial operations fail closed if any prerequisite source is outside it. Do not turn missing current data into prior context: explicitly supplied `null` or an empty list replaces the corresponding private input field.

## Private context and existing JH integration

The optional context has `{ownerScope, threadRef, inputs, sourceLinks}`. `inputs` maps a mode to its already retrieved domain input. It is a projection of existing records, **not a new authoritative database**. When a mode-specific input is supplied, its explicit fields replace the matching context fields.

The concrete reader used by the detached hub candidate is:

```js
import {createPersonalAssistantHandler} from './host-personal-assistant/host-adapter.mjs';
import {createPersonalAssistantContextReader} from './host-personal-assistant/context-reader.mjs';

const handle = createPersonalAssistantHandler({
  readContext: createPersonalAssistantContextReader({
    snapshot: currentHostSnapshot, // existing separately opened host descriptor
    trustedScope: authenticatedOwnerAndThreadScope,
    taskApi: {validateTaskStore, feedDayKst} // original hub exports
  })
});
const result = await handle(request, authenticatedOwnerAndThreadScope);
```

The adapter requires matching owner and conversation scopes from the already authenticated host and the returned context. It does not authenticate a remote client. Do not expose it directly as an unauthenticated endpoint.

The task reader uses the original `managementState`, filters to the current conversation, and derives completion/defer dates from actual COMPLETE/PAUSE receipts. It never treats a missing source as a successfully read empty store. `sourceStatus` preserves that distinction for `buildPersonalResponse`. Scoped current-only requests bypass old task/domain data. A conversation-derived replacement state cannot override the original ledger.

### Reproduce the detached host candidate

See `HUB_INTEGRATION.md` for the request and trusted snapshot contracts. Build only into a new absolute directory separated from the source and installed skills:

```bash
node host-personal-assistant/build-hub-candidate.mjs --base-skills ABSOLUTE_SOURCE_SKILLS --output ABSOLUTE_NEW_CANDIDATE_SKILLS
node host-personal-assistant/verify-hub-candidate.mjs --skills ABSOLUTE_NEW_CANDIDATE_SKILLS
```

`hub-source.json` pins the five observed JH 1.34.332 source files used at the integration boundary. The builder rejects source changes, symlinks, existing destinations and paths that alias the source before writing. It copies a candidate and modifies only that copy. The original revenue calculator is reused with the same verified hash. No plugin version is bumped or published. `hub-verification.json` records the synthetic end-to-end checks of the actual copied CLI, original Tasks API and original reply checker; it does not claim a live installation.

### Optional save executor

`host-effects.mjs` accepts a trusted owner/thread/task binding and the host's `readLedger`/`writeLedgerCAS` methods. Both the record revision and provider file version are compared. A write acknowledgement is followed by an independent read of the same event and resulting state; only that read can produce a saved receipt. Pending or uncertain event histories block blind replay, including after a lost response. No database or provider is created here.

`library-ledger-provider.mjs` implements the concrete connector side of this contract. Its `createLibraryLedgerProvider` receives the authenticated tool object, an already initialized durable JH guard, current owner/thread/task scope, existing ledger bindings, temporary workspace, and an authenticated `attestProviderReadback` callback. It uses the existing finance reducer and result-verification modules. Native file version `0` is preserved as a valid CAS token. Complete JSON reads need no transfer helper; a truncated read requires the official host-resolved helper and the same returned file version. Temporary upload files are removed.

The provider exposes a write method only when the original guard requires authenticated evidence, the host authorizes writing, and all existing bindings are supplied. It never asserts its own signature verification. A prior attempt is read/reconciled without another replace request, including after a lost acknowledgement or restart. Independent readback must prove the exact event, resulting state and advanced file version.

**The actual owner-ledger IDs and readback attestation are still not bound in this candidate.** The other repository CAS stores enforce unrelated schemas and were not repurposed. Existing HTML settlement screens and incompatible exported tables are rejected, not interpreted as current ledgers or silently migrated. Without a compatible authoritative JSON ledger and authenticated host evidence, the executor returns `needs_existing_ledger_binding`. Tests use synthetic connector transports and the real existing guard in isolated test directories; there have been no real meal, payroll, maintenance or bank writes. The read-only hub does not automatically install or call this provider.

### Bound numbered continuation

The trusted fd 3 snapshot may identify `personalAssistantTaskId` only when an existing active task owns the question. The route returns a MENU proposal plus a private `personalAssistantHost` handoff. The original host must persist and independently read back that MENU before presenting it. No task or question database is created when there is no such binding.

For a new answer, `ordinary.personal_followup` receives the current answer's source reference and the retained question in `personalAssistantPending`. Original routing, scope and task checks still apply. The handler compares the original calculation inputs and source fingerprints with one fresh read, then reuses that exact snapshot. Changed source data returns `source_changed` with no SELECT or recalculation. Only the selected supported field changes.

A further missing field produces `followupHost.nextQuestion` and a new private handoff. Its `afterVerifiedEventId` requires the preceding SELECT to be saved and read back first; the new MENU has its own expected revision and must then be saved and checked. Both remain proposals with `persisted:false` and `consumedPersisted:false`. A missing source or action choice returns the original host's next inspection action, without inventing a value or execution permission.

| Existing responsibility | Integration obligation |
| --- | --- |
| 에비서 / existing context | Retrieve the current private preference and source records, preserving dates and conflicts. |
| 비서관리비서 / task ledger | Project actual current tasks, completion dates, and deferred dates. |
| 매출비서 / authoritative calendar | Supply confirmed clinic aggregates and the current officially verified holiday calendar; the module does not fetch it. |
| 열비서 / existing rules and ledger | Supply confirmed rules, positions, signal IDs, and execution links. No defaults for alignment, reset, take-profit percentages, or rounding are invented. |
| Existing storage adapter | Persist a proposed ledger state only under the original owner's optimistic concurrency contract and verify the saved result. On an uncertain outcome, read the original event before retrying. |
| Existing image renderer | Use an exact reference when available, otherwise the confirmed written pirate-adventure style; verify the actual image and text. No caller boolean proves image generation. |
| Existing host response | Show the Markdown in the conversation and label only assistants that actually participated. |

Private rule parameters include investment caps and basis, salary increments and cap, holiday bonus, bonus schedule and ratio, and meal participants. They must come from current confirmed owner records. Actual trades, health records, staff, source URLs, and balances never belong in committed fixtures.

## Required domain shapes

The module source JSDoc documents the complete financial and evidence contracts. The common conventions are:

- Evidence: `{id,value,status,sourceRef,sourceKind,asOf,receivedAt,occurredAt,issuedAt,explicit,supersedes,assumptions}`. Missing dates remain missing; receipt dates do not replace source/event dates.
- Review tasks: `{id,title,state,current,status:'confirmed',sourceRef,sourceKind,dueDate,startDate,completedDate,deferredDate,nextAction}`. `state` is open/done/deferred/cancelled. `current:true` is a host-confirmed current open task, not an age inference.
- Health: actual measurements have `{metric,value,unit,measuredAt,condition,minutesAfterMeal,sourceRef,status}`; targets are separate. A post-meal comparison requires matching elapsed time and timezone-aware timestamps.
- Reading: `{bookRef,editionRef,currentChapter,passages:[{id,text,throughChapter,bookRef,editionRef,sourceRef,status}]}`. The host must verify the source's chapter coverage before supplying it.
- Completion: receipt options must name the exact `taskId` and `targetId`. Code verification does not imply production deployment, storage, or device success.
- Meal/maintenance changes carry an event ID, source reference, expected revision, operation, and target entry. The function returns a proposed state only.

## Development baseline and current integration

Base: `jh-fix3-secure-server` at `98edbfef842fcccc30c521aea617f1aa5c3b8bce`.

All feature files live under `host-personal-assistant/`; its focused CI has a separate workflow. Production startup, protected bridge code, authentication, Android packages, installed plugin versions, and existing task stores are outside this development change. Changes to the hub and natural-routing instructions are generated only in the detached candidate from the pinned source.

For live application, review the current base and source pins, use the existing authenticated source retrieval, bind the original save provider where needed, and observe the actual response path. The current integration work is tracked in `host-jh-integration/`; the detached generator still never edits the installed source. These tests establish candidate behavior; they do not establish live deployment, original-template availability, or device operation. The installed `JH GPT inline visual output v3.4` describes an accepted written style: straw-hat pirate illustration, blue sea/ship, parchment or wood frames, restrained map/treasure accents, and large Korean text. That description is usable without a reference image; only a claim of exact visual reproduction requires the original asset. The current supplied guide governs this development module even where an older stored retirement note differs. No separate JHdp or Android viewer is restored.

## Verification scope

The tests cover consequential external behavior: date/provenance preservation, scope isolation, duplicate event handling, salary idempotence, financial partial inputs, known versus unknown totals, completed signal suppression, owner/thread binding, accurate display, and honest completion states. They use the existing Node test runner. No production or device action is needed for these checks.
