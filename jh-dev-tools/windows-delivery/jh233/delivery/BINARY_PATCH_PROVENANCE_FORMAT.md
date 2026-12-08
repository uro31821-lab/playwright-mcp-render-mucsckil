# JH233 binary patch provenance

Required schema: JH233_CAMERA_SEQUENCE_BINARY_PATCH_PROVENANCE_V1.
Top-level fields remain schema, parent, candidate, changedEntries, patch, manifest, baselineProfile, validation.
The parent is the exact JH232 unsigned payload, its complete entry map and unchanged SOURCE_LOCK digest.
The candidate must match the reviewed unsigned APK hash and bytes. Parent and candidate entry sets must be identical; exactly the hardcoded changed-entry list may differ.
patch contains only classDescriptors and purpose. purpose is DISTINCT_VERIFIED_SETTINGS_WITHIN_PARENT_COMMAND, and classDescriptors must exactly match the reviewed source allowlist.
Manifest and profile evidence do not replace direct file, hash, certificate, or entry-map verification.
The private data/HISTORY_BINDING.json is separately SHA-pinned in DELIVERY_PINS.json, the runner, and bootstrap; it binds the specific prior stopped JH232 run, not this candidate APK and not installation consent.
