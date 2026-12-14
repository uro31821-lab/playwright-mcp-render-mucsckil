# JH personal assistant — independent development module

This module implements a supplied personal-assistant operating guide as a **read-only coordinator, deterministic calculations, evidence rules, and chat presentation plan**. It is prepared for later integration with JH. Merely importing or running it does not update a plugin, the production router, an account, a phone, or a ledger.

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

Every result contains the structured domain result, accurate brief content, visual plan, Markdown, and explicit effect flags. All `effects` flags are false: a proposed ledger state is not a saved ledger; a provider request is not a generated image. The original numeric domain result is preserved alongside formatted display values.

For current-upload-only work, supply:

```json
{"sourceScope":{"mode":"current_only","sourceRefs":["synthetic:current-upload"]}}
```

Evidence and review projections filter by that scope. Financial operations fail closed if any prerequisite source is outside it. Do not turn missing current data into prior context: explicitly supplied `null` or an empty list replaces the corresponding private input field.

## Private context and existing JH integration

The optional context has `{ownerScope, threadRef, inputs, sourceLinks}`. `inputs` maps a mode to its already retrieved domain input. It is a projection of existing records, **not a new authoritative database**. When a mode-specific input is supplied, its explicit fields replace the matching context fields.

The future JH host can call:

```js
import {createPersonalAssistantHandler} from './host-personal-assistant/host-adapter.mjs';

const handle = createPersonalAssistantHandler({
  readContext: existingJHContextReader
});
const result = await handle(request, authenticatedOwnerAndThreadScope);
```

The adapter requires matching owner and conversation scopes from the already authenticated host and the returned context. It does not authenticate a remote client. Do not expose it directly as an unauthenticated endpoint.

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

## Development boundary and later merge

Base: `jh-fix3-secure-server` at `98edbfef842fcccc30c521aea617f1aa5c3b8bce`.

All feature files live under `host-personal-assistant/`; its focused CI has a separate workflow. Production startup, protected bridge code, authentication, Android packages, existing plugin versions, and existing task stores are outside this development change.

Before applying to the live JH path, use the then-current base and the same owner context. Register the adapter at the existing host route, bind the original ledger/context readers, and confirm the actual response path. This module's tests establish deterministic code behavior; they do not establish live deployment, original-template availability, or device operation. The installed `JH GPT inline visual output v3.4` describes an accepted written style: straw-hat pirate illustration, blue sea/ship, parchment or wood frames, restrained map/treasure accents, and large Korean text. That description is usable without a reference image; only a claim of exact visual reproduction requires the original asset. The current supplied guide governs this development module even where an older stored retirement note differs. No separate JHdp or Android viewer is restored.

## Verification scope

The tests cover consequential external behavior: date/provenance preservation, scope isolation, duplicate event handling, salary idempotence, financial partial inputs, known versus unknown totals, completed signal suppression, owner/thread binding, accurate display, and honest completion states. They use the existing Node test runner. No production or device action is needed for these checks.
