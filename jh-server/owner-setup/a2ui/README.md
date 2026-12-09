# JH A2UI — revenue pilot 0.1.1

Implements the first development unit of integrated plan edition 25 §12.8: a read-only revenue screen with period selection, exact figures, an estimate label, prior-year comparison and a text/number fallback. This is a development candidate. Passing local checks does not establish ChatGPT rendering or Android acceptance.

## Boundaries

- A2UI wire format: **1.0**. Renderer: **JH 0.1.1**. The unchanged **0.1.0** custom catalog remains a documented narrow subset, not the full standard component library.
- Existing MCP SDK **1.25.2** and Zod **3.25.76** remain pinned by the parent lockfile. No new dependency, hosted asset, font service, paid AI call or API key is introduced.
- The existing 466th-release revenue calculator is copied byte-for-byte; `vendor/source.json` pins its origin and digest. The adapter calls `chatMonthCalendar` and `comparePriorYear` instead of reproducing their formulas in the browser.
- Each supplied period is computed once from its own confirmed aggregates. The browser selects those existing results locally; it never turns a cumulative sum into invented daily records.
- Current-month values exclude the report day. Closed-month values must precede the current month. Actual values, estimates, unknown data and zero values remain distinct.
- No patient-level records, source credentials or provider login details belong in this input. The server does not fetch, save or publish the supplied aggregates, modify a ledger, queue a device job, make a reservation or initiate payment.

## Existing JH entry

`ordinary-peer/peer-release.mjs` imports `registerA2uiTools` into the existing composed runtime. The module uses the existing owner OAuth session function and the host's actual `extra._meta["openai/session"]`; an argument supplied by a caller cannot substitute for either.

The development flag `JH_A2UI_REVENUE_PILOT=1` registers `jh_a2ui_revenue` and the static resource `ui://jh-a2ui/revenue-v0.1.1.html`. It is **off by default**. It also requires the already-configured owner peer layer; it does not enable or reconfigure that layer. No production flag is changed by this branch.

Tool results contain:

- `content`: selected-period figures, basis, source references and a numbered list for non-visual clients.
- `structuredContent.model`: all supplied periods and calculated values under `jh.a2ui.revenue.v1`.
- `structuredContent.a2ui`: the A2UI `createSurface` message.
- A hashed context binding, implementation versions and explicit no-write/no-dispatch indicators.

The HTML resource contains code only. `_meta.ui.resourceUri`, `text/html;profile=mcp-app`, the standard MCP Apps bridge and ChatGPT compatibility metadata connect it to a supporting host. CSP has no external resource or connection domains. The iframe has no app-callable server tools.

## Calling with observed aggregates

The tool accepts `{request: {...}}`. `request` supplies `taskId`, `sourceRevision`, Korean-date `asOf`, `clinicRef`, `basisRef`, `selectedPeriod` and up to 12 unique monthly `periods`.

- A current row has `{id, kind: "current", calendar}`. `calendar` follows the existing revenue contract: report date, exact prior-day cutoff, cumulative won, source reference, known closures and either confirmed owner day counts or a verified official holiday calendar. Its clinic and accounting basis must match the request.
- A closed row has `{id, kind: "closed", month, amount, sourceRef, actualWorkdays?}`. It represents a confirmed final monthly total.
- Prior-year lookup is optional. If supplied as read, its source rows must carry the same clinic and accounting basis. Missing, denied, failed, conflicting and zero-baseline comparisons have separate visible states.

`fixtures.mjs` supplies deliberately synthetic examples for development only. Do not use them as the owner's financial records. Native source identifiers may be shown as text; only safe HTTPS references can become links.

## Local verification

From repository root:

```sh
npm ci --prefix jh-server/owner-setup --ignore-scripts --no-audit --no-fund
npm ci --prefix jh-server/owner-setup/owner-enrollment --ignore-scripts --no-audit --no-fund
node --test jh-server/owner-setup/a2ui/*.test.mjs
```

The initial 0.1.0 development run passed 40 tests: 13 calculator/adapter, 16 renderer state/protocol, 9 MCP integration and 2 generated-runtime HTTP cases. Version 0.1.1 adds focused presentation and host recovery tests. The HTTP runtime test generates the existing owner runtime into a separate temporary copy and uses loopback synthetic OAuth. It does not contact production.

The emitted surface also passed the official A2UI 1.0 agent-to-renderer JSON schema with the JH custom catalog. This validates the emitted subset; it does not certify full A2UI support.

The initial 0.1.0 visual checks were blocked by unavailable local/connected browsers and a cloud-browser local-file URL policy. Version 0.1.1 adds an independent GitHub CI browser job: it starts a synthetic HTTP host on loopback, uses the existing root Playwright lockfile, and writes screenshots plus an explicit receipt. It does not access the user's browser, files, sessions or devices. See `browser-check/README.md` for the exact command and the distinction between synthetic host checks and live acceptance.

## Version 0.1.1 behavior

- A shared presentation module formats figures for cards, tables, comparison summaries and text. Values are still computed only by the existing calculator; won and percentage precision are consistent.
- A new tool-result surface uses its explicitly requested `selectedPeriod`, including a return to the original month. Re-delivery of the same surface keeps the user's local choice.
- The documented synchronous `window.openai.setWidgetState` compatibility path saves the compact choice independently of standard model-context delivery. Standard MCP model-context updates alone do not promise selection restoration after reopening.
- Initial connection failure and missing initial results lead to a readable fallback instead of an indefinite loading message. A last valid result remains readable after a later error.
- A clicked HTTPS source uses the host's link-opening capability. A denied host action is not retried through another transport. Unsupported environments retain the URL and explanatory text.

Browser screenshots and the receipt are test artifacts from a synthetic host. Passing them does not establish ChatGPT rendering or acceptance on an actual phone.

## Remaining acceptance

1. Confirm the resource and tool appear in a permitted ChatGPT pilot connection.
2. On the actual target phone, open the screen and change periods. Compare displayed amounts, selected periods and source references against the original revenue answer.
3. Interrupt/reopen the screen and verify same-task/same-source selection recovery or the matching numbered text fallback.
4. Record the actual device, ChatGPT environment, date, input, expected/observed result and recovery outcome before marking phase 1 accepted.

The official OpenAI help page describes custom MCP **connection setup** as web only. This does not prove whether this user's existing JH connection renders on a phone; the actual phone acceptance remains unresolved. Later trading, assistant dashboard, device, Station approval and payment phases stay separate.

## Official references checked for this implementation

- A2UI integration: https://a2ui.org/guides/a2ui-in-mcp-apps/
- A2UI 1.0 schemas: https://github.com/a2ui-project/a2ui/tree/main/specification/v1_0/json
- OpenAI MCP UI: https://developers.openai.com/plugins/build/chatgpt-ui
- MCP Apps types: https://github.com/modelcontextprotocol/ext-apps/blob/main/src/spec.types.ts
- Custom MCP connection requirements: https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt
