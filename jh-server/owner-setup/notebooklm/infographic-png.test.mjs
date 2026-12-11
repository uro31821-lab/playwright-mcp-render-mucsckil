import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {crc32,deflateSync} from 'node:zlib';
import {inspectInfographicPng,PNG_LIMITS} from './infographic-png.mjs';

test('offline infographic intake verifies a bounded PNG structure, not provider provenance',()=>{
  const sig=Buffer.from([137,80,78,71,13,10,26,10]);
  const chunk=(type,data)=>{
    const header=Buffer.alloc(8);header.writeUInt32BE(data.length);header.write(type,4,'ascii');
    const body=Buffer.concat([header,data]),tail=Buffer.alloc(4);
    tail.writeUInt32BE(crc32(body.subarray(4)));
    return Buffer.concat([body,tail]);
  };
  const make=({width=2,height=1,raw=Buffer.from([0,255,0,0,0,255,0]),extra=[],compressed}={})=>{
    const h=Buffer.alloc(13);h.writeUInt32BE(width);h.writeUInt32BE(height,4);h[8]=8;h[9]=2;
    return Buffer.concat([sig,chunk('IHDR',h),...extra,chunk('IDAT',compressed??deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
  };
  const png=make(),report=inspectInfographicPng(png);
  assert.equal(report.status,'png_structure_verified');
  assert.equal(report.mimeType,'image/png');assert.equal(report.width,2);assert.equal(report.height,1);
  assert.equal(report.byteLength,png.length);assert.equal(report.sha256,createHash('sha256').update(png).digest('hex'));
  assert.equal(report.providerVerified,false);assert.equal(report.sourceVerified,false);
  assert.equal(report.deliveryAuthorized,false);
  const corrupted=Buffer.from(png);corrupted[corrupted.length-1]^=1;
  const zip=deflateSync(Buffer.from([0,255,0,0,0,255,0]));
  for(const input of [null,'not bytes',Buffer.from('<html>sign in</html>'),corrupted,
    png.subarray(0,-1),Buffer.concat([png,Buffer.from([1])]),make({width:4097}),
    make({width:4096,height:4096}),make({raw:Buffer.alloc(6)}),
    make({raw:Buffer.alloc(8)}),make({raw:Buffer.from([5,0,0,0,0,0,0])}),
    make({extra:[chunk('acTL',Buffer.alloc(8))]}),make({extra:[chunk('iCCP',Buffer.alloc(16))]}),
    make({extra:[chunk('sRGB',Buffer.from([0])),chunk('sRGB',Buffer.from([1]))]}),
    make({extra:[chunk('pHYs',Buffer.alloc(9)),chunk('pHYs',Buffer.alloc(9))]}),
    make({compressed:Buffer.concat([zip,Buffer.from([0])])}),
    Buffer.alloc(PNG_LIMITS.bytes+1)]) {
    const denied=inspectInfographicPng(input);
    assert.equal(denied.status,'png_unverified');
    assert.equal(denied.deliveryAuthorized,false);assert.equal(denied.sha256,undefined);
  }
});
