# A2UI P5 — camera / EQ selection and Android response

`JH_A2UI_DEVICE_PILOT=1` exposes `jh_a2ui_device` and the separate read-only `jh_a2ui_device_resolve`. The flag defaults **OFF**. The resource is `ui://jh-a2ui/device-v0.1.0.html`; renderer, adapter and catalog are 0.1.0. A2UI 1.0 and MCP Apps 2026-01-26 remain pinned; no new package or Android build is introduced.

## User flow

The assistant keeps ordinary `🏴‍☠️ 카비서:` / `🏴‍☠️ 이비서:` prose. The neutral view shows original setting options, details, source links, explicit review and a separate **last device response** table. Nothing is preselected. Back and cancel keep the selection. No image is generated, and reference image sources remain original links.

The explicit confirmation sends selected context through `ui/update-model-context`; after the host acknowledges it, a single standard `ui/message` asks the same conversation to continue the existing setting operation. This acknowledgment only proves delivery to the conversation. It is not Android acceptance or application evidence. UI controls never call tools.

The continuation rereads the current task/source/device/options and calls `jh_a2ui_device_resolve` with `jhDeviceSelection.confirmedSelection`. The resolver compares the authenticated owner/chat and exact original setting version, then returns the existing native tool's arguments. Camera uses the byte-identical original `compileSettings` serializer; audio uses the original `normalizeAudioCommand`. There is no new EQ calculation, natural-language parser, command identifier or execution authority.

The existing authorized device workflow owns the real `BEGIN_COMMAND` and its exact current command ID. After that workflow sends the native setting, update the same view with `execution:{commandId,optionId}`. If `execution` already exists, inspect that result first; never automatically restart an unknown request. Independent device status refresh uses only the original status tool and original command/task/device binding. Displaying this view does not itself query a phone or create a command.

## Original job observations

`runtime.mjs` composes small passive hooks into the original owner host:

1. Existing camera/audio tool handlers run in an observation-only `AsyncLocalStorage` scope derived from the actual owner OAuth claims and current chat metadata. Original OAuth and command wrappers remain outside this scope and unchanged.
2. The original `mk` records the original job object in a `WeakMap`, including request identity and signature fingerprints. No task ledger, result database, approval grant or device command is created.
3. The original completion handler records a proof only after its current-session, device, HMAC, nonce and durable-completion checks have accepted the result, and before it erases the original signing fields.
4. A display read obtains the current binding and original jobs from host-only closures. Only original objects, unchanged request data and matching completion hashes can support an observation. Caller JSON, copied jobs, model flags and widget state are not evidence.

Camera application requires the exact canonical setting request, authenticated acceptance and a newer independent camera status for the same current device, command, task, secure session and camera target. Mode/style and readiness must agree. A camera Activity generation change is accepted only under the existing narrowly defined mode-change successor rule with a matching prior observation. Unavailable, stale, changed or unconfirmed evidence stays unconfirmed.

Audio application follows the archived original Android producer contract recorded in `audio-contract-provenance.json`. It separates setting storage, armed state, playback/session waiting, native readback, and owned-effect release. Native output formats lacking the required current-session/profile/readback evidence cannot become an applied state. The archived producer and synthetic tests do not prove the user's current installed APK or a live listening result.

The registry is observational and process-local. If the original job or process is gone, the result is **unknown**. A durable journal's received-result marker alone cannot restore application values. Hook failures do not change the original execution path; they remove display evidence and therefore cannot create an application claim.

## Schema and recovery

Public input accepts camera settings or an original audio command, explicit Android target, current source/task identifiers, optional selected option and an existing execution reference. It has **no** receipt, `verifiedByHost`, native readback or engine-status input field. The device ID, task digest, native command and internal request IDs are excluded from the display model. Input may still be supplied to a host iframe, so this is not a secret-storage boundary.

Choice identity depends on the authenticated owner/chat, source, task, target and canonical options. Response updates and observation time do not change that identity. The renderer can update the response table while preserving selection and delivery locks. A mismatched source cannot continue an in-flight confirmation.

`widgetState`, when supported, contains only the selected option and conversation-delivery state. Pending/sending recovery becomes unknown; accepted or unknown states remain locked. It contains no device application evidence. Reopening a historical tool output displays the last recorded response and its times, rather than asserting a fresh live device state. Unsupported hosts retain the same text/number choices and source links.

## Verification boundary

Use the focused Node contracts and the existing generated-owner HTTP and browser CI gates. Fixtures are explicitly synthetic. Browser checks create JSON receipts; images are limited to failure diagnostics. Real ChatGPT rendering, phone selection and actual camera/EQ application are separate acceptance work. This implementation does not connect to a real phone, dispatch `BEGIN_COMMAND`, build/install an APK, launch an app, control playback, take a photo or generate a reference image.

Related contracts: [original camera](../../kabiseo-camera-v0256/camera-flow.mjs), [original audio](../../ebiseo-audio-v05/audio-contract.mjs), [MCP host bridge](../renderer.js), [original signed completion](../../jh168-mobile-unification/stage26-completion-delivery-patch.mjs).
