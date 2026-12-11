# Station — NotebookLM infographic delivery (offline first)

JH Station plan §12.1.1–12.1.2, phone-first input/output. Current worker handles one private PDF, one question, and source citations; it does not expose Studio generation or image delivery. Keep existing tools, queue, credentials and worker behavior unchanged.

Google documents the Studio infographic function and PNG download: https://support.google.com/gemininotebook/answer/16758265?hl=en-GB . This is a documented user interface, not proof of an authenticated API or an observed provider screen in this installation.

1. Offline artifact intake: verify bounded noninterlaced RGB/RGBA PNG structure, CRC, dimensions, compressed scanline bounds and SHA-256. This candidate deliberately rejects unsupported PNG variants pending real provider observation. No live browser, queue, storage, account, output delivery or permission change. Structure is not evidence of provider origin or correct content.
2. Independently verify the configured NotebookLM worker and owner-only notebook using the existing read-only preflight (#324/#325). Inspect authorized real Studio controls and source-selection capability; do not infer selectors, circumvent restrictions, or upload/submit automatically.
3. Only after provider support is observed, design an explicit user-requested generation operation tied to the exact notebook/source digest and settings (language/orientation/detail). Bind original operation and resulting artifact identity, prevent double generation after uncertain outcomes, and stop at authentication/permission limits.
4. Verify a downloaded original PNG from that exact operation. Keep private sharing settings unchanged; separate byte integrity, source binding, provider provenance, factual review, and owner-authorized delivery. Provide a bounded private result route that can be opened/saved on the phone. No public sharing link, hidden API or paid call by default.
5. Test wrong account/notebook/source, quota, timeout, duplicate, malformed/truncated download, cross-chat access, and expiration; require actual phone acceptance separately. Do not call a feature complete merely because offline validation passes.

This candidate implements only step 1. It does not create an infographic or install a PC update. The final delivery format and bounds must be confirmed against authorized actual provider exports before wiring the helper into production.
