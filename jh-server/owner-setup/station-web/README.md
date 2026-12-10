# JH Station: public web and phone task windows

This module connects the existing ordinary, owner-authorized ChatGPT MCP to a
separately authenticated PC receiver. A public-web request is persisted on the owner's
bridge, claimed once by the configured PC, executed in a new anonymous local
Chrome/Edge context, and returned to the originating chat through its job ID.

The public-web adapter supports Google/Naver public search and reading up to three
allowlisted official pages. It returns observed text, links, capture times and
the authenticated worker's hostname/adapter report. It does not claim that a
search snippet is a verified live fare, room inventory, or completed reservation.
The GPT caller must inspect returned evidence before presenting those claims.

## Boundaries

- Existing Antigravity/Codex text-only workers, Gemini media, NotebookLM, Android
  Secure56 and the read-only `/station/mcp` authorization remain unchanged.
- Dispatch is registered only on the existing ordinary owner OAuth MCP, including
  `/mcp?catalog=103`. A fallback grant without verified owner identity cannot
  dispatch. A status-only Station grant cannot dispatch.
- The MCP SDK's `openai/session` and optional `openai/subject` metadata bind each
  job to its original chat and authorization grant. Task arguments cannot supply
  substitute owner or conversation credentials.
- Public-web V1 uses public, anonymous GET/HEAD navigation. It does not control the clinical
  application, read local documents, reuse signed-in profiles, edit mail, add
  music, run shell commands, sign in, purchase, or finalize reservations.
- The PC makes outbound HTTPS requests. No inbound PC port, new paid API, external
  AI credential, or replacement browser installation is needed.

## MCP tools

| Tool | Purpose |
| --- | --- |
| `jh_station_submit_web` | Submit one bounded task with a stable `requestId`. |
| `jh_station_web_status` | Read the same `jobId` until a terminal result. |
| `jh_station_worker_status` | Read the configured receiver's recent authenticated heartbeat. |

The separate assisted-checkout tools include `jh_station_checkout_sites`,
`jh_station_checkout_prepare`, `jh_station_checkout_status` and
`jh_station_checkout_worker_status`. Site selection is read-only and uses the
same ordinary owner OAuth and host conversation binding. The catalog is a
curated shortlist, not an execution allowlist. Its defaults are Samsung Korea
for shopping, Naver Reservation for reservations and Jeju Air for travel.
Naver Shopping, Coupang and Trip.com remain explicit alternatives. Given a
selected link, resolution preserves that canonical URL and rejects conflicting
site/category selections rather than substituting a homepage.

The receiver advertises bounded profile IDs, review revisions, canonical profile
SHA-256 digests and exact-entry URL digests on its authenticated version-2
checkout heartbeat. It never sends selectors, request rules or entered values.
The server exposes configuration separately from transport readiness. Resolve
the selected URL with `jh_station_checkout_sites`, then copy the returned
`execution.profileBinding` unchanged into a new `open` task. The binding has
exactly `reviewRevision` and `profileDigest`; it participates in `taskDigest`.
The server admits the task only when the current report covers the exact entry
and matches both fields. The PC independently checks the entire validated local
profile before DNS or browser launch, so a receiver update while the job is
queued cannot silently substitute different execution rules, including changes
that retained the same revision label.

Profile hashing sorts object keys recursively, preserves array order and hashes
the canonical UTF-8 JSON. Reformatting a JSON object does not change the binding;
changing a page, control, request rule, entry or revision does. A profile hash
identifies installed rules, not a successful merchant visit or a new permission.

Keep the original task and `requestId` when retrieving an accepted request. The
queue checks durable replay before fresh admission, so a changed, removed or
expired capability report does not turn a retry into new work or rewrite its
binding. Changing the task under the same request ID remains a conflict.
Do not automatically replace rejected work with a new action ID. A new browser
session requires a fresh reviewed selection; an existing session retains its
cloned profile and its normal snapshot/action/manual-handoff rules.

Version-1 capability reports remain readable for health and old results, but
new `open` admission returns `checkout_receiver_update_required` because those
receivers cannot enforce this binding. Legacy unbound task bytes remain
normalizable for durable receipts; the new browser refuses to execute an
unbound `open`. Public-web tasks, existing authentication, payment handoff and
the empty production merchant-profile list are unchanged.

Example tool arguments (synthetic query):

```json
{
  "requestId": "public_search_example_0001",
  "task": {
    "kind": "search",
    "query": "Korean Air public flight information",
    "provider": "google",
    "limit": 3
  }
}
```

For page reads, use `{"kind":"read","urls":["https://www.koreanair.com/"]}`.
The exact domain/path/query policy is exported by `contract.mjs` and enforced on
the server, PC, every network request, redirects and returned links. Request
content is data, never executable browser instructions.

`queued` and `claimed` are intermediate states. The active GPT interaction polls
the result tool with the returned job ID. This is not a background push
notification service and does not create a future ChatGPT message after a closed
interaction. A pending receipt should be queried, not submitted as a new task.

## PC enrollment and rollout


The delivery installer uses the already installed Node, Playwright and Chrome or
Edge. Its `worker.mjs --setup` invocation creates or reuses a dedicated local
credential protected by Windows CurrentUser DPAPI, then calls the exact
`/station/web/setup` endpoint. The installer opens the returned same-origin owner
confirmation page and continues polling in the same process.

The existing registered Google owner explicitly confirms the displayed machine.
The server binds the token hash, worker UUID, hostname and adapter in its private
encrypted registration database. A pending setup request cannot claim a job.
No secret is delivered in the ZIP, copied into the browser approval URL, printed
in a result file, or passed through ChatGPT.

After approval the installer runs a fixed public Google homepage read through
`/station/web/verify`, the real queue, receiver and browser adapter. This result
uses a separate installation scope. It proves a PC-to-server web roundtrip; it
does not itself prove that a ChatGPT conversation received a requested result.
The local encrypted setup journal and outbox allow recovery of the same job
without rerunning browser work.

New installations do not require manually setting worker environment variables.
Existing `JH_STATION_WORKER_TOKEN_SHA256` and `JH_STATION_WORKER_HOSTNAME` values
remain supported. If present, they must agree with the registered machine. An
owner approval can pin a matching legacy credential to its actual worker UUID;
it cannot replace another registered PC or silently rotate its credential.


The native Node installer verifies its payload, prepares a separate versioned
runtime and registers the same Windows user’s non-elevated logon task only after
verification succeeds. Existing matching installations reuse their encrypted
receipt and current authentication without stopping an active receiver. The PC
must be powered on, awake, online and logged in. No service-account or logged-out
execution is claimed.

## Phone task window (first adapter: assisted checkout)

The common Station interaction rule is that the phone provides all user input,
output, selection, login, identity verification and approval; Station runs the
execution adapter. A feature that still requires direct PC interaction does not
meet that rule. The first adapter connected to the new phone window is assisted
checkout. Other Station adapters do not yet have this phone interface.

The intended checkout flow is: show search/product choices on the phone, keep
the user's selected product and order in the Station browser, prepare the order,
then show that same session's payment screen on the phone for the user's direct
action. The current phone API attaches to an existing checkout job; it does not
itself search for products or create a configured merchant session.

Use the existing ordinary owner-authorized MCP tool with exactly one of:

```json
{"operation":"open","jobId":"00000000-0000-4000-8000-000000000000"}
{"operation":"status","channelId":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}
```

These are `jh_station_phone` arguments; the identifiers above are placeholders.
Use an actual returned checkout job ID and then the returned channel ID.
`open` requires an eligible observed checkout state and the same owner/chat
binding as that job. It returns `phoneUrl`, `channelId`, `jobId`, `expiresAt`
and `ownerSignInRequired: true`. A URL is a locator, not an authorization grant.
The phone must sign in as the already configured Google owner before any task
details appear. This reuses the existing owner identity without new enrollment.
The separate, short-lived HttpOnly cookie and CSRF state authorize one channel;
the link alone cannot view a frame or send an input.

The phone displays the bounded checkout summary and reviewed controls. During
login, an identity challenge or payment handoff it can display a JPEG of the
actual Station browser and accept the user's touches, typing, keys and scrolling.
This is private interaction with the same browser context, order and profile
binding. It does not copy merchant cookies to the phone, open an independent
mobile checkout, or promise that existing logins on other devices will transfer.
The MCP tool exposes link/status metadata only; it cannot retrieve these images,
read private typed values, or operate the private input endpoint.

| Phone state | User action and continuation |
| --- | --- |
| `ready` | Choose the displayed controls, then use “선택을 마치고 대화에서 계속” to return the observed task to the conversation. |
| `needs_user` for authentication/challenge | Complete the required step directly in the private screen and choose “인증 후 계속”. The queue releases the phone hold only after the receiver observes the same task successfully. |
| `working` | Wait for the existing action's receipt. New actions are disabled; closing the task remains available. |
| `user_control` for payment | The user acts directly on the payment screen. There is no resume or model-executed final-payment button. |
| `outcome_unknown` | Do not repeat the effect. Refresh an available private frame or close; new input remains blocked. |
| `returned` | Read the observed summary and continue in the original conversation. This state is not purchase confirmation. |

### Product selection and phone order preparation

An exact Samsung Korea Buds4 Pro product URL can resolve to a one-unit
`draft`. This public choice carries no price or address. Resolve is read-only.
Check `execution.status` independently. A draft cannot create a PC profile,
authorize a new URL or constitute a merchant order. No merchant profile
is enabled by this change.

With a matching reviewed profile, open the selected URL with the returned
profile binding, wait for its observed result, then attach `jh_station_phone`
to that job. Only the authenticated phone owner can start preparation with
the displayed button. The server uses the encrypted original choice and
consumes at most one reviewed model, color, count or order-review control at
a time. It never uses a product-page “구매하기” button. Private login and
challenge steps pause preparation. After the owner resumes, keep the same
phone channel and browser. Other checkout tasks retain their normal return
behavior. Unknown controls, ambiguity, failed work or uncertainty stop the
plan. Refreshing or reading a status cannot start a plan.

The Buds review requires four headers (merchant, product, total and currency)
and twelve separate, unambiguous lines in any order. The existing phone
receiver can already transport those lines. The contract below is an
offline verification target. The merchant's actual DOM and routes still
need independent review. No real selectors, addresses or prices are inferred.

| Evidence | Exact line labels or values |
| --- | --- |
| Item | 모델명, 색상, 수량 |
| Delivery | 배송지역 제주 or 배송지역 제주 외, plus 배송 가능 |
| Prices | 상품금액, 배송비, 기본배송비, 추가배송비, 할인, 쿠폰할인, 기타할인 |

Require explicit nonnegative whole won on every price line, including zero.
Base plus extra must equal shipping, coupon plus other savings must equal
discount, and subtotal plus shipping less discount must equal the positive
total. Do not infer a delivery region from an account or address. Do not
map name, phone number, postcode, street or account fields as review targets.

Delivery refusal, incomplete evidence including former six-line reviews,
mismatched totals and unexpected content block handoff. The public status
API returns a bounded reviewStatus instead of an invalid review. Its source
receipt stays encrypted. The phone shows the reason and allows cancellation.
For valid reviews, review_required waits for an explicit authenticated tap
to open the private payment view, even after successful authentication.
A poll never starts that handoff. A changed order requires a fresh review,
including when regional fees and coupons offset each other. For a changed
draft the phone sends confirmedRevision only after the owner checks the new
review. The broker requires it to match the current receipt, strips it before
worker dispatch and rejects stale or missing acknowledgement. Reloading the
page clears the checkbox. An expired channel requires a new link to the
existing task. Only the user can submit payment. The real merchant catalog
remains empty.

Each new user action gets one request UUID. A transport retry keeps the identical
UUID and body; private effects are not automatically executed a second time.
The channel expires after at most ten minutes. Expiry or server restart revokes
the private link/session and does not automatically resume model automation.
The queue retains the phone hold. Read the original checkout job again; if its
status includes `phoneContinuationJobId`, query that actual follow-up job rather
than creating replacement work. This scoped pointer survives link expiry and
server restart without rewriting the original receipt. A new phone link still
requires current receiver/session checks and owner sign-in. Closing a Station
task does not cancel a merchant order, reverse a payment or imply a refund.

Before a private checkout input is dispatched, the queue stores only the
session ID and an HMAC of the command identifiers. A definitive reply to
that command on the original live channel clears the marker. Lost or
uncertain replies leave the session read-only across restart and link
expiry. A fresh frame may be inspected and the task may be closed, but
neither action authorizes another input.

Raw private typed values, authentication tokens and JPEG bytes do not enter MCP
results, ordinary logs, SQLite job records or the receiver's durable outbox.
They are handled in bounded transient private-channel memory; typed input is
cleared from the phone field immediately after sending. Durable state holds the
non-sensitive session fence, continuation IDs and existing normalized checkout
receipts. Regular reviewed controls continue to use the existing checkout
contract; passwords, OTPs and payment details belong only in the private screen.

#### Optional services and private review

The black SKU can show two separate opt-outs with identical source text.
Only a reviewed radio with the expected ID on the exact product URL gets
its service name in the phone view. The owner must choose each opt-out
individually. The phone offers no enrollment in either service. Each receipt
must remove only the option just selected. A fresh explicit prepare tap
continues the same plan after confirmation. The server keeps completed steps
and rejects changed labels, extra choices and early review requests.

For these draft entries, a final request requires a current private phone tap
on the verified final control, bound to the unchanged handoff review. A PC
gesture, stale view or later change to the amount cannot authorize a request.
At most one final attempt is forwarded per draft session, even if its result
is uncertain. A manual authentication step can still continue. Only merchant
evidence can confirm the outcome.

Run the offline developer check with `node station-checkout/draft-profile-audit.mjs
--profiles station-web-worker/checkout-profiles.json --url '<exact product URL>'`
from owner-setup. It reports static readiness only. An empty catalog blocks
execution, as do ambiguous routes and unconfirmed owner choices.

### Rollout and current limits

Server support and an updated receiver are both required. Inspect
`jh_station_checkout_worker_status.phoneControl` separately from the public-web
or checkout heartbeat. An old receiver cannot serve this path; phone creation
returns `phone_receiver_update_required` until the private receiver is ready.
The update delivery now has **18 runtime payload files**, as enumerated by
`station-web-worker/upgrade-station.mjs`'s `UPGRADE_REQUIRED_FILES`, including
`station-web-worker/phone-client.mjs` and `station-web/phone-contract.mjs`.
Use the verified update delivery and its manifest, preserving the existing
registration, credentials, browser data and installed runtime.

The checked-in production merchant list remains `[]` / `not_configured`.
Catalog entries do not establish executable merchant support, and no guessed
merchant profile is supplied. Synthetic HTTP/browser tests exercise the private
channel but are not evidence of a real phone controlling the hospital PC, a live
merchant order, or a completed payment. A reviewed exact merchant entry, receiver
rollout and actual same-order phone acceptance remain separate completion gates.
Existing site access restrictions remain in force. This section documents the
implementation and its operating requirements, not a completed deployment.

## Existing tool catalog compatibility

For clients whose installed tool catalog has not refreshed, the ordinary
`jh_ask_peer` tool advertises an explicit versioned compatibility protocol. Use
`actor: "development"`, `requester: "assistant_management"`, a nonempty `purpose`,
and omit `workInput` and `retryKey`. The final line of `question` must be the
following marker followed immediately by one compact `JSON.stringify` object:

```text
Check the currently connected Station receiver.
JH_STATION_WEB_V1={"operation":"health"}
```

The supported payloads are:

```json
{"operation":"health"}
{"operation":"submit","requestId":"example_station_request_0001","task":{"kind":"search","query":"제주 공항 공식 안내","provider":"google","limit":3}}
{"operation":"status","jobId":"00000000-0000-4000-8000-000000000000"}
```

For read-only site selection through an older tool catalog, use the separate
checkout marker with an exact nested request:

```text
Resolve the default checkout destination and report its entry configuration.
JH_STATION_CHECKOUT_V1={"operation":"sites","request":{"operation":"resolve"}}
```

The nested request supports `operation: "list"` with optional `category`, or
`operation: "resolve"` with optional `category`, `siteId` and `url`. A listed
site whose `execution.status` is `profile_review_required` is not configured
for browser preparation. `configured` describes installed rules only; a real
site visit and its returned evidence are still required to establish success.
For `list`, each site's execution status checks its homepage entry only. A
profile that covers a product link but not the homepage returns
`entry_review_required` for that list entry; use `resolve` with the selected
product URL to inspect its exact configuration. Selection does not silently
switch to a different site when the chosen site's profile is unavailable.

The same checkout compatibility marker exposes phone open/status through the
ordinary `jh_ask_peer` arguments described above:

```text
Open the phone window for the current checkout job.
JH_STATION_CHECKOUT_V1={"operation":"phone","request":{"operation":"open","jobId":"00000000-0000-4000-8000-000000000000"}}
```

For status, use `{"operation":"phone","request":{"operation":"status","channelId":"<returned 64-hex channelId>"}}`
after the same marker. Substitute the returned ID and serialize the entire
object with `JSON.stringify`. This path uses the same owner/chat checks and
returns no private frames or input values.

The example job ID is a placeholder. Use the actual returned job ID for status.
This compatibility handler invokes the same bridge with the same real owner and
chat checks. It does not bypass a client permission decision. An ordinary peer
question without the marker continues through the original peer handler.


## Exact routing and registration state


The Station handler must run before the generated host's broad `/station/*`
read-only handler. It handles only the exact setup, owner approval, verification,
phone page/auth/state/action and worker paths, including the separate private
`/station/phone/worker` receiver endpoint. Keep the existing NotebookLM worker handler ahead of that
prefix as well. The generated-host regression covers the combined production
configuration and the unchanged read-only tool catalog.

Registration and pending approval state are encrypted in
`private-station-web-enrollment.sqlite`; execution state uses
`private-station-web.sqlite`. Both belong to the existing private persistent
state directory. Keep those databases with the original owner key and policy.
Deleting them is not a reconnect procedure. Key, owner, policy or legacy
registration conflicts fail closed.


## Worker protocol

Authenticated JSON POSTs use `/station/web/worker`; redirects, cookies, browser
Origin headers and content encodings are rejected. The dedicated bearer is sent
only in the Authorization header to the locally configured HTTPS origin.

1. `heartbeat` reports `{workerId,hostname,adapter}` without claiming a job.
2. `claim` reports the same identity and returns `idle` or one job, its canonical
   task SHA-256, original assignment times, and a single-use lease.
3. The PC reserves locally before execution. It writes an encrypted recovery
   record before starting the browser and the final encrypted receipt before
   sending `complete`.
4. A new `complete` must match the currently registered worker, original
   assignment, lease, task digest, bounded result contract and execution interval. An identical receipt can be recovered after a lost
   response. A changed receipt is a conflict.

The worker's machine/timestamp fields are authenticated software reports, not
independent hardware attestation. A 30-second clock skew is tolerated; large
clock differences fail validation.

## Persistence and recovery

The owner's existing storage key derives a distinct Station queue key. The
separate `private-station-web.sqlite` encrypts tasks, worker information and
results using AES-GCM. No NotebookLM database or credential is repurposed.

- Readiness expires after 60 seconds without an authenticated heartbeat.
- Unclaimed work expires after five minutes.
- A claimed job has a 120-second lease. Losing the claim or reaching the deadline
  produces `outcome_unknown`; the server never redelivers it automatically.
- Terminal contents are deleted after one hour. Keyed, scoped replay markers
  remain, capped at 10,000 requests; exhaustion rejects new work instead of
  silently discarding duplicate-prevention history.
- The PC's encrypted outbox sends the same receipt after a connection interruption
  or process restart. A crash after reservation produces an unknown outcome rather
  than another browser run. A verified expired receipt can be settled without
  blocking subsequent independent work.
- Authentication rejection and permanent receipt conflicts stop the receiver.
  Temporary network errors use bounded exponential backoff. Ordinary logs contain
  status/reason/job identifiers, not bearer values, queries or page text.

## Result interpretation

| Status | Meaning and next action |
| --- | --- |
| `worker_not_connected` | No recent authorized receiver; check this PC's installation/registration and power state. |
| `owner_authorization_required` | Ordinary verified-owner OAuth is needed; status-only consent is insufficient. |
| `chat_session_required` | The MCP host did not supply the originating chat metadata. |
| `completed` | Bounded pages and an execution receipt were returned; inspect evidence for the requested facts. |
| `needs_user` | A login/captcha was observed. No bypass or automatic credential entry occurred. |
| `failed` | Read the fixed reason. No successful result is claimed. |
| `outcome_unknown` | The original execution could not be confirmed; do not automatically resubmit it. |
| `result_expired` | Contents were purged; the replay marker remains. |

## Verification

The existing Gemini-media workflow includes Station tests and real generated
host/OAuth/MCP integration. Its `/station/mcp` tests still require exactly the
original single read-only status tool.

```sh
node --test --test-concurrency=1 \
  jh-server/owner-setup/station-web/*.test.mjs \
  jh-server/owner-setup/station-checkout/*.test.mjs \
  jh-server/owner-setup/station-web-worker/*.test.mjs
node --test --test-concurrency=1 \
  jh-server/owner-setup/gemini-media/*.test.mjs \
  jh-server/owner-setup/station-readonly/*.test.mjs
```

The suite checks conversation isolation, actual HTTP authorization, concurrent
claiming, encrypted restart recovery, lost/changed receipts, URL/DNS/redirect
restrictions, bounded browser output and preservation of existing tool scopes.
Injected synthetic pages and loopback fixtures are labeled as such; they are not
live Korean Air, hotel or hospital-PC execution evidence.

Windows CI additionally runs the actual CMD-to-Node entry, separate-process
CurrentUser DPAPI recovery in Korean/space paths, native Task Scheduler XML
registration with an isolated no-op test task, and installer success/failure
ordering. Synthetic owner/browser fixtures and injected task tests are labelled;
none is evidence that the user has installed this package on the hospital PC.
