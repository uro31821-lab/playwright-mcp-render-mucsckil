# JH233 camera sequence updater review

This folder publishes generic launcher source and harmless Windows PowerShell 5.1 fixtures. It does not include an APK, Android source, credentials, signer locators, private historical run IDs, real phone records, or the private `HISTORY_BINDING.json` value. The original JH232 FIX2 security controls remain in the generic launcher. Release pins identify the reviewed unsigned JH233 candidate and parent JH232.

The private delivery includes a hash-pinned historical binding that selects one particular earlier stopped JH232 run under the original J232 staging directory. Its old APK identity remains JH232 even though the candidate and new staging folder are JH233. Reading that historical record is never installation consent.

## Current checks

`Test-JH233Delivery.ps1` requires Windows PowerShell 5.1 and parses every production and fixture script. It runs 75 independent harmless scenarios: 56 launcher/entry-map/signature-boundary/receipt/no-replay cases adapted from the reviewed delivery tests, and 19 current history, receipt binding, event snapshot, approval predicate and single-install journal cases. A successful older JH232 run does not count as a current JH233 result.

The fixtures create synthetic ZIP payloads with no runnable Android code, synthetic historical receipts, and isolated temporary directories. They mock signing, device tools and the interactive UI boundary. Dedicated history tests invoke the actual FIX2 gate and only replace the operating-system event and known-folder sources. The ordinary updater fixtures retain actual identity/entry-map validators, consent predicates, staging checks, and the single-install journal. Literal expected hashes are substituted only inside fixture copies so synthetic input can reach those production predicates; there is no production test or approval bypass option.

Run on Windows PowerShell 5.1:

```powershell
python ./jh-dev-tools/windows-delivery/jh233/tests/check_source_guards.py
& './jh-dev-tools/windows-delivery/jh233/tests/Test-JH233Delivery.ps1' -KitRoot './jh-dev-tools/windows-delivery/jh233/delivery'
```

`check_source_guards.py` verifies reviewed release pins, the existing FIX2 safety function bodies, exact whole-parent entry-map comparison, UTF-8 BOM/CRLF requirements, and public/private separation. It does not substitute for the Windows parser or scenario run.

The isolated JH233 workflow also runs the independent client-settings regression comparison on Node 22. Windows results apply to this exact generic source and synthetic fixtures; they do not establish original-key availability, Windows event-log health, signing success, installation success, or on-device camera behavior.

## Preserved installation behavior

The bootstrap reads only the explicit allowed delivery files into a physical local staging folder, with exact hashes and parser checks. The original certificate/key-discovery restrictions, before-sign/before-dialog/before-install event snapshot checks, current default-No consent bound to this run and same device/parent/signed APK, complete installed parent entry-map check, and durable single-attempt install journal remain. Unknown results cannot cause an automatic second install. Current native candidate validation is held privately and must match the published digests before any delivery.
