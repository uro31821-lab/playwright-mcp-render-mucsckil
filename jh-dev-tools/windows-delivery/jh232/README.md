# JH232 camera readback delivery verification

This folder contains the reviewed Windows updater and 56 synthetic regression scenarios. The native APK, original source ledger, private native sources and signing credentials are not published here. Tests create harmless synthetic parent/candidate ZIP files and replace only external Android/Windows boundaries in isolated fixture copies.

Run `tests/Test-JH232Delivery.ps1 -KitRoot delivery` under Windows PowerShell 5.1. This verifies the updater and actual CMD bootstrap behavior; it does not sign or install the Android app or verify camera behavior on a phone.

The updater accepts the exact JH231 saved-post-target parent payload, preserves the original signing certificate and application data, limits installation to one attempt, and independently reads back the installed package/version/certificate/APK hash. JH232 changes the camera status return method while preserving the rest of the supplied application.
