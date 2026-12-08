# Camera settings acceptance and sequence support

This folder stores the generic, reviewable client change for the private
JH Secure Live plugin. It contains no phone identifiers, native APK/source,
signing keys, user photographs, or private delivery history. The application
artifact and its engineering evidence are delivered separately.

The settings-only host now consumes the current six-field acceptance response,
then independently reads bound V2 status and compares the requested settings.
Legacy native verified receipts remain supported. It obtains a current baseline
before relative adjustments and rejects conflicting aliases, stale observations,
different bindings, or an embedded claimed readback. A mode change can reconcile
exactly the next session generation in the same Activity/window, with the native
predecessor and actual requested mode both verified. Recovery reads receipts and
status only; it never replays an unknown write.

The JH233 native change separately permits distinct canonical settings within one
parent command only after the preceding setting is verified and durably recorded.
The same canonical setting is still a duplicate within that parent. This overlay
does not add a new free-form batch parsing API or alter remote shutter/AUTO behavior.

## Reproduce

Run `python jh-dev-tools/camera-settings-sequence/check_regressions.py` with Node.js
22 or newer and Python 3. It reconstructs the exact 1.34.326 baseline from the four
original files over identical dependencies, runs both suites, and requires the
same four historical reference/A-B-C fixture failures. Those failures are visible
in the result; they are not converted into passing tests. The baseline has 19/23
passing cases and the candidate 48/52, with no new failures. New settings acceptance,
binding, readback, mode transition, and no-replay cases pass. These are host fixture
tests, not Android or phone execution.

Only changed plugin files are overlaid in the actual private plugin release.
The unchanged generic dependencies included here make the tests reproducible and
do not update the production server or unrelated plugin features.
