// Run from a reviewed checkout, independently of the installed worker.
// Do not import installed modules, read credentials or launch processes.
import {createHash} from 'node:crypto';
import {lstatSync,readFileSync,realpathSync,readdirSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const pins={
  "worker.mjs": "ce9bfef6306e00818c416684ef3195d7d7e820efe849cbd705f28ea305094b31",
  "local.mjs": "77c1aab4fecaad4701393604ce7bbda2d1d422cb08ff6d09d7ea6e11a0af03da",
  "session.mjs": "cbbb131f3adbee3e11851a5026498168c2207f2369c000a03f62090d79e1754f",
  "pdf-reader.mjs": "969cc6da2f1ff9db350bb64058b2b66c2e432af8b7babf0a46ed739167207dac",
  "drive-handoff.mjs": "951692385e9c9912b8948c1564748e7e9a4292cded862a7ca14888df25908b4e",
  "drive-oauth.mjs": "7ff4a8d8b7e6d055422e5b2862f8f76b48898ccf7c7958241486b5d34df8a4ba",
  "watch-lock.mjs": "33e8caccbe2ef2c56ea6a8b560620c5e028399ab80754bccf0273a28355ade0b",
  "auto-start.mjs": "fc97b780698650c59e325a497c9e5d8447b121538c058e6526925dd342aa6521"
};
function plain(path,dir=false){
  const st=lstatSync(path,{throwIfNoEntry:false});
  if(!st)return false;
  if(st.isSymbolicLink()||realpathSync(path)!==resolve(path)||
    (dir?!st.isDirectory():!st.isFile()||st.nlink!==1))throw Error('layout_unverified');
  return true;
}
const base={readOnly:true,startsNewWork:false,driveClient:'unknown',driveOwnerVerified:false,
  receiverReadyVerified:false,processVerified:false};
export function inspectInstallation(root){
  try{
    if(!root||!isAbsolute(root)||!plain(root,true))return {...base,status:'installation_unavailable'};
    const candidates=readdirSync(root,{withFileTypes:true})
      .filter(e=>e.isDirectory()&&!e.isSymbolicLink()).map(e=>join(root,e.name))
      .filter(d=>plain(d,true)&&plain(join(d,'owner.local.json'))&&plain(join(d,'worker.mjs')));
    if(candidates.length!==1)return {...base,status:candidates.length?'multiple_installations':'installation_unavailable'};
    const dir=candidates[0],missing=[],different=[];
    for(const [name,expected] of Object.entries(pins)){
      const file=join(dir,name);
      if(!plain(file)){missing.push(name);continue;}
      if(lstatSync(file).size>1048576||createHash('sha256').update(readFileSync(file)).digest('hex')!==expected)
        different.push(name);
    }
    return {...base,status:missing.length||different.length?'reviewed_update_required':'reviewed_files_match',
      missing,different,cliSuppliesDrive:missing.length||different.length?null:'enrolled_local_oauth'};
  }catch{return {...base,status:'layout_unverified'};}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const app=process.env.LOCALAPPDATA;
  const report=process.platform==='win32'&&process.argv.length===2&&app&&isAbsolute(app)?
    inspectInstallation(join(app,'JH-STATION','notebooklm')):{...base,status:'unsupported_invocation'};
  console.log(JSON.stringify(report));
  if(report.status!=='reviewed_files_match')process.exitCode=2;
}
