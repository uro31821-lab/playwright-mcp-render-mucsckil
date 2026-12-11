import {createHash, randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {closeSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {isAbsolute, join, resolve} from 'node:path';
import {notebookId} from './session.mjs';

export const digest = value => createHash('sha256').update(value).digest('hex');
export const MAX_PDF = 64 * 1024 * 1024;
const fail = message => { throw Error(message); };

function privateDirectory(path,create=true) {
  if(create){
    try { mkdirSync(path,{mode:0o700}); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const entry = lstatSync(path,{throwIfNoEntry:false});
  if (!entry?.isDirectory() || realpathSync(path) !== path ||
      (process.platform !== 'win32' && (entry.mode & 0o077))) fail('unsafe_worker_state');
}

export function localSettings(file,{createState=true}={}) {
  if (!isAbsolute(file) || !lstatSync(file).isFile() || lstatSync(file).size>16384) fail('invalid_settings');
  const config = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/u,''));
  if (!isAbsolute(config.stateDirectory) || !lstatSync(config.stateDirectory).isDirectory() ||
      typeof config.ownerEmail !== 'string' || !/^[^\s()@]+@[^\s()@]+\.[^\s()@]+$/.test(config.ownerEmail) ||
      !notebookId(config.notebookUrl) || typeof config.notebookTitle !== 'string' ||
      !config.notebookTitle.trim() || config.notebookTitle.length>240 ||
      (config.accountSlot != null && !/^\d{1,2}$/.test(String(config.accountSlot))) ||
      (config.browserChannel != null && !['chrome','msedge'].includes(config.browserChannel))) fail('invalid_settings');
  const origin = new URL(config.stationOrigin);
  if (origin.protocol !== 'https:' || origin.port || origin.username || origin.password || origin.hash ||
      origin.search || origin.pathname !== '/') fail('invalid_station_origin');
  const state = realpathSync(config.stateDirectory);
  const dir = join(state,'notebooklm-worker');
  privateDirectory(dir,createState);
  const profile = join(state,'gemini-web-owner-profile');
  if (config.pdfTextExecutable != null && (!isAbsolute(config.pdfTextExecutable) ||
      !lstatSync(config.pdfTextExecutable).isFile() || !/^pdftotext(?:\.exe)?$/i.test(config.pdfTextExecutable.split(/[\\/]/).at(-1)))) fail('invalid_pdf_reader');
  return {...config, stationOrigin:origin.origin, dir, profile};
}

export function checkProfile(settings) {
  const profile=settings.profile;
  if (!lstatSync(profile,{throwIfNoEntry:false})?.isDirectory() || realpathSync(profile)!==profile ||
      !lstatSync(join(profile,'Local State'),{throwIfNoEntry:false})?.isFile()) fail('owner_profile_not_initialized');
}

// Keep the credential tied to the locally configured origin. On Windows the
// secret and origin are bound together with CurrentUser DPAPI, never via argv.
function dpapi(action, encoded) {
  const shell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const code = 'Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); '+
    '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::'+action+
    '($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))';
  const result = spawnSync(shell,['-NoProfile','-NonInteractive','-Command',code],{input:encoded,encoding:'utf8',windowsHide:true,timeout:10000});
  if (result.status!==0) fail('credential_protection_unavailable');
  return result.stdout.trim();
}

export function credential(settings, enroll=false) {
  const path = join(settings.dir,'credential.local');
  let fd;
  if (enroll && !lstatSync(path,{throwIfNoEntry:false})) {
    const secret = randomBytes(32).toString('base64url');
    const data = Buffer.from(JSON.stringify({origin:settings.stationOrigin,secret}));
    try {
      const stored=process.platform==='win32' ? dpapi('Protect',data.toString('base64')) : data;
      fd=openSync(path,'wx',0o600);
      writeFileSync(fd,stored);
    } finally {if (fd!=null) closeSync(fd);data.fill(0);}
  }
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if (!stat?.isFile() || stat.nlink!==1 || stat.size>8192 ||
      (process.platform!=='win32' && (stat.mode & 0o077))) fail('credential_unavailable');
  const value=readFileSync(path);
  const blob=process.platform==='win32'?Buffer.from(dpapi('Unprotect',value.toString('utf8')),'base64'):value;
  try {
    const record=JSON.parse(blob.toString('utf8'));
    if (record.origin!==settings.stationOrigin || !/^[A-Za-z0-9_-]{43}$/.test(record.secret)) fail('credential_origin_mismatch');
    return record.secret;
  } finally {value.fill(0);blob.fill(0);}
}

export function validJob(job, settings) {
  if (job?.notebook == null || (!job.notebook.url && !job.notebook.title) ||
      (job.notebook.url!=null && (!notebookId(job.notebook.url) || notebookId(job.notebook.url)!==notebookId(settings.notebookUrl))) ||
      (job.notebook.title!=null && job.notebook.title!==settings.notebookTitle)) fail('notebook_not_configured');
  if (typeof job.question!=='string' || !job.question.trim() || job.question.length>2000 ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(job.question) ||
      typeof job.fileName!=='string' || job.fileName.trim()!==job.fileName || job.fileName.length>255 ||
      !/^[^/\\\u0000-\u001f\u007f]+\.pdf$/iu.test(job.fileName) || !Number.isSafeInteger(job.byteLength) ||
      job.byteLength<=0 || job.byteLength>MAX_PDF || typeof job.pdfBase64!=='string' ||
      job.pdfBase64.length!==4*Math.ceil(job.byteLength/3) || !/^[a-f0-9]{64}$/.test(job.sha256)) fail('invalid_pdf_job');
  const bytes=Buffer.from(job.pdfBase64,'base64');
  if (bytes.length!==job.byteLength || !bytes.subarray(0,1024).includes(Buffer.from('%PDF-')) ||
      !bytes.subarray(-2048).includes(Buffer.from('%%EOF')) || digest(bytes)!==job.sha256) {
    bytes.fill(0);fail('original_digest_unverified');
  }
  return bytes;
}

export function pdfText(bytes, executable='pdftotext') {
  const reader=spawnSync(executable,['-enc','UTF-8','-','-'],{input:bytes,maxBuffer:16*1024*1024,
    timeout:20000,windowsHide:true,encoding:'utf8'});
  const text=reader.status===0 ? reader.stdout?.replace(/\s+/gu,' ').trim() : '';
  if (!text) fail('original_text_unavailable');
  return text;
}

// Reserve before any browser mutation. The marker holds no user data or token.
export function reserve(dir, jobId) {
  const path=join(dir,'job-'+jobId);
  try {closeSync(openSync(path,'wx',0o600));}
  catch(error) {if (error.code==='EEXIST') return false;throw error;}
  return true;
}
