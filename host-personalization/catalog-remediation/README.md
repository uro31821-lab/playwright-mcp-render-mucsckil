# JH plugin input-contract remediation overlay

This directory preserves the changed skill and support source from the reviewed JH Secure Live 1.34.327 baseline. `plugin-overlay/` is a **partial update**, not a standalone plugin archive or a replacement for the existing personalization overlay.

The managed-plugin candidate is 1.34.328. Its upload adds the same-identity manifests with only the version changed, and overlays the 16 files preserved here. App bindings, MCP configuration, presentation, audience and omitted release files must remain unchanged. The actual update must use the currently read backend release as its concurrency guard. The source candidate does not establish that the managed update or a conversation refresh has occurred.

## Behavior

- Peer requests with structured input use the current host's actual `jh_ask_peer` definition. Known old definitions can use only an existing receiver-specific marker path. Total serialized question content must fit 2,200 Unicode codepoints. Original input is never shortened; blocked requests preserve it in a nonenumerable immutable error property and dispatch no external request.
- Unknown or names-only tool metadata blocks structured input. A caller must pass the real current definition through its existing adapter. Server catalog fixtures are test evidence, not authorization to substitute a newer tool definition for the host.
- The release auditor derives the request key with a pure helper instead of opening a fake peer call.
- Gemini photo preparation and the common tool selector enforce 1MiB decoded images and account for serialized request size. They do not prove ChatGPT's private final envelope size. Pending larger-image tasks retain their original input and identity; changed-photo retries under an existing digest are not automatic.

## Validation scope

The reviewed plugin candidate passed 114 affected peer/ordinary/M4/Station tests and 22 Gemini planner tests. The full hub run had 1,189 passes and one failure in an unchanged routing-contract test; that same failure was reproduced on the unmodified baseline. It is not reported as a complete passing suite. The routing implementation and that assertion were not changed to obtain a green result.

The server input-contract and catalog-composition changes are under `jh-server/owner-setup`. Their integrated local suite passed 143 tests on Node 24.22.3 with nested SDK 1.25.2. The new runtime-fingerprint module passed five dedicated tests. Exact Node 26.14.0 evidence is produced by the new PR workflow.

Restoring these files requires a guarded partial update from the recorded original release, preserving unrelated intervening changes. Do not install this folder as a new App, replace the App ID, delete other skills, relink OAuth or execute paid APIs as part of this overlay.

`plugin-original-to-candidate.patch` preserves the exact original bytes of the nine modified files as a reversible diff. `plugin-overlay-hashes.json` identifies their original/candidate hashes and the seven added paths. Apply the reverse patch only to a matching extracted candidate, verify every restored hash, and handle added files only after checking that no newer release references them. Then construct a guarded update using the current manifests with an accepted newer version; do not overwrite concurrent metadata or force an older semantic version. The local reverse-patch check restored all nine original hashes. No rollback is automatically executed.
