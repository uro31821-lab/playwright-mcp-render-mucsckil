/** Actual generated owner runtime, isolated HTTP and synthetic OAuth only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {tmpdir} from 'node:os';

const OWNER_ROOT = path.resolve(import.meta.dirname, '..');
const HOST_ROOT = path.dirname(OWNER_ROOT);
const LABEL = 'JH_A2UI_GENERATED_HTTP ';
const ENVIRONMENT = {
  CI: 'true', NODE_ENV: 'test', JH_OWNER_DEFER_LISTEN: '1',
  JH_A2UI_PRESENTATION: 'widget', // Existing UI-specific regression cases use explicit opt-in.
  LIFE_HUB_TOKEN: 'A2UI_SYNTHETIC_LOOPBACK_TOKEN_ONLY',
  JH_GEMINI_ANALYSIS_ENABLED: '1', JH_GEMINI_GENERATION_ENABLED: '1',
  JH_GEMINI_OPERATOR_ENABLE: 'EXPLICIT_GEMINI_MEDIA_OWNER_V1',
  JH_GEMINI_MEDIA_PROVISION: 'INITIALIZE_EXISTING_LIFE_DB_V1',
  JH_EVIDENCE_SEARCH_ENABLED: '1', PERPLEXITY_API_KEY: 'SYNTHETIC_CATALOG_ONLY_NO_PROVIDER_KEY',
  JH_NEWS_FULLTEXT_REVIEW_ENABLED: '1', JH_NEWS_FULLTEXT_CATALOG_SCOPE: 'CI_SYNTHETIC_LOCAL_ONLY',
  JH_EBISEO_AUDIO_ENABLE: 'EXPLICIT_EBISEO_AUDIO_V05',
  JH_MOBILE_WEB_13_MODE: 'EXPLICIT_SIGNED_ANDROID_RIGHT_13_V1',
  JH_STAGE26_SIGNED_COMPLETION_ACK: 'EXPLICIT_IDENTICAL_SIGNED_RESULT_V1',
  JH_STAGE40_OWNER_ADMISSION_DIAGNOSTICS: 'EXPLICIT_ORIGINAL_OWNER_REASON_V1',
  JH_STAGE41_COMMAND_LIFECYCLE_DIAGNOSTICS: 'EXPLICIT_SIGNED_COMMAND_CAUSE_V1',
  JH_STAGE44_DEVICE_FOCUS: 'EXPLICIT_SIGNED_WORKFLOW_FOCUS_V1',
  JH_MOBILE13_COMMAND_DIAGNOSTICS: 'EXPLICIT_OWNER_DEVICE_READ_ONLY_V1',
  JH_KABISEO_CAMERA_ENABLE: 'EXPLICIT_KABISEO_CAMERA_V0256',
  JH_PEER_PREPARATION_NOTICE_JSON: '{"event":"Synthetic A2UI event","pickup":"Synthetic A2UI counter"}'
};

// Retain all ten prior combinations; add handoff alone and all six pilots.
for (const [enabled, tropicalEnabled, opsEnabled, choicesEnabled, deviceEnabled = false, handoffEnabled = false, presentation = 'widget'] of [
  [false, false, false, false], [true, false, false, false], [false, true, false, false],
  [true, true, false, false], [false, false, true, false], [true, true, true, false],
  [false, false, false, true], [true, true, true, true],
  [false, false, false, false, true], [true, true, true, true, true],
  [false, false, false, false, false, true], [true, true, true, true, true, true],
  [true, true, true, true, true, true, 'chat'],
  [true, true, true, true, true, true, 'text'] // 문자 기본 전송과 기존 화면 모드를 각각 검증.
]) {
  test('A2UI actual generated owner HTTP: revenue ' + (enabled ? 'ON' : 'OFF') +
    ', tropical ' + (tropicalEnabled ? 'ON' : 'OFF') + ', board ' + (opsEnabled ? 'ON' : 'OFF') +
    ', choices ' + (choicesEnabled ? 'ON' : 'OFF') + ', device ' + (deviceEnabled ? 'ON' : 'OFF') + ', handoff ' + (handoffEnabled ? 'ON' : 'OFF') + ', view ' + presentation, {timeout: 90000}, () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'jh-a2ui-runtime-'));
    try {
      const host = path.join(directory, 'jh-server');
      // Generated files and temporary databases can only be written to this copy.
      cpSync(HOST_ROOT, host, {recursive: true, filter: source =>
        !path.relative(HOST_ROOT, source).split(path.sep).includes('node_modules')});
      // The existing peer calculator has one repository-level pure policy import.
      cpSync(path.join(path.dirname(HOST_ROOT), 'host-cheongbiseo-cleanup'),
        path.join(directory, 'host-cheongbiseo-cleanup'), {recursive: true});
      const root = path.join(host, 'owner-setup');
      for (const relative of ['owner-setup/node_modules', 'owner-setup/owner-enrollment/node_modules']) {
        const source = path.join(HOST_ROOT, relative);
        assert(existsSync(source), 'Existing local dependency directory is required: ' + relative);
        symlinkSync(source, path.join(host, relative), 'dir');
      }
      // Original root-level source imports share the already-installed pinned SDK.
      symlinkSync(path.join(OWNER_ROOT, 'node_modules'), path.join(host, 'node_modules'), 'dir');
      const mount = path.join(directory, 'mount');
      mkdirSync(path.join(mount, 'jh-pc-bootstrap'), {recursive: true, mode: 0o700});
      const input = {version: 1, serverOrigin: 'https://jh-secure-bridge-fix4.onrender.com',
        catalogDigest: 'a777e1a88a0b7633ba983ca3054d2eb28f3b9c41596e0a46b93597d478a42ca1',
        googleWebClientId: 'jh-a2ui-synthetic.apps.googleusercontent.com',
        allowedPresenterClientIds: ['jh-a2ui-synthetic.apps.googleusercontent.com'],
        ownerSubject: 'jh-a2ui-synthetic-owner', ownerLabel: 'Synthetic A2UI Owner',
        storageMount: mount, storageEpoch: 'a2ui_synthetic_20261209'};
      const observations = {mountInfo: '1 0 8:1 / ' + mount + ' rw - ext4 /dev/synthetic rw', filesystemType: 0xef53};
      const fixture = path.join(directory, 'fixture.json');
      writeFileSync(fixture, JSON.stringify({input, observations, keys: path.join(directory, 'keys')}), {mode: 0o600});
      const run = spawnSync(process.execPath, [path.join(root, 'a2ui/runtime-fixtures/owner-http-probe.mjs'), root, fixture], {
        cwd: host, encoding: 'utf8', timeout: 65000, maxBuffer: 4 * 1024 * 1024,
        env: {PATH: process.env.PATH, ...ENVIRONMENT, ...(enabled ? {JH_A2UI_REVENUE_PILOT: '1'} : {}),
          ...(tropicalEnabled ? {JH_A2UI_TROPICAL_PILOT: '1'} : {}),
          ...(opsEnabled ? {JH_A2UI_OPS_PILOT: '1'} : {}),
          ...(choicesEnabled ? {JH_A2UI_CHOICES_PILOT: '1'} : {}),
          ...(deviceEnabled ? {JH_A2UI_DEVICE_PILOT: '1'} : {}),
          ...(handoffEnabled ? {JH_A2UI_HANDOFF_PILOT: '1'} : {}),
          JH_A2UI_PRESENTATION: presentation}
      });
      assert.equal(run.status, 0, String(run.error || '') + '\n' + run.stderr + '\n' + run.stdout);
      const line = run.stdout.split('\n').find(value => value.startsWith(LABEL));
      assert(line, 'Generated runtime probe did not produce a receipt');
      const receipt = JSON.parse(line.slice(LABEL.length));
      assert.equal(receipt.pilotEnabled, enabled);
      assert.equal(receipt.tropicalEnabled, tropicalEnabled);
      assert.equal(receipt.opsEnabled, opsEnabled);
      assert.equal(receipt.choicesEnabled, choicesEnabled);
      assert.equal(receipt.deviceEnabled, deviceEnabled);
      assert.equal(receipt.handoffEnabled, handoffEnabled);
      assert.equal(receipt.generatedRuntime, true);
      assert.equal(receipt.noAuth, 401);
      assert.equal(receipt.wrongBearer, 401);
      assert.equal(receipt.cataloguesChecked, 2);
      assert.equal(receipt.a2uiTools, enabled ? 1 : 0);
      assert.equal(receipt.resourceRead, enabled);
      assert.equal(receipt.ownerAuthorizationChecked, enabled);
      assert.equal(receipt.chatMetadataChecked, enabled);
      assert.equal(receipt.structuredResult, enabled);
      assert.equal(receipt.calendarSourceResult, enabled);
      assert.equal(receipt.outputSchemaCatalogues, enabled ? 2 : 0);
      assert.equal(receipt.ownerOutputValidation, enabled);
      assert.equal(receipt.structuredErrorResult, enabled);
      assert.equal(receipt.tropicalCatalogues, tropicalEnabled ? 2 : 0);
      assert.equal(receipt.tropicalOwnerResult, tropicalEnabled);
      assert.equal(receipt.opsCatalogues, opsEnabled ? 2 : 0);
      assert.equal(receipt.opsOwnerResult, opsEnabled);
      assert.equal(receipt.choicesCatalogues, choicesEnabled ? 2 : 0);
      assert.equal(receipt.choicesOwnerResult, choicesEnabled);
      assert.equal(receipt.deviceCatalogues, deviceEnabled ? 2 : 0);
      assert.equal(receipt.deviceOwnerResult, deviceEnabled);
      assert.equal(receipt.handoffCatalogues, handoffEnabled ? 2 : 0);
      assert.equal(receipt.handoffOwnerResult, handoffEnabled);
      assert.equal(receipt.externalFetchAttempts, 0);
      assert.equal(receipt.phoneJobs, 0);
      assert.equal(receipt.production, false);
      assert.match(receipt.runtimeSha256, /^[a-f0-9]{64}$/);
      assert.equal(receipt.originalCatalogPreserved, true);
    } finally {
      rmSync(directory, {recursive: true, force: true});
    }
  });
}
