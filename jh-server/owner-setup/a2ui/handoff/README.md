# A2UI P6: same-workflow Station and Pickle/Muse handoff

This is the source pilot for integrated plan edition 25, §12.8 step 6. The
default-OFF flag is `JH_A2UI_HANDOFF_PILOT=1`. It adds
`jh_a2ui_handoff`, `jh_a2ui_handoff_resolve` and the isolated code-only resource
`ui://jh-a2ui/handoff-v0.1.6.html` to the existing authenticated owner runtime.
Source availability is separate from deployment, flag activation, actual
ChatGPT/phone acceptance and formal adoption.

## Original producers

The display tool accepts only `request`. The resolver accepts only `request`
and `selection`. Both reject extra top-level arguments before the handler runs.
Each Pickle producer is paired with its own report shape in the published
input schema and at runtime. Source, session and business checks still apply
after structural validation.

Station requests contain only `domain: "station"`, the existing `jobId`, and
an optional existing `channelId`. The adapter reads the original
`stationBridge.checkout.status`, optional phone **status**, and health under
the same ordinary owner claims and current chat metadata. It follows at most
eight original phone-continuation jobs, rejects cycles and mismatched job,
checkout session, merchant, receiver or channel identity, and keeps original
and continuation receipts separate. The native result validator, worker
contract and 30-second execution-clock tolerance are reused.

The Station queue's `completed` describes a completed preparation action.
Phone `returned` describes returning to the same task. A `closed` window is
not merchant cancellation. None of these establishes a paid order, refund or
current merchant result. Displayed original totals, KRW and options come from
the original receipt. Status reads may perform the queue's existing expiry
maintenance; the pilot does not claim database immutability.

Pickle requests contain `domain: "pickle"`, an exact `support_follow` or
`refund_trace` report and its original source/workflow context. The report is
a supplied snapshot, not an authenticated live provider query. The adapter
validates the original contract and inert authority flags and preserves the
report's full prose. It does not parse prose into new case states or rerun
support/refund engines. Case counts, logical-question counts, display numbers,
drafts, original payment rows and currency units keep their original meanings.
Unknown values stay unknown. Pending or provisional refunds do not become
posted refunds. Rows beyond the twenty-record display limit have explicit
omission counts; the full report still contributes to revision binding.

`pickle-contract-provenance.json` pins the reviewed original producer source.
The later private P16 registration and the separately observed LIVE plugin
version are distinct; this adapter does not claim that all private source was
deployed to the LIVE plugin, nor expose P16 as a new native producer.

## Binding, review and delivery

The authenticated owner/chat binding and exact original workflow identity
determine `taskId`. `sourceRevision` covers original report/receipt contents,
conditions, amounts, options, original source timestamps, action resolutions
and meaningful receiver/profile state. Read timestamps and the receiver's
heartbeat timestamp do not invalidate an otherwise identical review.

The UI uses **select → review → 이 업무로 이어가기**. It waits for the standard
MCP Apps model-context acknowledgement, checkpoints local delivery state and
then sends one standard `ui/message`. It never invokes `tools/call` or a
legacy message fallback. Delivery accepted/unknown locks survive updates and,
when the host supplies OpenAI widgetState, reopening. Local stored state holds
selection and replay barriers, not original records, authentication, approval
or transaction evidence. Standard MCP context alone does not promise durable
widget recovery.

Changed source revisions invalidate the old review and delayed transmission.
Old observations cannot roll the current source back. Equal-time conflicting
sources block handoff until a new source check. A late acknowledgement does not
revive an invalidated request. A stored delivery receipt is not external
execution evidence.

The resolver reads Station records again or validates the freshly supplied
original Pickle report, then matches task, revision, context and selected
action exactly. It returns only an original record-inspection resolution,
eligible original user-surface arguments or same-source Pickle review context.
It performs no authentication, PIN/OTP entry, payment, message sending, refund,
job submission or automatic replay. Original workflows retain their existing
user action, authorization and independent result checks. Changed payment
terms require new review; uncertain outcomes require original result
inspection before further execution.

## Presentation and protocol

Normal prose keeps `🏴‍☠️ 비서관리비서:`. Tables, record details and selections use
neutral light/dark surfaces. There is no normal image export or image model
call. Long source prose is available in a disclosure. The same facts, original
links and numbered choices remain available as text if the widget or handoff
API is unsupported. A local message delivery never says that a merchant
transaction query has started.

The local catalog and adapter remain version 0.1.0. The renderer is 0.1.6. Emitted messages use A2UI
1.0 and the existing MCP Apps protocol 2026-01-26 with SDK 1.25.2 and Zod 3.25.76.
Strict SDK-compatible root objects cover success and structured error results;
full success validation additionally matches the model to its exact surface.
Validating emitted messages is not a claim of full A2UI conformance.

### Mobile summary and handoff, renderer 0.1.6

The phone layout groups **related** information inside a variable number of pale gray
panels with thin borders: source/context, result records, follow-up choices,
selected-work detail, review and original links each receive their own grouping
when present. This is **not** a mandated three-tier layout; hidden groups do not
consume space. Text is reduced from an 18px base to 16px, with smaller section
headings/captions; tap targets remain at least 48px. Panels use matching neutral
surfaces in dark mode. The fallback view uses the same semantic group styles.
These presentation changes never modify the original source, selection binding,
review gates, send path, payment authority or business logic.

The phone layout presents a short two-column result summary before original
details. Refund states and exact remaining amounts are visible together;
pending, provisional, reversed, disputed and excess amounts retain their
original meaning and are never added across currencies or payments. Every
original record, full field list and precise timestamp remains available in
closed disclosures instead of three narrow, fully expanded columns. Report
limitations and omitted-record notices remain visible.

**뒤로** keeps the local choice. **선택 취소** clears the unsubmitted choice
and closes review. Neither sends a message or cancels the underlying task.
The preview shows the exact outgoing handoff. Supplied report fields stay
in the review panel and are excluded from the outgoing instructions.

Below 600 CSS pixels, opening review puts **대화로 보낼 내용** and the
full message above the original summary. The heading takes focus so a
second Enter cannot send the message. Tab reaches **뒤로**, **선택 취소**
and **이 업무로 이어가기** in that order. **선택 내용과 근거 보기** retains
the original explanation and fields. The shorter Pickle message limits
the handoff to a same-task review of the original report. Station keeps
its existing wording. Browse mode and the two-column summary are unchanged.

A host cancellation while awaiting the model-context acknowledgement
invalidates that confirmation. No delayed acknowledgement can then send
the message. A message already posted cannot be recalled. Late widget
state can lock a previously sent or uncertain handoff. It cannot restore
a cancelled draft. A stale first result on reopen preserves the newer
checkpoint until current source data returns. These protections apply
when the host provides the corresponding notifications or stored state.

When a checkpoint for the same source adds only retirement history or a
later read time, the existing confirmation can finish. The widget uses the
latest read time to reject older results and keeps the original timestamps
on screen. A pending recheck still requires fresh source records.

A late saved state with a newer source revision, a conflicting revision at
the same time or an outstanding recheck also stops an older review, even
if the saved state has never sent a message. The widget waits for original
data, retains earlier delivery locks and never imports the late draft.
Selecting a different action after delivery keeps the receipt attached to
the action previously sent. A changed revision cannot reuse a current label
to describe the earlier handoff.

The handoff widget treats an internal or unspecified RPC error after
`ui/message` as uncertain. It blocks resending after a possible delivery.
Invalid requests, unknown methods and invalid parameters remain explicit
rejections. Other widgets retain their existing transport policy.

Station checks phone expiry after the final read in both tools.
Optional preparation data comes only from the existing phone status
service. The adapter validates the canonical draft and compares the review
with the original choice. The order review checks all twelve selection,
shipping and discount fields. A matched review still needs the owner's
phone confirmation. Only a matching user-control record can indicate the
manual payment stage. A changed or mismatched review, ongoing preparation
or a stopped plan leaves only the original record inspection action.
The status read never starts preparation.

Ordinary responses use the existing assistant prose and concise chat tables.
The widget is used when expandable source records or workflow selection help.
This is a phone layout at 360/390 pixels, not a desktop table scaled down.

The resource URIs from v0.1.0 through v0.1.5 return current HTML on a fresh read.
New descriptors point to v0.1.6 for a new cache key. Already-open or cached
widgets may retain earlier code. Verify live host rendering separately.

## Verification boundaries

Focused source tests cover original encrypted Station queue binding, same-task
continuation, source changes, original status semantics, strict input/output,
report numeric invariants, explicit delivery, reopening and replay guards.
The generated owner HTTP test retains all previous flag combinations and adds
handoff alone and all six pilots. The browser harness uses synthetic source
records and loopback HTTP at 360, 390 and 1280 pixels. Mobile touch tests
pass the captured selection to the real resolver in the test process and
check changed reports, other tasks and other chats. The iframe cannot
call any tools. No real account, device or external transaction is used.

The common Primary PIN source is inherited unchanged from the current operating
branch. No production environment setting, real account, physical phone,
payment provider, APK or original calculator is changed by this source unit.
