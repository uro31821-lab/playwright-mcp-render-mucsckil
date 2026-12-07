import {createHash} from 'node:crypto';
import {closeSync,fsyncSync,lstatSync,mkdirSync,openSync,readFileSync,readdirSync,realpathSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';

export const RUNTIME_VERSIONS=Object.freeze({node:'22.23.5',playwright:'1.62.0-alpha-2026-06-29'});
const MANIFEST='runtime-manifest.json';
const LIMITS=Object.freeze({files:6000,manifest:4*1024*1024,file:128*1024*1024,total:512*1024*1024});
const hex=/^[a-f0-9]{64}$/u;
const fail=reason=>{throw Error(reason);};
const digest=value=>createHash('sha256').update(value).digest('hex');
const stat=path=>lstatSync(path,{throwIfNoEntry:false});
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));

function directory(path) {
  const entry=stat(path);
  if(!entry?.isDirectory()||entry.isSymbolicLink()||realpathSync(path)!==resolve(path))fail('MANAGED_RUNTIME_UNSAFE_DIRECTORY');
}
function file(path,max=LIMITS.file) {
  const entry=stat(path);
  if(!entry?.isFile()||entry.isSymbolicLink()||entry.nlink!==1||entry.size>max)fail('MANAGED_RUNTIME_UNSAFE_FILE');
  return entry;
}
function newDirectory(path) {
  directory(dirname(path));
  if(!stat(path))mkdirSync(path,{mode:0o700});
  directory(path);
}
function writeNew(path,bytes) {
  directory(dirname(path));let descriptor;
  try{descriptor=openSync(path,'wx',0o600);writeFileSync(descriptor,bytes);fsyncSync(descriptor);}
  finally{if(descriptor!=null)closeSync(descriptor);}
}
function safePath(value) {
  if(typeof value!=='string'||value.length>320||value.includes('\\'))return false;
  const segments=value.split('/');
  if(segments.length>20||segments.some(part=>!part||part==='.'||part==='..'||
      !/^[A-Za-z0-9@_.+-]+$/u.test(part)||part.endsWith('.')||/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(part)))return false;
  return ['node.exe','package.json','NODE-LICENSE.txt','PROVENANCE.json'].includes(value)||
    /^(?:node_modules\/(?:playwright|playwright-core)|licenses)\/.+/u.test(value);
}
function readManifest(root) {
  const manifestPath=join(root,MANIFEST);
  if(!stat(manifestPath))fail('BUNDLED_RUNTIME_MANIFEST_MISSING');
  file(manifestPath,LIMITS.manifest);const bytes=readFileSync(manifestPath);let manifest;
  try{manifest=JSON.parse(bytes.toString('utf8'));}catch{fail('BUNDLED_RUNTIME_MANIFEST_INVALID');}
  if(!exact(manifest,['version','platform','arch','nodeVersion','playwrightVersion','files'])||
      manifest.version!==1||manifest.platform!=='win32'||manifest.arch!=='x64'||
      manifest.nodeVersion!==RUNTIME_VERSIONS.node||manifest.playwrightVersion!==RUNTIME_VERSIONS.playwright||
      !Array.isArray(manifest.files)||manifest.files.length<5||manifest.files.length>LIMITS.files)fail('BUNDLED_RUNTIME_MANIFEST_INVALID');
  const files=new Map(),names=new Map(),directories=new Set();let total=0;
  for(const item of manifest.files) {
    if(!exact(item,['path','sha256','size'])||!safePath(item.path)||!hex.test(item.sha256)||
        !Number.isSafeInteger(item.size)||item.size<0||item.size>LIMITS.file)fail('BUNDLED_RUNTIME_PATH_INVALID');
    const parts=item.path.split('/');
    for(let index=1;index<=parts.length;index++) {
      const name=parts.slice(0,index).join('/'),fold=name.toLowerCase(),kind=index===parts.length?'file':'directory';
      const previous=names.get(fold);
      if(previous&&(previous.path!==name||previous.kind!==kind||(kind==='file')))fail('BUNDLED_RUNTIME_PATH_INVALID');
      names.set(fold,{path:name,kind});if(kind==='directory')directories.add(name);
    }
    files.set(item.path,item);total+=item.size;
    if(total>LIMITS.total)fail('BUNDLED_RUNTIME_TOO_LARGE');
  }
  if(['node.exe','package.json','node_modules/playwright/package.json','node_modules/playwright-core/package.json'].some(name=>!files.has(name)))fail('BUNDLED_RUNTIME_FILE_MISSING');
  return {manifest,bytes,files,directories,runtimeDigest:digest(bytes)};
}
function verifyFile(path,expected) {
  const entry=file(path);
  if(entry.size!==expected.size||digest(readFileSync(path))!==expected.sha256)fail('MANAGED_RUNTIME_HASH_MISMATCH');
}
function inspectTree(root,description,{allowMissing=false}={}) {
  directory(root);const seen=new Set();
  function walk(relative='') {
    const current=relative?join(root,relative):root;directory(current);
    for(const name of readdirSync(current)) {
      const key=relative?relative+'/'+name:name,full=join(root,key),entry=stat(full);
      if(!entry||entry.isSymbolicLink())fail('MANAGED_RUNTIME_UNSAFE_FILE');
      if(key===MANIFEST) {
        file(full,LIMITS.manifest);
        if(!readFileSync(full).equals(description.bytes))fail('MANAGED_RUNTIME_HASH_MISMATCH');
        seen.add(key);
      }else if(entry.isDirectory()) {
        if(!description.directories.has(key))fail('MANAGED_RUNTIME_UNEXPECTED_FILE');
        walk(key);
      }else {
        const expected=description.files.get(key);
        if(!expected)fail('MANAGED_RUNTIME_UNEXPECTED_FILE');
        verifyFile(full,expected);seen.add(key);
      }
    }
  }
  walk();
  if(!allowMissing&&(!seen.has(MANIFEST)||[...description.files.keys()].some(name=>!seen.has(name))))fail('BUNDLED_RUNTIME_FILE_MISSING');
  return seen;
}
function packageIdentity(root,description) {
  for(const name of ['playwright','playwright-core']) {
    let metadata;
    try{metadata=JSON.parse(readFileSync(join(root,'node_modules',name,'package.json'),'utf8'));}catch{fail('BUNDLED_RUNTIME_PACKAGE_INVALID');}
    if(metadata?.name!==name||metadata.version!==description.manifest.playwrightVersion)fail('BUNDLED_RUNTIME_PACKAGE_INVALID');
  }
}

export function validateBundledRuntime(bundleRoot) {
  directory(bundleRoot);const runtimeRoot=join(bundleRoot,'runtime');
  if(!stat(runtimeRoot))fail('BUNDLED_RUNTIME_MISSING');
  directory(runtimeRoot);const description=readManifest(runtimeRoot);
  inspectTree(runtimeRoot,description);packageIdentity(runtimeRoot,description);
  return {...description,runtimeRoot};
}

// The downloaded bundle is only installation input. Task Scheduler and the
// worker always receive these durable paths, independent of the ZIP location.
// Existing bytes must match exactly; no runtime file is overwritten or removed.
export function provisionBundledRuntime({bundleRoot,stationState,verifyOnly=false}) {
  const description=validateBundledRuntime(resolve(bundleRoot));
  directory(stationState);const parent=join(stationState,'managed-runtime');
  const installed=join(parent,description.runtimeDigest);
  if(verifyOnly) {
    if(!stat(parent)||!stat(installed))fail('MANAGED_RUNTIME_NOT_INSTALLED');
    directory(parent);inspectTree(installed,description);
  }else {
    newDirectory(parent);newDirectory(installed);
    // Reject an altered existing runtime before copying any missing files.
    const present=inspectTree(installed,description,{allowMissing:true});
    for(const relative of [...description.directories].sort((a,b)=>a.split('/').length-b.split('/').length||a.localeCompare(b)))newDirectory(join(installed,relative));
    for(const [relative,expected]of description.files) {
      if(present.has(relative))continue;
      const source=join(description.runtimeRoot,relative);directory(dirname(source));file(source);
      const bytes=readFileSync(source);
      if(bytes.length!==expected.size||digest(bytes)!==expected.sha256)fail('MANAGED_RUNTIME_HASH_MISMATCH');
      writeNew(join(installed,relative),bytes);
    }
    if(!present.has(MANIFEST))writeNew(join(installed,MANIFEST),description.bytes);
    inspectTree(installed,description);
  }
  packageIdentity(installed,description);
  return {nodePath:join(installed,'node.exe'),playwrightRoot:installed,runtimeDigest:description.runtimeDigest};
}
