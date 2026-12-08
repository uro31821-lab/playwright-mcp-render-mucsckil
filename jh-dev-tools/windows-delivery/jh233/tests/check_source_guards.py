#!/usr/bin/env python3
"""Read-only source/pin preservation checks; never runs PowerShell or device tools."""
from pathlib import Path
import hashlib
import json
import re

ROOT = Path(__file__).resolve().parents[1]
KIT = ROOT / 'delivery'


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def sha(value):
    return hashlib.sha256(value).hexdigest()


def functions(source, marker):
    matches = list(re.finditer(r'^function ([A-Za-z0-9_-]+)', source, re.M))
    result = {}
    for i, match in enumerate(matches):
        end = matches[i + 1].start() if i + 1 < len(matches) else source.index(marker)
        check(match[1] not in result, 'duplicate function: ' + match[1])
        result[match[1]] = source[match.start():end].strip()
    return result


main = (KIT / 'internal/JH233-UPDATE.ps1').read_text(encoding='utf-8-sig')
boot = (KIT / 'internal/BOOTSTRAP.ps1').read_text(encoding='utf-8-sig')
pins = json.loads((KIT / 'DELIVERY_PINS.json').read_bytes())
expected_pins = {
    'schema': 'JH233_BINARY_PATCH_RELEASE_PINS_V1',
    'package': 'com.koreanlifehub.bridge',
    'fromVersion': '232',
    'fromName': 'jh232-camera-readbackv2-secure56',
    'toVersion': '233',
    'toName': 'jh233-camera-sequencev1-secure56',
    'unsignedSha256': '343007443ac60b62730624ebd129e7b60e7fea4b9099358f3def5bf466e1de45',
    'unsignedBytes': 122965832,
    'sourceLockSha256': 'cb930936ff066f3a93e72718bb95d2c101b3fb5fb19d7871194fe22de37e2317',
    'binaryPatchProvenanceSha256': '04b6c096ee24922b0ac765d17951f192e3118c3fb12960ff31bf96a94002862b',
    'historyBindingSha256': '7c1c00e28ff0388e21219b350b5f7f67f487fa99080604d032bf52ce9835ee7d',
    'certificateSha256': '7cc577efe48e865fdbe799b92aa9edf89724631361ae97979f2b8e4a940a288b',
}
check(pins == expected_pins, 'reviewed release identity changed')
check(len(pins['toName']) == len(pins['fromName']) == 32, 'same-length manifest version names')
check("$ParentUnsignedSha = '42717011242945713e80a5b2f9697ea8f01e7f346eb33ba3c2ea6d1dd113aac7'" in main, 'parent232 hash')
check('$ParentUnsignedBytes = [int64]122965660' in main, 'parent232 bytes')
check("$ParentSourceLockSha = '" + pins['sourceLockSha256'] + "'" in main, 'parent source lock')
check("$ExpectedHistoryBindingSha = '" + pins['historyBindingSha256'] + "'" in main, 'private history digest pin')
check("if((Sha256 $pinPath) -cne '" + sha((KIT / 'DELIVERY_PINS.json').read_bytes()) + "') { throw 'REVIEWED_PINS_MISMATCH' }" in main, 'runner pins file binding')
check("if($runnerHash -cne '" + sha((KIT / 'internal/JH233-UPDATE.ps1').read_bytes()) + "') {throw 'RUNNER_NOT_REVIEWED'}" in boot, 'bootstrap runner binding')
check("if($rel -ceq 'data\\app-release-unsigned.apk'){$limit=122965832}" in boot, 'exact copy limit')

trusted_text = boot.split('    $trustedInputs=@{\n', 1)[1].split('    }\n', 1)[0]
trusted = dict(re.findall(r"^        '([^']+)'='([a-f0-9]{64})'$", trusted_text, re.M))
check(len(trusted) == 10, 'exact trusted file set including private history')
for relative, digest in trusted.items():
    path = KIT / relative
    if path.is_file():
        check(sha(path.read_bytes()) == digest, 'trusted source digest: ' + relative)
for relative, key in {
    'data/app-release-unsigned.apk': 'unsignedSha256',
    'data/SOURCE_LOCK.json': 'sourceLockSha256',
    'data/BINARY_PATCH_PROVENANCE.json': 'binaryPatchProvenanceSha256',
    'data/HISTORY_BINDING.json': 'historyBindingSha256',
}.items():
    check(trusted[relative] == pins[key], 'private input digest: ' + relative)

records = json.loads((ROOT / 'tests/FIX2_FUNCTION_PINS.json').read_bytes())
count = 0
for relative, record in records['records'].items():
    source = (KIT / relative).read_text(encoding='utf-8-sig')
    parsed = functions(source, record['marker'])
    for name, expected in record['functions'].items():
        check(sha(parsed[name].encode()) == expected, 'FIX2 preserved function: ' + name)
        count += 1
    if 'wholeParentEntryMapTailSha256' in record:
        tail = parsed['AssertBinaryPatchProvenance']
        tail = tail[tail.index('    $parentMap=ReadEntryRecordMap'):]
        check(sha(tail.encode()) == record['wholeParentEntryMapTailSha256'], 'whole parent and candidate entry verification preserved')

parsed = functions(main, '# MAIN_ENTRY')
check("UNSIGNED_APK_SHA256=$fixed.oldUnsignedSha256" in parsed['Get-Jh232ReviewBoundary'], 'old stopped report binds old unsigned identity')
check('$ExpectedUnsignedSha' not in parsed['Get-Jh232ReviewBoundary'], 'candidate cannot substitute for stopped JH232')
check("$fixed.oldUnsignedSha256 -cne $ParentUnsignedSha" in parsed['Read-Jh233HistoryBinding'], 'history parent identity cannot drift')
check("$fixed.oldStageDirectory -cne 'J232'" in parsed['Read-Jh233HistoryBinding'], 'old J232 directory remains fixed')
check("$stageBase=Join-Path $parent 'J233'" in boot, 'candidate staging is separately J233')
check('$stageHome=Split-Path -Parent $DeliveryRoot' not in main, 'old history must not resolve under new J233 stage')
check(main.count("$action=ExecNative $tools.Adb @('-s',$serial,'install','-r',$apk)") == 1, 'one install dispatch site')
sequence = ["AssertCrashGate 'BEFORE_SIGN'", "AssertCrashGate 'BEFORE_DIALOG'", 'Request-Jh232Consent $serial $parentSha', "AssertCrashGate 'BEFORE_INSTALL'", 'CreateInstallJournal $serial $parentSha', "$action=ExecNative $tools.Adb @('-s',$serial,'install','-r',$apk)"]
positions = [parsed['Invoke-Jh232Update'].index(token) for token in sequence]
check(positions == sorted(positions), 'history / current consent / durable intent / install order')

allowed_delivery = {'실행.cmd', '사용안내.txt', 'README_FIRST.md', 'POWER_SHELL_ERROR_CHECKLIST.txt', 'BINARY_PATCH_PROVENANCE_FORMAT.md', 'DELIVERY_PINS.json', 'internal/BOOTSTRAP.ps1', 'internal/JH233-UPDATE.ps1'}
check({p.relative_to(KIT).as_posix() for p in KIT.rglob('*') if p.is_file()} == allowed_delivery, 'public generic delivery file boundary')
for path in ROOT.rglob('*'):
    if not path.is_file():
        continue
    check(path.suffix.lower() not in {'.apk', '.dex', '.jks', '.keystore'}, 'no binary/key in public review')
    value = path.read_bytes()
    check(not re.search(rb'(?<![a-z0-9])[a-f0-9]{32}(?![a-z0-9])', value), 'no literal personal run ID in public source: ' + path.name)
    if path.suffix == '.ps1':
        check(value.startswith(b'\xef\xbb\xbf'), 'PowerShell UTF-8 BOM: ' + path.name)
        check(b'\n' not in value.replace(b'\r\n', b''), 'PowerShell CRLF: ' + path.name)
    if path.suffix == '.cmd':
        check(value.isascii(), 'CMD ASCII source')
        check(b'\n' not in value.replace(b'\r\n', b''), 'CMD CRLF')

print('JH233_SOURCE_GUARDS: PASS; FIX2 preserved functions=' + str(count) + '; no PowerShell execution claimed')
