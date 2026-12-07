import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {appendFileSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, unlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {runInstaller, runNative, taskXml, assertTaskMatches, readWindowsIdentity, readTaskXml, REQUIRED_PAYLOAD} from './install.mjs';

const base = fileURLToPath(new URL('.', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const sid = 'S-1-5-21-123456789-234567890-345678901-1001';
const taskName = 'JHStation-PublicWeb';
const required = REQUIRED_PAYLOAD;
const syntheticWorker = `
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const command = process.argv[2];
const worker={workerId:'8152bf42-a4cc-4a99-afc7-7ec268a7b3ea',hostname:'SYNTHETIC-CI-PC',adapter:'playwright-public-web-v1'};
if(command === '--check') console.log(JSON.stringify({status:'local_configuration_verified',playwrightReady:true,browserBinaryPresent:true,worker}));
else if(command === '--setup') {
  const settings=JSON.parse(readFileSync(process.argv[3],'utf8'));
  writeFileSync(join(settings.stateDirectory,'synthetic-setup-invoked.local'),'SYNTHETIC_NATIVE_SETUP_BOUNDARY');
  console.log(JSON.stringify({type:'progress',code:'verification_start',message:'Synthetic setup fixture'}));
  console.error(JSON.stringify({status:'worker_unavailable',reason:'setup_verification_failed'}));
  process.exitCode = 23;
} else { console.error('SYNTHETIC_UNEXPECTED_COMMAND');process.exitCode = 24; }
`;
const textFile = file => {
  const data = readFileSync(file);
  return data[0] === 0xff && data[1] === 0xfe ? data.subarray(2).toString('utf16le') : data.toString('utf8').replace(/^\ufeff/u, '');
};
function filesUnder(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, {withFileTypes: true}).flatMap(entry => entry.isDirectory() ? filesUnder(join(directory, entry.name)) : [join(directory, entry.name)]);
}
function cmdDiagnostic(result) {
  // Only synthetic test workers and isolated fixture paths run through these
  // commands. Never use this diagnostic helper for a live installer session.
  return JSON.stringify({status: result.status, signal: result.signal, error: result.error?.message,
    stdout: String(result.stdout ?? '').slice(0,16384), stderr: String(result.stderr ?? '').slice(0,16384)});
}
function checkedNativeTask(t, xml, expected) {
  try { return assertTaskMatches(xml, expected); }
  catch (error) {
    // This XML belongs to our unique synthetic JHStation-CI task, never the
    // hospital receiver or another existing Windows task.
    t.diagnostic('SYNTHETIC_CI_EXPORTED_TASK_XML\n' + String(xml).slice(0,128*1024));
    throw error;
  }
}

function fixture(t, {payload = true} = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'JH 한글 native installer ')));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const bundleRoot = join(dir, '완성 설치 bundle'), localAppData = join(dir, 'isolated local appdata');
  const environment = {...process.env, LOCALAPPDATA: localAppData, USERPROFILE: join(dir, 'user profile'),
    SystemRoot: join(dir, 'Windows'), ProgramFiles: join(dir, 'Program Files'), 'ProgramFiles(x86)': join(dir, 'Program Files (x86)')};
  for (const path of [bundleRoot, localAppData, environment.USERPROFILE, environment.SystemRoot, environment.ProgramFiles, environment['ProgramFiles(x86)']])
    mkdirSync(path, {recursive: true});
  const browser = join(environment.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe');
  mkdirSync(dirname(browser), {recursive: true}); writeFileSync(browser, 'synthetic binary placeholder');
  const stationState = join(localAppData, 'JHStation'), playwrightRoot = join(dir, 'existing playwright');
  mkdirSync(stationState, {recursive: true}); mkdirSync(playwrightRoot);
  const configPath = join(stationState, 'station-web-config.json');
  writeFileSync(configPath, JSON.stringify({stationOrigin: 'https://jh-secure-bridge-fix4.onrender.com',
    stateDirectory: stationState, playwrightRoot, browserChannel: 'chrome', headless: true}));
  const manifest = {version: 1, files: []};
  if (payload) {
    for (const relative of required) {
      const file = join(bundleRoot, 'data', relative);
      mkdirSync(dirname(file), {recursive: true});
      const bytes = ['/install.mjs', '/managed-runtime.mjs'].some(suffix => relative.endsWith(suffix)) ? readFileSync(join(base, basename(relative))) :
        Buffer.from(relative.endsWith('/worker.mjs') ? syntheticWorker : '// Synthetic installer test payload only.\n');
      writeFileSync(file, bytes); manifest.files.push({path: relative, sha256: sha(bytes)});
    }
    writeFileSync(join(bundleRoot, 'data', 'payload-manifest.json'), JSON.stringify(manifest));
  }
  const calls = [], reports = [], info = {workerId: '8152bf42-a4cc-4a99-afc7-7ec268a7b3ea', hostname: 'SYNTHETIC-CI-PC', adapter: 'playwright-public-web-v1'};
  const verification = {status: 'verified', jobId: 'cc804ea9-c92b-4d05-841d-34d47871a360', taskDigest: 'a'.repeat(64), worker: info,
    verifiedAt: Date.now(), source: 'synthetic_installer_fixture', chatgptConversationVerified: false};
  let task = null, running = false;
  const native = async (exe, args, options = {}) => {
    calls.push({kind: 'native', exe, args: [...args]});
    const name = basename(exe).toLowerCase(), command = args[0]?.toLowerCase();
    if (name === 'whoami.exe') return {status: 0, stdout: '"synthetic\\user","' + sid + '"\r\n', stderr: ''};
    if (name === 'powershell.exe') {
      assert(!args.includes('-File') && !args.join(' ').includes('ExecutionPolicy'));
      if (args.join(' ').includes('WindowsIdentity'))
        return {status: 0, stdout: JSON.stringify({sid, accountName: 'synthetic\\user'}), stderr: ''};
      assert(args.join(' ').includes('Schedule.Service'));
      assert.equal(options.input, taskName);
      assert(task, 'only an existing exact task may be queried through COM');
      return {status: 0, stdout: task, stderr: ''};
    }
    assert.equal(name, 'schtasks.exe', 'functional tests must not run another native command');
    if (command === '/query') {
      if (args.some(arg => arg.toLowerCase() === '/xml')) return task ? {status: 0, stdout: task, stderr: ''} :
        {status: 1, stdout: '', stderr: 'ERROR: The system cannot find the file specified.'};
      return {status: 0, stdout: task ? '"\\' + taskName + '","N/A","Ready"\r\n' : '', stderr: ''};
    }
    if (command === '/create') {
      assert(!args.includes('/F'), 'create must not overwrite an existing task');
      const index = args.findIndex(arg => arg.toLowerCase() === '/xml');
      assert(index >= 0); task = textFile(args[index + 1]);
      return {status: 0, stdout: 'SUCCESS', stderr: ''};
    }
    if (command === '/run') { running = true; return {status: 0, stdout: 'SUCCESS', stderr: ''}; }
    if (command === '/delete') { task = null; running = false; return {status: 0, stdout: 'SUCCESS', stderr: ''}; }
    if (command === '/end') { running = false; return {status: 0, stdout: 'SUCCESS', stderr: ''}; }
    assert.fail('unhandled synthetic task command');
  };
  const deps = {platform: 'win32', environment, nodePath: process.execPath, native, log: message => reports.push(String(message)),
    provisionRuntime: async () => ({nodePath: process.execPath, playwrightRoot, runtimeDigest: 'b'.repeat(64)}),
    delay: async () => {}, receiverAlive: () => running,
    existingEvidence: () => ({worker: info, verification}),
    worker: async request => {
      calls.push({kind: 'worker', command: request.command});
      assert.equal(request.nodePath, process.execPath);
      assert(existsSync(request.workerPath)); assert(existsSync(request.configPath));
      if (request.command === '--check') return {status: 'local_configuration_verified', playwrightReady: true, browserBinaryPresent: true, worker: info};
      if (request.command === '--setup') return {status: 'setup_complete', worker: info, verification};
      if (request.command === '--probe') return {status: 'server_authenticated', worker: info};
      assert.fail('unexpected worker command');
    }};
  return {dir, bundleRoot, environment, stationState, configPath, manifest, deps, calls, reports, info,
    get task() { return task; }, set task(value) { task = value; }, get running() { return running; }, set running(value) { running = value; },
    run: (overrides = {}, options = {}) => runInstaller({bundleRoot, launchId: 'synthetic_native_launch_0001', ...options}, {...deps, ...overrides})};
}

test('native installer validates and copies a full payload before owner setup and exact same-user autostart', async t => {
  const f = fixture(t), result = await f.run();
  assert.equal(result.exitCode, 0, JSON.stringify(result));
  assert(existsSync(result.resultPath));
  const setup = f.calls.findIndex(call => call.kind === 'worker' && call.command === '--setup');
  const create = f.calls.findIndex(call => call.kind === 'native' && call.args[0].toLowerCase() === '/create');
  const run = f.calls.findIndex(call => call.kind === 'native' && call.args[0].toLowerCase() === '/run');
  assert(setup >= 0 && create > setup && run > create);
  assert.equal(f.running, true);
  assert.match(f.task, /<LogonType>InteractiveToken<\/LogonType>/);
  assert.match(f.task, /<RunLevel>LeastPrivilege<\/RunLevel>/);
  assert(f.task.includes(sid));
  assert.equal(f.calls.filter(call => call.kind === 'native' && call.args[0].toLowerCase() === '/create').length, 1);
  assert.equal(f.calls.some(call => call.kind === 'native' &&
    (call.args.includes('-File') || call.args.join(' ').includes('ExecutionPolicy'))), false);
  const installed = filesUnder(join(f.stationState, 'public-web-runtime'));
  for (const item of f.manifest.files) {
    const suffix = item.path.split('/').join(process.platform === 'win32' ? '\\' : '/');
    const matches = installed.filter(file => file.endsWith(suffix));
    assert.equal(matches.length, 1, item.path);
    assert.equal(sha(readFileSync(matches[0])), item.sha256);
  }
});

test('native installer rejects a changed payload before worker setup or task writes', async t => {
  const f = fixture(t);
  writeFileSync(join(f.bundleRoot, 'data', 'station-web-worker', 'worker.mjs'), '// changed after manifest');
  const result = await f.run();
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.reason, 'PACKAGE_HASH_MISMATCH');
  assert.equal(f.calls.some(call => call.kind === 'worker'), false);
  assert.equal(f.calls.some(call => call.kind === 'native' && ['/create', '/run', '/delete', '/end'].includes(call.args[0].toLowerCase())), false);
  assert(existsSync(result.resultPath));
});

test('a failed owner or browser verification cannot install or start the receiver task', async t => {
  const f = fixture(t);
  const result = await f.run({worker: async request => {
    f.calls.push({kind: 'worker', command: request.command});
    if (request.command === '--check') return {status: 'local_configuration_verified', playwrightReady: true, browserBinaryPresent: true, worker: f.info};
    throw Error('setup_verification_failed');
  }});
  assert.notEqual(result.exitCode, 0);
  assert(f.calls.some(call => call.kind === 'worker' && call.command === '--setup'));
  assert.equal(f.calls.some(call => call.kind === 'native' && ['/create', '/run', '/delete', '/end'].includes(call.args[0].toLowerCase())), false);
  assert.equal(f.task, null);
});

test('native installer does not overwrite an existing task with a different principal', async t => {
  const f = fixture(t);
  assert.equal((await f.run()).exitCode, 0);
  f.task = f.task.replaceAll(sid, 'S-1-5-21-123456789-234567890-345678901-9999');
  const previous = f.task;
  f.calls.length = 0;
  const result = await f.run({}, {launchId: 'synthetic_native_launch_0002'});
  assert.notEqual(result.exitCode, 0);
  assert.equal(f.task, previous);
  assert.equal(f.calls.some(call => call.kind === 'native' && ['/create', '/run', '/delete', '/end'].includes(call.args[0].toLowerCase())), false);
});

test('a matching live receiver is reused without reacquiring its setup lock or replacing its task', async t => {
  const f = fixture(t);
  assert.equal((await f.run()).exitCode, 0);
  const previous = f.task;
  f.calls.length = 0;
  const result = await f.run({}, {launchId: 'synthetic_native_launch_0003'});
  assert.equal(result.exitCode, 0, JSON.stringify(result));
  assert.equal(f.task, previous);
  assert.equal(f.calls.some(call => call.kind === 'worker' && call.command === '--setup'), false);
  assert.equal(f.calls.some(call => call.kind === 'native' && ['/create', '/delete', '/end'].includes(call.args[0].toLowerCase())), false);
});

test('Windows task defaults may be omitted but explicit privilege or scheduling changes still fail', () => {
  const expected = {sid, nodePath: process.execPath, runtimeDirectory: dirname(process.execPath),
    arguments: '"synthetic worker.mjs" --watch "synthetic config.json"'};
  const original = taskXml(expected);
  const omittedDefaults = original.replace('<RunLevel>LeastPrivilege</RunLevel>', '')
    .replaceAll('<Enabled>true</Enabled>', '')
    .replace('<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>', '');
  assert.equal(assertTaskMatches(omittedDefaults, expected), true);
  for (const invalid of [
    original.replace('LeastPrivilege', 'HighestAvailable'),
    original.replace('InteractiveToken', 'Password'),
    original.replaceAll('<Enabled>true</Enabled>', '<Enabled>false</Enabled>'),
    original.replace('IgnoreNew', 'Parallel'),
    original.replace('<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>', ''),
    original.replace('<RunLevel>LeastPrivilege</RunLevel>', '<RunLevel></RunLevel>'),
    original.replace('<RunLevel>LeastPrivilege</RunLevel>', '<RunLevel>LeastPrivilege</RunLevel><RunLevel>LeastPrivilege</RunLevel>'),
  ]) assert.throws(() => assertTaskMatches(invalid, expected));
});

test('task readback preserves Unicode and accepts only the exact current OS account alias', async () => {
  const expected = {sid, accountName: 'HOSPITAL\\의사', nodePath: 'C:\\Program Files\\nodejs\\node.exe',
    runtimeDirectory: 'C:\\JH 한글 & 공백\\runtime', arguments: '"C:\\JH 한글 & 공백\\worker.mjs" --watch "C:\\설정 파일.json"'};
  const name = 'JHStation-CI-' + randomUUID();
  const original = taskXml(expected, name);
  const exported = original.replace('<UserId>' + sid + '</UserId>', '<UserId>hospital\\의사</UserId>');
  const observed = [];
  const native = async (exe, args, options = {}) => {
    observed.push({exe, args, options});
    assert(!args.includes('-File') && !args.join(' ').includes('ExecutionPolicy'));
    if (args.join(' ').includes('WindowsIdentity'))
      return {status: 0, stdout: JSON.stringify({sid, accountName: expected.accountName}), stderr: ''};
    assert(args.join(' ').includes('Schedule.Service'));
    assert.equal(options.input, name);
    assert.equal(args.join(' ').includes(name), false, 'task name is stdin data, not command text');
    return {status: 0, stdout: exported, stderr: ''};
  };
  const environment = {SystemRoot: 'C:\\Windows'};
  assert.deepEqual(await readWindowsIdentity({environment, native}), {sid, accountName: expected.accountName});
  const readback = await readTaskXml(name, {environment, native});
  assert.equal(readback, exported);
  assert(readback.includes('한글') && readback.includes('의사'));
  assert.equal(assertTaskMatches(readback, expected), true);
  assert.equal(observed.length, 2);
  for (const foreign of ['different\\의사', 'HOSPITAL\\다른사람', 'hospital\\의사-extra'])
    assert.throws(() => assertTaskMatches(exported.replace('hospital\\의사', foreign), expected));
  assert.throws(() => assertTaskMatches(exported.replaceAll('한글', '??'), expected));
  assert.throws(() => assertTaskMatches(exported.replace('<UserId>' + sid + '</UserId>', '<UserId>HOSPITAL\\의사</UserId>'), expected));
});

function isolatedPathEnvironment(overrides = {}) {
  const environment = {...process.env, ...overrides};
  for (const key of Object.keys(environment)) {
    if (['path', 'node_path', 'node_options', 'jh_station_node_exe'].includes(key.toLowerCase())) delete environment[key];
  }
  environment.PATH = join(process.env.SystemRoot, 'System32');
  return environment;
}
// Copy actual release bytes across the CI runner's D: build/C: temp volumes.
// Every directory and file is explicit, and no existing destination is reused.
function copyDeliveryTree(source, destination) {
  assert(lstatSync(source).isDirectory(), 'built release root must be a directory');
  mkdirSync(destination);
  for (const entry of readdirSync(source, {withFileTypes: true})) {
    const from = join(source, entry.name), to = join(destination, entry.name);
    assert(!entry.isSymbolicLink(), 'release fixture must not contain links: ' + from);
    if (entry.isDirectory()) copyDeliveryTree(from, to);
    else {
      assert(entry.isFile(), 'release fixture must contain only regular files: ' + from);
      copyFileSync(from, to, constants.COPYFILE_EXCL);
      assert.equal(sha(readFileSync(to)), sha(readFileSync(from)), 'release fixture copy must preserve exact bytes: ' + from);
    }
  }
}
function nativeBundle(f, {missingManifest = false, setupFailure = false} = {}) {
  const source = process.env.JH_STATION_BUNDLED_TEST_ROOT;
  assert(source && existsSync(join(source, 'runtime', 'node.exe')), 'Windows CI must build the actual self-contained delivery before testing');
  for (const relative of ['runtime/runtime-manifest.json', 'data/payload-manifest.json', 'data/station-web-worker/worker.mjs', '실행.cmd'])
    assert(existsSync(join(source, relative)), 'built release is missing ' + relative);
  rmSync(f.bundleRoot, {recursive: true, force: true});
  copyDeliveryTree(source, f.bundleRoot);
  rmSync(f.configPath, {force: true});
  const manifestPath = join(f.bundleRoot, 'data', 'payload-manifest.json');
  if (missingManifest) unlinkSync(manifestPath);
  if (setupFailure) {
    const path = join(f.bundleRoot, 'data', 'station-web-worker', 'worker.mjs');
    writeFileSync(path, syntheticWorker);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const item = manifest.files.find(item => item.path === 'station-web-worker/worker.mjs');
    assert(item); item.sha256 = sha(Buffer.from(syntheticWorker));
    writeFileSync(manifestPath, JSON.stringify(manifest));
  }
  return join(f.bundleRoot, '실행.cmd');
}
function runBundleEntry(f, entry) {
  const environment = isolatedPathEnvironment({LOCALAPPDATA: f.environment.LOCALAPPDATA, USERPROFILE: f.environment.USERPROFILE});
  const lookup = spawnSync(join(process.env.SystemRoot, 'System32', 'where.exe'), ['node.exe'], {env: environment, encoding: 'utf8'});
  assert.notEqual(lookup.status, 0, 'the Windows entry probe must not resolve an installed Node through PATH');
  return spawnSync(join(process.env.SystemRoot, 'System32', 'cmd.exe'),
    ['/d', '/s', '/c', '""' + entry + '" < NUL"'], {
      env: environment, encoding: 'utf8', timeout: 90000, windowsHide: true,
      windowsVerbatimArguments: true, maxBuffer: 65536,
    });
}

test('Windows CMD uses its bundled Node with empty Node PATH in a Korean/space directory and records missing payload',
  {skip: process.platform !== 'win32', timeout: 120000}, t => {
    const f = fixture(t, {payload: false});
    const entry = nativeBundle(f, {missingManifest: true});
    const command = runBundleEntry(f, entry), diagnostic = cmdDiagnostic(command);
    assert.equal(command.error, undefined, diagnostic);
    assert.notEqual(command.status, 0, diagnostic);
    const results = filesUnder(f.dir).filter(path => basename(path) === 'RESULT.txt');
    assert(results.length >= 1, diagnostic);
    assert(results.some(path => textFile(path).includes('PACKAGE_MANIFEST_MISSING')),
      'the actual bundled Node installer must run; a bootstrap-only failure is insufficient. ' + diagnostic);
  });

test('Windows CMD with no installed runtime uses bundled modules through real native/config stages and stops at synthetic setup failure',
  {skip: process.platform !== 'win32' || process.env.CI !== 'true', timeout: 120000}, t => {
    const f = fixture(t), entry = nativeBundle(f, {setupFailure: true});
    const command = runBundleEntry(f, entry), diagnostic = cmdDiagnostic(command);
    assert.equal(command.error, undefined, diagnostic);
    assert.notEqual(command.status, 0, diagnostic);
    const results = filesUnder(f.dir).filter(path => basename(path) === 'RESULT.txt').map(textFile).join('\n');
    const marker = join(f.stationState, 'synthetic-setup-invoked.local');
    assert(existsSync(marker), diagnostic + '\nSynthetic fixture results:\n' + results);
    assert.equal(readFileSync(marker, 'utf8'), 'SYNTHETIC_NATIVE_SETUP_BOUNDARY');
    assert(results.includes('BLOCKED at owner_registration_and_verification: SETUP_OR_VERIFICATION_BLOCKED'),
      'real bundled Node installer must reach worker --setup after copying a private runtime and configuring it. ' + diagnostic);
    assert(!results.includes('확인 완료: 현재 사용자 로그인 시 실행되는 자동 시작 등록'));
    const config = JSON.parse(readFileSync(f.configPath, 'utf8'));
    assert(config.playwrightRoot.startsWith(join(f.stationState, 'managed-runtime')));
    assert(!config.playwrightRoot.startsWith(f.bundleRoot));
    assert(existsSync(join(config.playwrightRoot, 'node_modules', 'playwright', 'package.json')));
    t.diagnostic('Actual shipped CMD, private Node/Playwright copy, OS identity and installer/config; only worker enrollment is synthetic and fails before autostart. No production registration was attempted.');
  });

test('Windows entry records missing or tampered private Node and never reaches owner setup',
  {skip: process.platform !== 'win32', timeout: 180000}, t => {
    for (const change of ['missing', 'tampered']) {
      const f = fixture(t), entry = nativeBundle(f, {setupFailure: true});
      const nodePath = join(f.bundleRoot, 'runtime', 'node.exe');
      if (change === 'missing') unlinkSync(nodePath);
      else appendFileSync(nodePath, 'SYNTHETIC_TAMPERED_NODE_MUST_NOT_EXECUTE');
      const command = runBundleEntry(f, entry), diagnostic = cmdDiagnostic(command);
      assert.equal(command.error, undefined, diagnostic);
      assert.notEqual(command.status, 0, diagnostic);
      if (change === 'tampered') {
        assert.equal(command.status, 12, diagnostic);
        assert(String(command.stdout).includes('BUNDLED_NODE_VERIFICATION_FAILED'), diagnostic);
      }
      const results = filesUnder(f.dir).filter(path => basename(path) === 'RESULT.txt');
      assert(results.length >= 1, 'bootstrap failures must persist a current result. ' + diagnostic);
      assert(results.some(path => textFile(path).includes('BOOTSTRAP_NOT_CONFIRMED')));
      assert(!existsSync(join(f.stationState, 'synthetic-setup-invoked.local')));
      assert(!existsSync(join(f.stationState, 'managed-runtime')));
    }
  });

test('Windows scheduler accepts and runs the native same-user XML under a unique disposable CI task name',
  {skip: process.platform !== 'win32' || process.env.CI !== 'true', timeout: 90000}, async t => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'JH 한글 task CI ')));
    const name = 'JHStation-CI-' + randomUUID();
    assert.notEqual(name, taskName);
    const scheduler = join(process.env.SystemRoot, 'System32', 'schtasks.exe');
    let createAttempted = false, expected;
    try {
      const identity = await readWindowsIdentity();
      assert.match(identity.sid, /^S-1-[0-9-]+$/u);
      assert(identity.accountName, 'the fixed OS identity query must return its exact account alias');
      const markerPath = join(dir, 'synthetic task completion.txt'), configPath = join(dir, 'synthetic config.json');
      const workerPath = join(dir, 'synthetic worker.mjs');
      writeFileSync(configPath, JSON.stringify({markerPath}), 'utf8');
      writeFileSync(workerPath, "import {readFileSync,writeFileSync} from 'node:fs';\n" +
        "const config=JSON.parse(readFileSync(process.argv[3],'utf8'));writeFileSync(config.markerPath,JSON.stringify({status:'SYNTHETIC_CI_TASK_FINISHED',pid:process.pid}));\n", 'utf8');
      expected = {...identity, nodePath: process.execPath, runtimeDirectory: dir,
        arguments: '"' + workerPath + '" --watch "' + configPath + '"'};
      const xml = taskXml(expected, name);
      assert(xml.includes('\\' + name + '</URI>'));
      assertTaskMatches(xml, expected);
      const xmlPath = join(dir, 'synthetic task.xml');
      writeFileSync(xmlPath, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')]));
      createAttempted = true;
      const create = await runNative(scheduler, ['/Create', '/TN', name, '/XML', xmlPath], {timeoutMs: 15000});
      assert.equal(create.status, 0, 'CI Task Scheduler rejected the exact current-user XML: ' + create.stderr);
      const queried = await readTaskXml(name);
      assert(queried.includes('한글'), 'COM readback must preserve the actual Unicode task paths');
      checkedNativeTask(t, queried, expected);
      const started = await runNative(scheduler, ['/Run', '/TN', name], {timeoutMs: 10000});
      assert.equal(started.status, 0, 'CI current-user task could not be started: ' + started.stderr);
      const deadline = Date.now() + 15000;
      while (!existsSync(markerPath) && Date.now() < deadline) await delay(250);
      assert(existsSync(markerPath), 'the CI runner did not execute the InteractiveToken task in its current-user session');
      const completed = JSON.parse(readFileSync(markerPath, 'utf8'));
      assert.equal(completed.status, 'SYNTHETIC_CI_TASK_FINISHED');
      assert(Number.isSafeInteger(completed.pid) && completed.pid > 0 && completed.pid !== process.pid);
      const stillRunning = () => {
        try { process.kill(completed.pid, 0); return true; }
        catch (error) { if (error.code === 'ESRCH') return false; throw error; }
      };
      const exitDeadline = Date.now() + 15000;
      while (stillRunning() && Date.now() < exitDeadline) await delay(100);
      assert.equal(stillRunning(), false, 'the synthetic scheduled Node process must actually finish');
      t.diagnostic('Actual native schtasks create/query/run with a synthetic no-op Node task and an exact unique CI name. CI user permissions do not establish the hospital standard-user policy.');
    } finally {
      if (createAttempted) {
        const remaining = await runNative(scheduler, ['/Query', '/TN', name, '/XML'], {timeoutMs: 10000});
        if (remaining.status === 0) {
          // The name was generated in this test, is restricted to JHStation-CI,
          // and /Create never used /F. Always clean that exact test name, even
          // when schema validation itself was the failing assertion.
          const removed = await runNative(scheduler, ['/Delete', '/TN', name, '/F'], {timeoutMs: 10000});
          assert.equal(removed.status, 0, 'the unique synthetic CI task must be removed');
        }
      }
      rmSync(dir, {recursive: true, force: true});
    }
  });
