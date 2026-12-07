import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {copyFileSync,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const directory=dirname(fileURLToPath(import.meta.url));
const sourceRoot=dirname(directory);
const maxArchiveBytes=128*1024*1024;
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=message=>{throw Error(message);};
const json=value=>JSON.stringify(value,null,2)+'\n';

export function verifyArchive(bytes,expected) {
  if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>maxArchiveBytes)fail('RUNTIME_ARCHIVE_SIZE_INVALID');
  if(expected.sha256&&sha256(bytes)!==expected.sha256)fail('RUNTIME_ARCHIVE_HASH_MISMATCH');
  if(expected.integrity) {
    if(!/^sha512-[A-Za-z0-9+/]{86}==$/.test(expected.integrity))fail('RUNTIME_INTEGRITY_INVALID');
    if('sha512-'+createHash('sha512').update(bytes).digest('base64')!==expected.integrity)fail('RUNTIME_ARCHIVE_HASH_MISMATCH');
  }
  if(!expected.sha256&&!expected.integrity)fail('RUNTIME_EXPECTED_HASH_REQUIRED');
  return true;
}

function checkLock(lock) {
  if(lock?.version!==1||lock.platform!=='win32'||lock.arch!=='x64'||lock.node?.version!=='22.23.5'||
    !/^[a-f0-9]{64}$/.test(lock.node.sha256)||!/^[a-f0-9]{64}$/.test(lock.node.executableSha256)||
    lock.node.url!==`https://nodejs.org/dist/v${lock.node.version}/node-v${lock.node.version}-win-x64.zip`||
    !Array.isArray(lock.packages)||lock.packages.length!==2||lock.packages[0]?.name!=='playwright'||lock.packages[1]?.name!=='playwright-core')fail('RUNTIME_LOCK_INVALID');
  const names=new Set();
  for(const item of lock.packages) {
    if(!['playwright','playwright-core'].includes(item.name)||names.has(item.name)||
       item.version!=='1.62.0-alpha-2026-06-29'||item.url!==`https://registry.npmjs.org/${item.name}/-/${item.name}-${item.version}.tgz`||
       !/^sha512-[A-Za-z0-9+/]{86}==$/.test(item.integrity))fail('RUNTIME_LOCK_INVALID');
    names.add(item.name);
  }
  return lock;
}

async function archive(cache,item) {
  const file=join(cache,basename(new URL(item.url).pathname));
  if(existsSync(file)) {
    const st=lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>maxArchiveBytes)fail('RUNTIME_CACHE_INVALID');
    verifyArchive(readFileSync(file),item);return file;
  }
  const response=await fetch(item.url,{redirect:'error',signal:AbortSignal.timeout(90000)});
  if(!response.ok)fail('RUNTIME_DOWNLOAD_FAILED');
  const chunks=[];let count=0;
  for await(const chunk of response.body){count+=chunk.length;if(count>maxArchiveBytes)fail('RUNTIME_ARCHIVE_SIZE_INVALID');chunks.push(chunk);}
  const bytes=Buffer.concat(chunks);verifyArchive(bytes,item);writeFileSync(file,bytes,{flag:'wx',mode:0o600});return file;
}

// Build-host-only extraction. Users receive the extracted runtime, so Python,
// npm, package scripts and downloading a runtime are not installer prerequisites.
const extractScript=String.raw`
import sys,json,pathlib,zipfile,tarfile,stat,shutil
job=json.load(sys.stdin)
target=pathlib.Path(job['target']); target.mkdir(parents=True,exist_ok=True)
def safe_name(name):
 parts=name.split('/')
 if not name or name.startswith('/') or chr(92) in name or any(p in ('','.','..') or ':' in p for p in parts): raise ValueError('ARCHIVE_PATH_INVALID')
 return parts
if job['kind']=='node':
 with zipfile.ZipFile(job['archive']) as archive:
  chosen={job['prefix']+'/node.exe':'node.exe',job['prefix']+'/LICENSE':'NODE-LICENSE.txt'}
  if any(sum(i.filename==name for i in archive.infolist())!=1 for name in chosen): raise ValueError('NODE_ARCHIVE_MEMBERS_INVALID')
  for original,destination in chosen.items():
   item=archive.getinfo(original)
   if stat.S_ISLNK(item.external_attr>>16) or item.file_size>128*1024*1024: raise ValueError('NODE_ARCHIVE_MEMBER_INVALID')
   with archive.open(item) as src, (target/destination).open('xb') as dst: shutil.copyfileobj(src,dst)
else:
 seen=set(); count=0; total=0
 with tarfile.open(job['archive'],'r:gz') as archive:
  for member in archive:
   name=member.name.rstrip('/')
   if name=='package' and member.isdir(): continue
   parts=safe_name(name)
   if parts[0]!='package' or len(parts)<2: raise ValueError('NPM_ARCHIVE_PATH_INVALID')
   relative='/'.join(parts[1:]); key=relative.lower()
   if key in seen: raise ValueError('NPM_ARCHIVE_DUPLICATE')
   seen.add(key); count+=1; total+=member.size
   if count>6000 or total>96*1024*1024 or member.size>32*1024*1024: raise ValueError('NPM_ARCHIVE_LIMIT')
   destination=target.joinpath(*parts[1:])
   if member.isdir(): destination.mkdir(parents=True,exist_ok=True)
   elif member.isfile():
    destination.parent.mkdir(parents=True,exist_ok=True)
    with archive.extractfile(member) as src, destination.open('xb') as dst: shutil.copyfileobj(src,dst)
   else: raise ValueError('NPM_ARCHIVE_TYPE_INVALID')
`;

export function extractArchive(job,{python='python'}={}) {
  const result=spawnSync(python,['-c',extractScript],{input:JSON.stringify(job),encoding:'utf8',shell:false,timeout:60000,maxBuffer:32768,windowsHide:true});
  if(result.error||result.status!==0)fail('RUNTIME_EXTRACTION_FAILED');
}

export function fileInventory(root) {
  const entries=[];
  function walk(directory,relative='') {
    for(const name of readdirSync(directory).sort()) {
      const file=join(directory,name),path=relative?relative+'/'+name:name,stat=lstatSync(file);
      if(stat.isSymbolicLink())fail('RUNTIME_SYMLINK_REJECTED');
      if(stat.isDirectory())walk(file,path);
      else if(stat.isFile()&&stat.nlink===1)entries.push({path,sha256:sha256(readFileSync(file)),size:stat.size});
      else fail('RUNTIME_FILE_INVALID');
    }
  }
  walk(root);return entries.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}

export async function buildBundle({output,cache,python='python',log=()=>{}}) {
  if(!output||!cache)fail('BUILD_ARGUMENTS_REQUIRED');
  const bundle=resolve(output),cacheRoot=resolve(cache);
  if(existsSync(bundle))fail('BUILD_OUTPUT_ALREADY_EXISTS');
  const lock=checkLock(JSON.parse(readFileSync(join(directory,'runtime-lock.json'),'utf8')));
  mkdirSync(cacheRoot,{recursive:true});
  log('Downloading or verifying pinned official runtime archives.');
  const archives=await Promise.all([lock.node,...lock.packages].map(item=>archive(cacheRoot,item)));
  mkdirSync(bundle,{recursive:true});const runtime=join(bundle,'runtime');mkdirSync(runtime);
  extractArchive({kind:'node',archive:archives[0],target:runtime,prefix:`node-v${lock.node.version}-win-x64`},{python});
  const executable=readFileSync(join(runtime,'node.exe'));
  if(sha256(executable)!==lock.node.executableSha256||executable.toString('ascii',0,2)!=='MZ'||
     executable.readUInt32LE(0x3c)+6>=executable.length||executable.readUInt16LE(executable.readUInt32LE(0x3c)+4)!==0x8664)fail('NODE_EXECUTABLE_MISMATCH');
  for(let i=0;i<lock.packages.length;i++) {
    const item=lock.packages[i],target=join(runtime,'node_modules',item.name);
    extractArchive({kind:'npm',archive:archives[i+1],target},{python});
    const metadata=JSON.parse(readFileSync(join(target,'package.json'),'utf8'));
    if(metadata.name!==item.name||metadata.version!==item.version||!existsSync(join(target,'LICENSE')))fail('NPM_PACKAGE_MISMATCH');
    if(item.name==='playwright'&&metadata.dependencies?.['playwright-core']!==lock.packages[1].version)fail('NPM_DEPENDENCY_MISMATCH');
    if(item.name==='playwright-core'&&Object.keys(metadata.dependencies??{}).length)fail('NPM_DEPENDENCY_MISMATCH');
  }
  writeFileSync(join(runtime,'package.json'),json({name:'jh-station-managed-runtime',version:'1.0.0',private:true,description:'Pinned private Windows runtime; no global Node or npm installation required.',dependencies:Object.fromEntries(lock.packages.map(item=>[item.name,item.version]))}),{flag:'wx'});
  const runtimeManifest={version:1,platform:lock.platform,arch:lock.arch,nodeVersion:lock.node.version,playwrightVersion:lock.packages[0].version,files:fileInventory(runtime)};
  writeFileSync(join(runtime,'runtime-manifest.json'),json(runtimeManifest),{flag:'wx'});
  writeFileSync(join(bundle,'RUNTIME-SOURCES.json'),json(lock),{flag:'wx'});

  const {REQUIRED_PAYLOAD}=await import(pathToFileURL(join(directory,'install.mjs')).href);
  const payload=[];
  for(const path of REQUIRED_PAYLOAD) {
    if(!/^(?:station-web-worker|station-web|station-checkout|notebooklm-worker)\/[A-Za-z0-9_.-]+\.(?:mjs|json)$/.test(path))fail('BUILD_PAYLOAD_PATH_INVALID');
    const source=join(sourceRoot,path),destination=join(bundle,'data',path),bytes=readFileSync(source);
    mkdirSync(dirname(destination),{recursive:true});copyFileSync(source,destination);
    payload.push({path,sha256:sha256(bytes)});
  }
  payload.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  writeFileSync(join(bundle,'data','payload-manifest.json'),json({version:1,files:payload}),{flag:'wx'});
  const template=readFileSync(join(directory,'실행.cmd'),'utf8');
  if(!template.includes('__NODE_SHA256__'))fail('BUILD_LAUNCHER_TEMPLATE_INVALID');
  const launcher=template.replaceAll('__NODE_SHA256__',lock.node.executableSha256).replace(/\r?\n/g,'\r\n');
  if(/[^\x00-\x7f]/.test(launcher)||launcher.includes('__NODE_SHA256__'))fail('BUILD_LAUNCHER_ENCODING_INVALID');
  writeFileSync(join(bundle,'실행.cmd'),launcher,{flag:'wx'});
  const result={bundle,nodeVersion:lock.node.version,nodeSha256:lock.node.executableSha256,playwrightVersion:lock.packages[0].version,runtimeFileCount:runtimeManifest.files.length,runtimeBytes:runtimeManifest.files.reduce((sum,item)=>sum+item.size,0),runtimeDigest:sha256(readFileSync(join(runtime,'runtime-manifest.json'))),payloadFileCount:payload.length};
  log('Bundled private Node and Playwright are ready. No application was installed.');return result;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const args=process.argv.slice(2),options={log:line=>console.error(line)};let invalid=false;
  for(let i=0;i<args.length;i++) {
    if(args[i]==='--output')options.output=args[++i];
    else if(args[i]==='--cache')options.cache=args[++i];
    else if(args[i]==='--python')options.python=args[++i];
    else invalid=true;
  }
  try{if(invalid)fail('BUILD_ARGUMENTS_INVALID');console.log(JSON.stringify(await buildBundle(options)));}
  catch(error){console.error(/^[A-Z0-9_]+$/.test(error.message)?error.message:'BUILD_FAILED');process.exitCode=1;}
}
