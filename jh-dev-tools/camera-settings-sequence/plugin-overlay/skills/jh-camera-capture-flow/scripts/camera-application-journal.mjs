/** Minimal command evidence beside the existing account's goal versions. No images or chat text. */
import {mkdirSync,openSync,writeFileSync,readFileSync,fsyncSync,closeSync,linkSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {digest,requireThat} from './reference-goal.mjs';

function syncDirectory(path) {
  if (process.platform==='win32') return;
  const fd=openSync(path,'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

export class ApplicationJournal {
  constructor(directory,key) {
    requireThat(typeof directory==='string' && directory.trim(),'PRIVATE_GOAL_DIRECTORY_REQUIRED');
    this.root=join(directory,'.camera-commands',digest(key));
  }
  pending() {
    for(let i=2;i>=0;i--) {
      try {
        return JSON.parse(readFileSync(join(this.root,i+'.json'),'utf8'));
      } catch(error) { if(error.code!=='ENOENT') throw error; }
    }
    return null;
  }
  // Claim BEFORE calling Secure56. A crash at any later point can only trigger a status read.
  reserve(index,record) {
    requireThat(Number.isInteger(index) && index>=0 && index<3,'CAMERA_TRANSITION_LIMIT');
    mkdirSync(this.root,{recursive:true,mode:0o700});
    const temporary=join(this.root,'.pending-'+randomUUID());
    const fd=openSync(temporary,'wx',0o600);
    try {
      try {writeFileSync(fd,JSON.stringify(record)+'\n');fsyncSync(fd);} finally {closeSync(fd);}
      try {linkSync(temporary,join(this.root,index+'.json'));}
      catch(error) {if(error.code==='EEXIST') return false;throw error;}
      syncDirectory(this.root);
      return true;
    } finally {unlinkSync(temporary);}
  }
}

export function nativeExpectation(goal) {
  return {kind:'goal',id:goal.id,frameId:goal.frameId,sessionId:goal.sessionId,expiresAt:goal.expiresAt,
    zoom:goal.zoom,mode:goal.mode,style:goal.style,target:goal.target,presetId:goal.presetId,movementDigest:digest(goal.movementLines)};
}

// Frame acquisition itself can clear a native goal. Serialize before the very first frame, across workers.
export async function withDeviceWriter(directory,deviceId,run) {
  const root=join(directory,'.camera-commands','.locks');
  mkdirSync(root,{recursive:true,mode:0o700});
  const helper=fileURLToPath(new URL('./camera-writer-lock.py',import.meta.url));
  const child=spawn(process.platform==='win32'?'python':'python3',[helper,join(root,digest(deviceId))],
    {stdio:['pipe','pipe','ignore']});
  const closed=new Promise(resolve=>{
    child.once('error',()=>resolve(false));
    child.once('close',code=>resolve(code===0));
  });
  child.stdin.on('error',()=>{});
  const reader=createInterface({input:child.stdout});
  try {
    const signal=await reader[Symbol.asyncIterator]().next();
    requireThat(!signal.done && signal.value==='READY',
      signal.value==='BUSY'?'CAMERA_REQUEST_IN_PROGRESS':'DEVICE_WRITER_UNAVAILABLE');
    return await run();
  } finally {child.stdin.end();reader.close();await closed;}
}
