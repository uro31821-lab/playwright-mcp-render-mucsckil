# JH A2UI — revenue adapter 0.1.3 / renderer 0.1.2

Implements the first development unit of integrated plan edition 25 §12.8: a read-only revenue screen with period selection, exact figures, an estimate label, prior-year comparison and a text/number fallback. This is a development candidate. Passing local checks does not establish ChatGPT rendering or Android acceptance.

## Boundaries

- A2UI wire format: **1.0**. Input/output adapter: **JH 0.1.3**. Renderer: **JH 0.1.2**. The unchanged **0.1.0** custom catalog remains a documented narrow subset, not the full standard component library.
- Existing MCP SDK **1.25.2** and Zod **3.25.76** remain pinned by the parent lockfile. No new dependency, hosted asset, font service, paid AI call or API key is introduced.
- The existing 466th-release revenue calculator is copied byte-for-byte; `vendor/source.json` pins its origin and digest. The adapter calls `chatMonthCalendar` and `comparePriorYear` instead of reproducing their formulas in the browser.
- Each supplied period is computed once from its own confirmed aggregates. The browser selects those existing results locally; it never turns a cumulative sum into invented daily records.
- Current-month values exclude the report day. Closed-month values must precede the current month. Actual values, estimates, unknown data and zero values remain distinct.
- No patient-level records, source credentials or provider login details belong in this input. The server does not fetch, save or publish the supplied aggregates, modify a ledger, queue a device job, make a reservation or initiate payment.

## Existing JH entry

`ordinary-peer/peer-release.mjs` imports `registerA2uiTools` into the existing composed runtime. The module uses the existing owner OAuth session function and the host's actual `extra._meta["openai/session"]`; an argument supplied by a caller cannot substitute for either.

The current JH service enters through `gemini-media/gemini-owner-entry.mjs`, which retains the existing peer runtime composition. The repository-root Playwright service configuration is a different service and is not an A2UI entry point. An MCP catalog query parameter refreshes metadata; it does not create a separate environment or change the OAuth audience.

The development flag `JH_A2UI_REVENUE_PILOT=1` registers `jh_a2ui_revenue` and the static resource `ui://jh-a2ui/revenue-v0.1.2-native-1.html`. It is **off by default**. It also requires the already-configured owner peer layer; it does not enable or reconfigure that layer. No production flag is changed by this branch.

The `native-1` view uses white, black and gray for its canvas and period controls in both light and dark themes. New surfaces present the original figures, prior-year comparison, chart and sources without duplicate metric cards or a decorative introduction. The explanatory answer remains in tool `content` under `🏴‍☠️ 매출비서:`; expandable source limitations remain available in the UI. Estimates retain a text label and a dashed bar. Calculation and input contracts are unchanged.

The earlier `ui://jh-a2ui/revenue-v0.1.1-sea-1.html` and `ui://jh-a2ui/revenue-v0.1.1.html` remain aliases that serve the current HTML under the URI requested by the host. The earlier sea-1 decoration is no longer used. Renderer provenance and metadata advance to 0.1.2 while the adapter and custom catalog versions stay unchanged. Refresh the connection metadata after this release; a new resource URI cannot force an already-open iframe to reload.

Tool results contain:

- `content`: selected-period figures, basis, source references and a numbered list for non-visual clients.
- `structuredContent.model`: all supplied periods and calculated values under `jh.a2ui.revenue.v1`.
- `structuredContent.a2ui`: the A2UI `createSurface` message.
- A hashed context binding, implementation versions and explicit no-write/no-dispatch indicators.

`output-schema.mjs` publishes the concrete structured result in the actual MCP `tools/list`. Both ready and error responses retain their existing object shape. The registered schema is a strict root object because SDK 1.25.2 does not publish a root union/effect as an output schema, and its client also validates structured error responses. A separate ready-result validator requires all success fields and checks agreement between the model, surface and provenance before returning the result.

The HTML resource contains code only. `_meta.ui.resourceUri`, `text/html;profile=mcp-app`, the standard MCP Apps bridge and ChatGPT compatibility metadata connect it to a supporting host. CSP has no external resource or connection domains. The iframe has no app-callable server tools.

## Calling with observed aggregates

The tool accepts `{request: {...}}` with two explicit forms. `request-schema.mjs` exposes the nested fields to the model in the actual MCP `tools/list` response. No caller needs to invent internal IDs or ask the owner to enter JSON.

For the current month, pass the original input already used by the revenue assistant:

```js
{
  request: {
    kind: 'calendar_source',
    calendar: observedChatMonthCalendarInput
  }
}
```

`calendar` contains the observed `date`, exact previous-day `through`, integer `cumulativeRevenue`, `sourceRef`, explicit `closures`, `clinicRef` and `basisRef`. Reuse its existing `ownerDays`, `holidays` and `priorYearLookup` evidence when available. Missing workdays stay missing. A calculated `monthForecast`, rounded displayed amount or hypothetical target cannot substitute for these raw facts.

The authenticated server converts this input to one current-month period. The task ID is derived from the verified owner/conversation binding, clinic, accounting basis and month; the source revision is derived from the permitted raw content independently of the conversation. The same data keeps its revision across sessions, but not its task ID. Source object key order and excluded goal/output fields do not change the revision. Amount, date or evidence changes do. Only the source calendar's unrelated top-level fields are discarded; known unconfirmed, incomplete, superseded, partial, hypothetical and unresolved-correction markers cannot be stripped into confirmed actuals.

For an existing multi-month task, retain the canonical form with `taskId`, `sourceRevision`, Korean-date `asOf`, `clinicRef`, `basisRef`, `selectedPeriod` and up to 12 unique monthly `periods`:

- A current row has `{id, kind: "current", calendar}`. `calendar` follows the existing revenue contract: report date, exact prior-day cutoff, cumulative won, source reference, known closures and either confirmed owner day counts or a verified official holiday calendar. Its clinic and accounting basis must match the request.
- A closed row has `{id, kind: "closed", month, amount, sourceRef, actualWorkdays?}`. It represents a confirmed final monthly total.
- Prior-year lookup is optional. Explicit `status: 'not_checked'` means not yet read and remains a normal missing-comparison state. If supplied as `read`, its source rows must carry the same clinic and accounting basis. Missing, denied, failed, conflicting and zero-baseline comparisons have separate visible states.

Both input forms explicitly accept the existing typed `goal` object and prior-year `actualWorkdays` metadata. Neither changes this view's calculation or the source-builder revision. Existing `partial`, `hypothetical` and `corrected` markers are preserved until validation: false is compatible, while true cannot become a confirmed actual. A prior `final_month_total` still requires explicit KRW and a safe whole amount. A nonfinal source figure may be fractional; it leaves comparison unconfirmed instead of preventing the current month's view.

`fixtures.mjs` supplies deliberately synthetic examples for development only. Do not use them as the owner's financial records. Native source identifiers may be shown as text; only safe HTTPS references can become links.

## Local verification

From repository root:

```sh
npm ci --prefix jh-server/owner-setup --ignore-scripts --no-audit --no-fund
npm ci --prefix jh-server/owner-setup/owner-enrollment --ignore-scripts --no-audit --no-fund
node --test jh-server/owner-setup/a2ui/*.test.mjs
```

The initial 0.1.0 development run passed 40 tests; renderer 0.1.1 passed 53. Adapter 0.1.2 adds source-builder and schema checks, explicit unread prior-year handling, model-visible nested schema checks and the source-input call through the generated runtime's HTTP transport. The HTTP runtime test generates the existing owner runtime into a separate temporary copy and uses loopback synthetic OAuth. It does not contact production.

The emitted surface also passed the official A2UI 1.0 agent-to-renderer JSON schema with the JH custom catalog. This validates the emitted subset; it does not certify full A2UI support.

Adapter 0.1.3 adds the missing structured output schema and regression checks for known source metadata and nonfinal prior figures. Tests inspect the SDK's actual input/output JSON Schema, exercise success and structured errors through an MCP client, reject malformed successful output, and cover the generated HTTP runtime. These contract checks do not establish why a particular ChatGPT connection has not yet exposed the new tool.

The initial 0.1.0 visual checks were blocked by unavailable local/connected browsers and a cloud-browser local-file URL policy. Version 0.1.1 added an independent GitHub CI browser job using a synthetic loopback host and the existing root Playwright lockfile. The current native-1 runner writes a DOM/contrast receipt on success and captures only failure diagnostics. It does not access the user's browser, files, sessions or devices. See `browser-check/README.md` for the command and the distinction between synthetic host checks and live acceptance.

## Version 0.1.1 behavior

- A shared presentation module formats figures for cards, tables, comparison summaries and text. Values are still computed only by the existing calculator; won and percentage precision are consistent.
- A new tool-result surface uses its explicitly requested `selectedPeriod`, including a return to the original month. Re-delivery of the same surface keeps the user's local choice.
- The documented synchronous `window.openai.setWidgetState` compatibility path saves the compact choice independently of standard model-context delivery. Standard MCP model-context updates alone do not promise selection restoration after reopening.
- Initial connection failure and missing initial results lead to a readable fallback instead of an indefinite loading message. A last valid result remains readable after a later error.
- A clicked HTTPS source uses the host's link-opening capability. A denied host action is not retried through another transport. Unsupported environments retain the URL and explanatory text.

Browser receipts and any failure screenshots are test artifacts from a synthetic host. Passing them does not establish ChatGPT rendering or acceptance on an actual phone.

## Remaining acceptance

1. Make the reviewed candidate available to the permitted JH pilot host and enable only `JH_A2UI_REVENUE_PILOT`. After any tool/schema/resource change, refresh the existing JH connection's metadata in ChatGPT Plugins and confirm `jh_a2ui_revenue` appears. Use a new conversation for the refreshed metadata.
2. On the actual target phone, open the screen and change periods. Compare displayed amounts, selected periods and source references against the original revenue answer.
3. Interrupt/reopen the screen and verify same-task/same-source selection recovery or the matching numbered text fallback.
4. Record the actual device, ChatGPT environment, date, input, expected/observed result and recovery outcome before marking phase 1 accepted.

The official OpenAI help page describes custom MCP **connection setup** as web only. This does not prove whether this user's existing JH connection renders on a phone; the actual phone acceptance remains unresolved. Later trading, assistant dashboard, device, Station approval and payment phases stay separate.

## Official references checked for this implementation

- A2UI integration: https://a2ui.org/guides/a2ui-in-mcp-apps/
- A2UI 1.0 schemas: https://github.com/a2ui-project/a2ui/tree/main/specification/v1_0/json
- OpenAI MCP UI: https://developers.openai.com/plugins/build/chatgpt-ui
- OpenAI host metadata: https://developers.openai.com/plugins/reference
- Connecting and refreshing ChatGPT metadata: https://developers.openai.com/plugins/deploy/connect-chatgpt
- MCP Apps types: https://github.com/modelcontextprotocol/ext-apps/blob/main/src/spec.types.ts
- Custom MCP connection requirements: https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt
