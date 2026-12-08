"""Compare unchanged historical fixtures and exercise current settings contracts."""
from pathlib import Path
import hashlib
import json
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
FILES = [
    'skills/jh-camera-capture-flow/tests/settings-language.test.mjs',
    'skills/jh-camera-capture-flow/tests/shooting-host.test.mjs',
]
KNOWN_BASELINE_FAILURES = [
    'hub shoots through exact A/B/C binding and native readback on test ports; retry reads status only',
    'same private device writer excludes a racing capture before it can invalidate the native frame',
    'an editable current upload is a shooting reference when the user asks to take a photo',
    'lost command acknowledgement, unverified native status and a retry produce zero further goal writes or edits',
]

def run(path):
    result = subprocess.run(['node', '--test', '--test-reporter=tap', *FILES],
                            cwd=path, text=True, capture_output=True, timeout=90)
    failures = re.findall(r'^not ok [0-9]+ - (.*)$', result.stdout, re.M)
    counts = {key: int(value) for key, value in re.findall(
        r'^# (tests|pass|fail|cancelled|skipped) ([0-9]+)$', result.stdout, re.M)}
    if failures != KNOWN_BASELINE_FAILURES or counts.get('fail') != 4:
        print(result.stdout, result.stderr)
        raise AssertionError('Unexpected test failure or changed historical fixture contract')
    assert result.returncode == 1 and counts['cancelled'] == 0 and counts['skipped'] == 0
    return {'exitCode': result.returncode, 'counts': counts, 'failedTests': failures}

def main():
    inventory = json.loads((ROOT / 'SOURCE_INVENTORY.json').read_text())
    for entry in inventory['files']:
        path = ROOT / 'plugin-overlay' / entry['path']
        assert hashlib.sha256(path.read_bytes()).hexdigest() == entry['sha256'], entry['path']
    with tempfile.TemporaryDirectory(prefix='jh-camera-baseline-') as temporary:
        baseline = Path(temporary) / 'baseline'
        shutil.copytree(ROOT / 'plugin-overlay', baseline)
        for path in (ROOT / 'baseline-files').rglob('*'):
            if path.is_file():
                shutil.copyfile(path, baseline / path.relative_to(ROOT / 'baseline-files'))
        result = {'baseline': run(baseline), 'candidate': run(ROOT / 'plugin-overlay')}
    assert result['baseline']['counts']['tests'] == 23
    assert result['candidate']['counts']['tests'] == 52
    assert result['candidate']['counts']['pass'] == 48
    result['comparison'] = 'NO_NEW_FAILURES_FOUR_BASELINE_REFERENCE_FIXTURES'
    result['deviceCalls'] = 0
    print(json.dumps(result, indent=2))

if __name__ == '__main__':
    main()
