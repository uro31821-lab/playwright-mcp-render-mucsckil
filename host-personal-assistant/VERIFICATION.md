# Independent development verification

- Scope: personal-assistant coordinator, domain modules, existing revenue calculator, host context reader, bound responses, optional ledger executor, and detached hub candidate.
- Base branch: `jh-fix3-secure-server`.
- Base commit: `98edbfef842fcccc30c521aea617f1aa5c3b8bce`.
- Development branch: `feat/personal-assistant-guide-20261214`.
- Local runtime: Node.js `v24.24.0`.
- Verification date: 2026-12-14 (Korea time); exact timestamp and source hashes are in `verification.json`.
- User boundary: stop before merge; no installation, publication or deployment.

## Results

| Check | Result |
| --- | --- |
| `node --test host-personal-assistant/*.test.mjs` | 112 passed; 0 failed, skipped, cancelled, or todo |
| Actual copied JH `ordinary.route` CLI, original Tasks API and original reply checker | 8 synthetic integration checks passed; no user data or live effects |
| Three independently reproduced integration defects | Existing verify paths retained; copied symlinks and output-parent aliases rejected before source writes |
| Original installed source | All five pinned source hashes unchanged |
| Original task/source reader | Owner/thread/request binding, original COMPLETE/PAUSE dates, unavailable vs empty source, and current-only exclusion verified |
| Numbered questions and display | Korean missing-field messages, KST display, source URLs, scope/expiry/choice integrity verified |
| Optional CAS executor | 16 tests within the total; original calculation, two version checks, independent readback, duplicate/uncertain handling verified with synthetic providers |
| Independent CLI with the committed synthetic today request | Passed; Markdown returned, no file or external effects |
| Current-upload-only scope regression | Old context values cannot receive a new source label or leak into the reply |
| Credential-bearing source URLs | Removed from outgoing links before JSON and provider-plan construction |
| Closed-month revenue display | Actual period total remains actual; prior-year amount and percentage remain visible |
| Public-content check | No private source-document identifier, owner profile, actual position, or employee data in feature files |

The structured `verification.json` records hashes of the tested inputs. All fixtures are synthetic. Source URL validation checks input structure; this module does not independently fetch a calendar or verify an external page.

## Later integration boundary

Production merge, server deployment, plugin publication, owner-ledger persistence, image generation, and device operation were not performed by this development change. None of the tests is evidence of those outcomes. The user explicitly asked to stop before merge.

The candidate's actual existing hub entry uses `createPersonalAssistantContextReader` and `createPersonalAssistantHandler` with a separate fd 3 host snapshot. It was exercised from the copied CLI through the original reply checker. The final display remains unverified. The existing owner-ledger provider is still **not bound**; without its authenticated read/CAS/readback and durable event history, `executePersonalEffects` returns `needs_existing_ledger_binding`. The confirmed written visual style can prepare image generation without an exact template asset; actual image generation remains separate.

## Resolved integration findings

1. A scoped request could previously combine old context amounts with a new source reference. Scoped requests now use only their explicit inputs; financial dependencies outside that scope are rejected.
2. A safe Markdown view could still carry an unsafe URL in JSON/provider content. Outgoing source links are now filtered before either representation is created.
3. A completed monthly revenue period could be labeled as a projection. Presentation now preserves the calculator's actual/estimate distinction and prior-year comparison.
4. A user-confirmed payment or settlement without a known date was unnecessarily rejected. Such confirmations now retain a null event date rather than inventing one.
5. The candidate could enter personal reading while the original router required verification. Only an original `answer` decision now enters the new read path.
6. A copied symbolic link could write through to a source file. Source links are rejected before copying and candidate writes do not follow a final symlink.
7. An output-parent alias could create a directory inside the source before rejection. The nearest existing ancestor is resolved and checked before any mkdir.

No production startup, authentication, bridge, Android, installed plugin file or real owner ledger was changed. Candidate generation updates only its fresh detached copy. `hub-verification.json` records that candidate's changed-file hashes and the eight integration checks. CI runs the 112 portable tests; the detached source-dependent hub verification was performed locally against the pinned source, not claimed as a live or remote CI test.
