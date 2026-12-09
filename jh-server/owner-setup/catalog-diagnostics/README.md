# Catalog response repair and verification

This patch repairs a reproducible HTTP-serialization compatibility defect and adds opt-in evidence for a controlled catalog refresh. It does not assert that a successful local response was received or stored by ChatGPT.

## Changed boundary

The final additive Gemini composition reversibly replaces the older `res.end()` body rewrite with `installCatalogResponse56()` at the public MCP `Transport.send()` boundary. Only a matching single POST `tools/list` response is eligible. A missing top-level `securitySchemes` array is copied from the same tool's existing `_meta.securitySchemes`; explicit schemes and every other SDK field remain intact. The existing parent's header-framing policy, fixed security baseline, OAuth decisions and tool handlers are preserved.

The local A/B comparison used the same synthetic tool and real SDK HTTP transport. SDK 1.25.2 used `end(body)` and the old mirror worked. SDK 1.32.2 used `write(body)` followed by `end()` and the old mirror missed the body. The new boundary handles both. These observations establish a compatibility defect, not the production cause of a stalled catalog.

The generated runtime imports from below `owner-setup`. Its package and lock file pin SDK 1.25.2 and Zod 3.25.76. The top-level `jh-server` SDK range alone cannot establish the version loaded by that runtime. Record the resolved entry, lock hashes and installed graph before changing a production build.

## Diagnostic record

`JH_CATALOG_DIAGNOSTICS` defaults to OFF. With its value exactly `1`, the observer measures the actual Node HTTP response body across `write()` and `end()` while preserving the original callbacks, encodings, return values and backpressure. It classifies the actual Content-Type, including headers passed to `writeHead()`.

The new `JH_CATALOG_DIAGNOSTIC_V1` record contains a generated trace ID, time, source/deployment metadata when available, runtime/lock hashes, Node/SDK/Zod versions, response status, byte count, wire hash, and a catalog count/name/definition hash summary. Only complete JSON within the bounded capture is parsed. SSE, batch responses, incomplete responses and a capture overflow are explicitly classified; no new SSE or batch behavior is introduced.

No request body, question, tool arguments, token, cookie, arbitrary URL/query, exception message or full tool definition is emitted by this diagnostic. This statement is limited to this new record; it is not a claim about every pre-existing server log. `peerReceiptVerified` and `hostCatalogStorageVerified` remain false. A local `finish` event is not remote acceptance.

## Candidate checks

Run relevant tests serially because existing source-generation tests share their generated output locations:

```bash
node --test --test-concurrency=1 jh-server/owner-setup/gemini-media/gemini-*.test.mjs jh-server/owner-setup/catalog-diagnostics/catalog-response.test.mjs
```

The generated-host regression compares the complete client and raw-HTTP catalogs and preserves the existing 93 tool names within the current 109-name set. The additional Station tool connects only the original active public search to its owner-authorized phone handoff. The regression also checks the 20 peer-input branches, the five changed legacy descriptions, the expected search enum, security metadata, plain/query endpoint behavior and reverse-to-parent source integrity. The Gemini image-contract patch intentionally changes two descriptions/input bounds and is allowed to coexist with these checks.

The CI matrix fixes Node at the observed production build version, 26.14.0, and records actual dependency resolution. Its controlled SDK variants are test environments only. It does not change the production dependency declaration or lock files.

## Controlled production verification

1. Preserve the currently running deployment reference, source SHA, Node version, both import locations' actual SDK/Zod resolution, lock hashes and installed dependency graph. A source SHA alone is not a complete rollback artifact when a root dependency range is unlocked.
2. Confirm the exact candidate's required CI results and the available rollback route. Do not weaken fixed-source, attestation, authentication or request-size gates.
3. Apply the reviewed candidate through the existing release path and confirm the resulting deployment/source. Enable diagnostics only for the bounded verification window.
4. Capture the existing endpoint's complete catalog without executing business tools. Use the same App and existing OAuth connection for one supported catalog refresh. Match the refresh window to the new response trace; do not repeatedly refresh unchanged conditions.
5. Independently inspect the App's stored tool list and the active conversation's exposed definitions. Require the expected tool names and full relevant schemas, then verify one non-billable authorized operation through the existing authenticated route. A count or an unauthenticated public listing alone is insufficient.
6. End the diagnostic window. If the App remains stale after a confirmed complete response, retain the trace and exact App metadata for the existing support case; do not replace the App ID or reconnect OAuth as an unverified workaround.

## Rollback boundary

Reverting the composition change restores the original parent bytes and the prior end-only behavior. A plugin overlay rollback and a server deployment rollback are separate actions. Restore changed plugin files from the recorded base release while retaining unrelated concurrent updates. Use a verified preserved server deployment/dependency state for production rollback; do not assume rebuilding the old source recreates its prior packages. No production deployment, rescan, paid API call or rollback is performed by these scripts or tests.
