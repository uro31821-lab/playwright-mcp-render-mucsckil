# JH Station: public web round trip

This module connects the existing ordinary, owner-authorized ChatGPT MCP to a
separately authenticated PC receiver. A request is persisted on the owner's
bridge, claimed once by the configured PC, executed in a new anonymous local
Chrome/Edge context, and returned to the originating chat through its job ID.

The first adapter supports Google/Naver public search and reading up to three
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
- V1 uses public, anonymous GET/HEAD navigation. It does not control the clinical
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

The example job ID is a placeholder. Use the actual returned job ID for status.
This compatibility handler invokes the same bridge with the same real owner and
chat checks. It does not bypass a client permission decision. An ordinary peer
question without the marker continues through the original peer handler.


## Exact routing and registration state


The Station handler must run before the generated host's broad `/station/*`
read-only handler. It handles only the exact setup, owner approval, verification
and worker paths. Keep the existing NotebookLM worker handler ahead of that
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
