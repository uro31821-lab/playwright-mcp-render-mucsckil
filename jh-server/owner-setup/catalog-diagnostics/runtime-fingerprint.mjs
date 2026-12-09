/** Read-only runtime metadata. Never imports a dependency or calls a provider.
 * Only allowlisted package names/versions, hashes and fixed labels leave this
 * module. Paths, manifest URLs/scripts, environment values and raw errors do not.
 */
import {createRequire} from 'node:module';
import {readFileSync, statSync, realpathSync, existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const DEFAULT_ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const MAX_MANIFEST_BYTES=2*1024*1024;
const PACKAGE_NAME=/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const VERSION=/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const sha=value=>createHash('sha256').update(value).digest('hex');
const targets=Object.freeze({sdk:['@modelcontextprotocol/sdk','@modelcontextprotocol/sdk/server/mcp.js'],
  zod:['zod','zod']});
const contexts=Object.freeze([
  ['jh_server','jh-server/server.mjs'],
  ['owner_generated_durable','jh-server/owner-setup/server-integration/server-jh-gemini-durable-generated.mjs'],
  ['owner_generated_audio','jh-server/owner-setup/server-integration/server-jh-gemini-audio-generated.mjs'],
  ['owner_gemini_tools','jh-server/owner-setup/gemini-media/gemini-tools.mjs']
]);
const manifests=Object.freeze([
  ['jh_server','jh-server/package.json'],
  ['owner_setup','jh-server/owner-setup/package.json'],
  ['owner_enrollment','jh-server/owner-setup/owner-enrollment/package.json']
]);
const lockFiles=Object.freeze(['package-lock.json','jh-server/package-lock.json',
  'jh-server/owner-setup/package-lock.json','jh-server/owner-setup/owner-enrollment/package-lock.json']);
const safeName=value=>typeof value==='string'&&value.length<=214&&PACKAGE_NAME.test(value);
function readManifest(file) {
  if(statSync(file).size>MAX_MANIFEST_BYTES) throw Error('MANIFEST_TOO_LARGE');
  const bytes=readFileSync(file), json=JSON.parse(bytes.toString('utf8'));
  if(!json||typeof json!=='object'||Array.isArray(json)) throw Error('MANIFEST_INVALID');
  const physical=realpathSync(file);
  return {file:physical,dir:path.dirname(physical),json,sha256:sha(bytes)};
}
function manifestForEntry(entry,name) {
  let dir=path.dirname(entry);
  while(dir!==path.dirname(dir)) {
    try {const m=readManifest(path.join(dir,'package.json')); if(m.json.name===name)return m;}catch{}
    dir=path.dirname(dir);
  }
  throw Error('PACKAGE_MANIFEST_UNRESOLVED');
}
function resolvePackage(anchor,name,specifier=name,expectedName=name) {
  if(!safeName(name)||!safeName(expectedName)) throw Error('INVALID_PACKAGE_NAME');
  const require=createRequire(anchor);
  // Use the same public package resolver from each import location. Resolving
  // a filename is not importing/executing the file, including ESM-only packages.
  try {
    const entry=require.resolve(specifier);
    return {...manifestForEntry(entry,expectedName),resolution:'createRequire.resolve'};
  } catch {}
  try {
    const m=readManifest(require.resolve(name+'/package.json'));
    if(m.json.name===expectedName)return {...m,resolution:'package-json-export'};
  }catch{}
  // Some data-only and import-only dependencies export neither a require entry
  // nor package.json. Record this weaker metadata lookup explicitly.
  for(const search of require.resolve.paths(name)||[]) {
    try {const m=readManifest(path.join(search,name,'package.json'));
      if(m.json.name===expectedName)return {...m,resolution:'node-modules-metadata-search'};
    }catch{}
  }
  throw Error('PACKAGE_UNRESOLVED');
}
function safePackage(m,name) {
  return {name:safeName(m.json.name)?m.json.name:name,
    version:typeof m.json.version==='string'&&m.json.version.length<=128&&VERSION.test(m.json.version)?m.json.version:null,
    manifestSha256:m.sha256,resolution:m.resolution};
}
function inspectTarget(anchor,name,specifier) {
  try {return {status:'resolved',...safePackage(resolvePackage(anchor,name,specifier),name)};}
  catch {return {status:'unresolved',name,code:'PACKAGE_UNRESOLVED'};}
}
function dependencies(json) {
  const rows=new Map();
  for(const [field,kind]of [['dependencies','required'],['optionalDependencies','optional'],['peerDependencies','peer']]) {
    const value=json[field]; if(!value||typeof value!=='object'||Array.isArray(value))continue;
    for(const name of Object.keys(value).sort()) {
      if(field==='peerDependencies'&&rows.has(name))continue;
      let aliasTarget;
      if(typeof value[name]==='string'&&value[name].startsWith('npm:')) {
        const alias=value[name].slice(4),at=alias.lastIndexOf('@'),candidate=at>0?alias.slice(0,at):alias;
        if(safeName(candidate))aliasTarget=candidate;
      }
      const effectiveKind=kind==='peer'&&json.peerDependenciesMeta?.[name]?.optional===true?'optional-peer':kind;
      rows.set(name,{name,kind:effectiveKind,...(aliasTarget?{aliasTarget}:{})});
    }
  }
  return [...rows.values()].sort((a,b)=>a.name.localeCompare(b.name));
}
function collectGraph(projectRoot,maxNodes) {
  const nodes=[],edges=[],roots=[],issues=[],seen=new Map(),queue=[];
  function visit(anchor,dep,from) {
    if(!safeName(dep.name)) {issues.push({from,code:'INVALID_PACKAGE_NAME'});return;}
    let m;
    try {m=resolvePackage(anchor,dep.name,targets.sdk[0]===dep.name?targets.sdk[1]:dep.name,dep.aliasTarget||dep.name);}
    catch {issues.push({from,name:dep.name,kind:dep.kind,code:'PACKAGE_UNRESOLVED'});return;}
    let id=seen.get(m.file);
    if(!id) {
      if(nodes.length>=maxNodes) {issues.push({from,name:dep.name,code:'GRAPH_NODE_LIMIT'});return;}
      id='n'+String(nodes.length+1).padStart(4,'0');seen.set(m.file,id);
      const info=safePackage(m,dep.name);nodes.push({id,...info});
      if(info.version===null)issues.push({from:id,name:dep.name,code:'VERSION_NOT_SEMVER'});
      queue.push({id,m});
    }
    edges.push({from,to:id,dependency:dep.name,kind:dep.kind});
  }
  for(const [label,file]of manifests) {
    const id='context:'+label;
    try {const m=readManifest(path.join(projectRoot,file));roots.push({id,manifestSha256:m.sha256,status:'read'});
      for(const dep of dependencies(m.json))visit(m.file,dep,id);
    }catch {roots.push({id,status:'unavailable'});issues.push({from:id,code:'ROOT_MANIFEST_UNAVAILABLE'});}
  }
  for(let index=0;index<queue.length;index++) {
    const {id,m}=queue[index]; for(const dep of dependencies(m.json))visit(m.file,dep,id);
  }
  return {collected:true,traversalComplete:issues.length===0,nodes,edges,roots,issues,
    reproducibleRollback:false,
    limitations:['declared_dependency_resolution_not_loaded_module_inventory',
      'no_native_build_artifacts_or_runtime_configuration','not_a_restorable_dependency_archive']};
}

export function runtimeFingerprint({projectRoot=DEFAULT_ROOT,includeGraph=false,maxNodes=1024}={}) {
  if(typeof projectRoot!=='string'||!path.isAbsolute(projectRoot)||!Number.isSafeInteger(maxNodes)||maxNodes<1||maxNodes>4096)
    throw Error('FINGERPRINT_OPTIONS_INVALID');
  const root=path.resolve(projectRoot);
  const locations=contexts.map(([label,relativeEntry])=>{
    const anchor=path.join(root,relativeEntry);
    return {label,entryExists:existsSync(anchor),resolutionConditions:'require',
      sdk:inspectTarget(anchor,...targets.sdk),zod:inspectTarget(anchor,...targets.zod)};
  });
  const locks=lockFiles.map(relativeFile=>{
    try {return {file:relativeFile,status:'read',sha256:sha(readFileSync(path.join(root,relativeFile)))};}
    catch {return {file:relativeFile,status:'unavailable'};}
  });
  // This actual ESM resolution is scoped to this diagnostic module. Its sibling
  // generated-runtime package context is shown above separately; do not label
  // require-condition filenames as the ESM module actually loaded by a server.
  const ownerScopeEsm={scope:'fingerprint_module',comparedProjectRoot:root===DEFAULT_ROOT,packages:{}};
  for(const [key,[name,specifier]]of Object.entries(targets)) {
    try {const url=import.meta.resolve(specifier),m=manifestForEntry(fileURLToPath(url),name);
      ownerScopeEsm.packages[key]={status:'resolved',...safePackage({...m,resolution:'import.meta.resolve'},name)};
    }catch {ownerScopeEsm.packages[key]={status:'unresolved',name,code:'ESM_PACKAGE_UNRESOLVED'};}
  }
  const report={schema:'JH_RUNTIME_FINGERPRINT_V1',node:process.version,locations,locks,ownerScopeEsm,
    graph:includeGraph?collectGraph(root,maxNodes):{collected:false,traversalComplete:false,
      reproducibleRollback:false,reason:'NOT_REQUESTED'},
    loadedServerVerified:false,productionEnvironmentVerified:false};
  return {...report,fingerprintSha256:sha(JSON.stringify(report))};
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  const args=process.argv.slice(2);
  if(args.some(arg=>arg!=='--graph')||args.length>1) {
    process.stderr.write('RUNTIME_FINGERPRINT_ARGUMENTS_INVALID\n');process.exitCode=2;
  } else {
    try {process.stdout.write(JSON.stringify(runtimeFingerprint({includeGraph:args.includes('--graph')}),null,2)+'\n');}
    catch {process.stderr.write('RUNTIME_FINGERPRINT_FAILED\n');process.exitCode=1;}
  }
}
