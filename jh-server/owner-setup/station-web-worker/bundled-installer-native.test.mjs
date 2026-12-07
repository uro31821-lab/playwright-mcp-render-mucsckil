import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {provisionBundledRuntime, validateBundledRuntime} from './managed-runtime.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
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

function cleanEnvironment() {
  const environment = {...process.env};
  for (const key of Object.keys(environment)) {
    if (['path', 'node_path', 'node_options', 'jh_station_node_exe'].includes(key.toLowerCase())) delete environment[key];
  }
  environment.PATH = join(process.env.SystemRoot, 'System32');
  return environment;
}

test('Windows private bundled Node and Playwright run a real browser after the original delivery is removed',
  {skip: process.platform !== 'win32', timeout: 120000}, async t => {
    const original = process.env.JH_STATION_BUNDLED_TEST_ROOT;
    assert(original && existsSync(join(original, 'runtime', 'node.exe')),
      'Windows CI must build the actual self-contained delivery before testing');
    const directory = realpathSync(mkdtempSync(join(tmpdir(), 'JH 한글 standalone browser ')));
    t.after(() => rmSync(directory, {recursive: true, force: true}));
    const bundleRoot = join(directory, '다운로드 설치 bundle');
    const stationState = join(directory, '사용자 appdata', 'JHStation');
    for (const relative of ['runtime/runtime-manifest.json', 'data/payload-manifest.json', '실행.cmd'])
      assert(existsSync(join(original, relative)), 'built release is missing ' + relative);
    copyDeliveryTree(original, bundleRoot);
    mkdirSync(stationState, {recursive: true});
    const manifest = JSON.parse(readFileSync(join(bundleRoot, 'runtime', 'runtime-manifest.json'), 'utf8'));
    validateBundledRuntime(bundleRoot);
    const managed = await provisionBundledRuntime({bundleRoot, stationState});
    assert(managed.nodePath.startsWith(join(stationState, 'managed-runtime')));
    assert(managed.playwrightRoot.startsWith(join(stationState, 'managed-runtime')));
    assert(!managed.nodePath.startsWith(bundleRoot));
    const reused = await provisionBundledRuntime({bundleRoot, stationState});
    assert.deepEqual(reused, managed, 'reusing an unchanged complete private runtime preserves its exact paths');
    rmSync(bundleRoot, {recursive: true, force: true});
    assert.equal(existsSync(bundleRoot), false);

    const environment = cleanEnvironment();
    const lookup = spawnSync(join(process.env.SystemRoot, 'System32', 'where.exe'), ['node.exe'], {env: environment, encoding: 'utf8'});
    assert.notEqual(lookup.status, 0, 'no installed Node may resolve through this child PATH');
    const source = `
import {createRequire} from 'node:module';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
const input=JSON.parse(readFileSync(0,'utf8'));
const require=createRequire(join(input.playwrightRoot,'package.json'));
const playwright=require('playwright');
const version=require('playwright/package.json').version;
const modulePath=require.resolve('playwright');
if(!modulePath.startsWith(input.playwrightRoot))throw Error('PLAYWRIGHT_OUTSIDE_PRIVATE_RUNTIME');
const roots=[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA].filter(Boolean);
const choices=[['msedge',['Microsoft','Edge','Application','msedge.exe']],['chrome',['Google','Chrome','Application','chrome.exe']]];
const choice=choices.find(([,parts])=>roots.some(root=>existsSync(join(root,...parts))));
if(!choice)throw Error('CI_BROWSER_BINARY_MISSING');
const browser=await playwright.chromium.launch({channel:choice[0],headless:true});
try {
 const page=await browser.newPage();
 await page.setContent('<html><head><title>Synthetic bundled runtime</title></head><body><h1>Bundled browser fixture</h1></body></html>');
 const title=await page.title(),heading=await page.locator('h1').innerText();
 console.log(JSON.stringify({node:process.execPath,nodeVersion:process.versions.node,playwrightVersion:version,modulePath,title,heading,browser:choice[0]}));
} finally {await browser.close();}
`;
    const child = spawnSync(managed.nodePath, ['--input-type=module', '-e', source], {
      input: JSON.stringify({playwrightRoot: managed.playwrightRoot}),
      env: environment, cwd: managed.playwrightRoot, encoding: 'utf8', timeout: 60000,
      windowsHide: true, maxBuffer: 65536,
    });
    assert.equal(child.error, undefined, child.error?.message);
    assert.equal(child.status, 0, child.stderr);
    const observation = JSON.parse(child.stdout.trim());
    assert.equal(observation.node, managed.nodePath);
    assert.equal(observation.nodeVersion, manifest.nodeVersion);
    assert.equal(observation.playwrightVersion, manifest.playwrightVersion);
    assert(observation.modulePath.startsWith(managed.playwrightRoot));
    assert.equal(observation.title, 'Synthetic bundled runtime');
    assert.equal(observation.heading, 'Bundled browser fixture');
    t.diagnostic('Actual shipped Windows Node and Playwright execute existing Edge/Chrome against synthetic HTML after deleting the download copy; no live owner or production web job is used.');
  });
