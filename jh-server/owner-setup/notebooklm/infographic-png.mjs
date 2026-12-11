import {createHash} from 'node:crypto';
import {inflateSync} from 'node:zlib';

// Offline, conservative intake contract for a future NotebookLM download.
// No network, filesystem, queue, provider identity, or delivery authority.
export const PNG_LIMITS=Object.freeze({bytes:16*1024*1024,dimension:4096,pixels:12000000,chunks:256});
const signature=Buffer.from([137,80,78,71,13,10,26,10]);
const table=Uint32Array.from({length:256},(_,i)=>{
  let n=i;for(let k=0;k<8;k++)n=(n&1)?(0xedb88320^(n>>>1)):(n>>>1);return n>>>0;
});
function crc(bytes){
  let n=0xffffffff;for(const b of bytes)n=table[(n^b)&255]^(n>>>8);return (n^0xffffffff)>>>0;
}
const reject=()=>({status:'png_unverified',providerVerified:false,sourceVerified:false,deliveryAuthorized:false});
export function inspectInfographicPng(bytes){
  if(!Buffer.isBuffer(bytes)||bytes.length<45||bytes.length>PNG_LIMITS.bytes||
    !bytes.subarray(0,8).equals(signature))return reject();
  let offset=8,count=0,width=0,height=0,channels=0,ended=false,afterData=false;
  const idat=[],ancillary=new Set();
  try{
    while(offset<bytes.length){
      if(++count>PNG_LIMITS.chunks||offset+12>bytes.length)return reject();
      const length=bytes.readUInt32BE(offset),end=offset+12+length;
      if(end>bytes.length)return reject();
      const type=bytes.toString('ascii',offset+4,offset+8),typeBytes=bytes.subarray(offset+4,offset+8);
      if(!typeBytes.every(b=>(b>=65&&b<=90)||(b>=97&&b<=122))||
         !/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type)||
         crc(bytes.subarray(offset+4,end-4))!==bytes.readUInt32BE(end-4))return reject();
      const data=bytes.subarray(offset+8,end-4);
      if(count===1&&type!=='IHDR')return reject();
      if(type==='IHDR'){
        if(count!==1||length!==13)return reject();
        width=data.readUInt32BE(0);height=data.readUInt32BE(4);
        // Provisional contract: noninterlaced 8-bit RGB/RGBA only. Other
        // legitimate PNG variants remain unverified, not silently converted.
        channels=data[9]===2?3:data[9]===6?4:0;
        if(!width||!height||width>PNG_LIMITS.dimension||height>PNG_LIMITS.dimension||
          width*height>PNG_LIMITS.pixels||data[8]!==8||!channels||
          data[10]!==0||data[11]!==0||data[12]!==0)return reject();
      }else if(type==='IDAT'){
        if(afterData)return reject();
        idat.push(data);
      }else if(type==='IEND'){
        if(length!==0||!idat.length||end!==bytes.length)return reject();
        ended=true;
      }else{
        // No animation, unknown critical chunks, or ancillary compressed data
        // in this first narrowly reviewed format. Provider formats may differ.
        if(!['sRGB','gAMA','cHRM','pHYs'].includes(type))return reject();
        if(idat.length||ancillary.has(type))return reject();
        ancillary.add(type);
        if(type==='sRGB'&&(length!==1||data[0]>3))return reject();
        if(type==='gAMA'&&(length!==4||data.readUInt32BE(0)===0))return reject();
        if(type==='cHRM'&&length!==32)return reject();
        if(type==='pHYs'&&(length!==9||data[8]>1))return reject();
      }
      if(type!=='IDAT'&&idat.length)afterData=true;
      offset=end;
      if(ended)break;
    }
    if(!ended||!channels)return reject();
    const stride=width*channels+1,expected=stride*height,compressed=Buffer.concat(idat);
    const decoded=inflateSync(compressed,{maxOutputLength:expected,info:true});
    if(decoded.engine.bytesWritten!==compressed.length||decoded.buffer.length!==expected)return reject();
    for(let i=0;i<expected;i+=stride)if(decoded.buffer[i]>4)return reject();
    return {status:'png_structure_verified',mimeType:'image/png',byteLength:bytes.length,width,height,
      sha256:createHash('sha256').update(bytes).digest('hex'),providerVerified:false,
      sourceVerified:false,deliveryAuthorized:false};
  }catch{return reject();}
}
