// Run from a reviewed checkout, independently of the installed worker.
// Do not import installed modules, read credentials or launch processes.
import {createHash} from 'node:crypto';
import {lstatSync,readFileSync,realpathSync,readdirSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const pins={
  "worker.mjs": "a010f71b4ae066a4192b3e0463456c11d86074ae8b1c842b23c3443435929ff2",
  "local.mjs": "77c1aab4fecaad4701393604ce7bbda2d1d422cb08ff6d09d7ea6e11a0af03da",
  "session.mjs": "5948bc8733d4c9ed61f296ab4c98b06118afdfa0a93db38c8080d9a6afde4e18",
  "pdf-reader.mjs": "969cc6da2f1ff9db350bb64058b2b66c2e432af8b7babf0a46ed739167207dac",
  "drive-handoff.mjs": "3034aeeef2b542d8c14fd9f9ea1e4672f2ca1c8eb87981bbd3f9f13850175914",
  "drive-oauth.mjs": "166dfeb6b7ead17d563a7260b96f5da3393da290ac1853e17b820376ee597adc",
  "watch-lock.mjs": "33e8caccbe2ef2c56ea6a8b560620c5e028399ab80754bccf0273a28355ade0b",
  "account-resolver.mjs": "632c56f31fa65c3c040133e9731259d70f34001ac85805675118e25590cc1585",
  "notebook-reuse.mjs": "0004af8caea1f099ea3ef8cf9f505606f0776ad67a79fdf983fdc4d28f0dd59c",
  "auto-start.mjs": "ac2ba6d1910738b81cc0b579dd67ad68d9bb0ac2e639e7ffee8577573a769f0b"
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
