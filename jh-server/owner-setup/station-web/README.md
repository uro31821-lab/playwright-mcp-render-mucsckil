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

The Windows bundle has a single `실행.cmd` entry. It locates existing Node and
Playwright, checks the chosen installed browser, verifies its payload manifest,
and places this receiver in a separate versioned directory below the existing
user's JHStation state. It preserves existing workers and browser profiles.

The receiver generates a dedicated random bearer locally. Windows CurrentUser
DPAPI protects the bearer together with the exact bridge origin. Its raw value
never goes in the bundle, process arguments, logs, source control or chat.

The installer reports only these registration values in `RESULT.txt`:

- `JH_STATION_WORKER_TOKEN_SHA256`: SHA-256 fingerprint of that PC's bearer.
- `JH_STATION_WORKER_HOSTNAME`: actual `os.hostname()` from the receiver.

The operator must register those exact two values on the intended existing
bridge. A fingerprint alone is not a bearer credential. A deployment with neither
value configured leaves dispatch unavailable and does not authorize a PC.
Do not substitute a fabricated fingerprint or copy another worker's token.

After server registration, rerunning the same entry checks the authenticated
heartbeat and registers `JHStation-PublicWeb` for the same Windows user's logon.
It uses an interactive, non-elevated task because the credential belongs to that
Windows user. The PC must be powered on, awake, online and logged in; service
account execution and running while logged out are not claimed. Task removal
retains the user's encrypted state and prior results.

An installation/heartbeat success is still not a browser-task success. Submit a
public query, obtain the result through the ordinary MCP, and compare its worker
hostname, task digest, timestamps and actual page content. Hospital-PC E2E must
be recorded separately from local synthetic tests.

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
4. `complete` must match the worker, lease, task digest, bounded result contract
   and execution interval. An identical receipt can be recovered after a lost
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
