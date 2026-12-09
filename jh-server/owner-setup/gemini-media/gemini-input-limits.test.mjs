/** Offline contract tests: real registrar/schema and exact receiver guard;
 * no listener, real store, media provider or paid request is used.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {z} from 'zod';
import {registerGeminiMediaTools} from './gemini-tools.mjs';
import {normalizeMediaRequest} from './gemini-policy.mjs';
import {GEMINI_INLINE_IMAGE_MAX_BYTES as MAX_BYTES, GEMINI_INLINE_IMAGE_MAX_BASE64_CHARS as MAX_BASE64,
  GEMINI_MCP_BODY_MAX_JS_CHARS as BODY_LIMIT, assertGeminiMcpBody, inspectGeminiMcpBody} from './gemini-input-limits.mjs';

const png = size => {const bytes=Buffer.alloc(size, 7); Buffer.from([137,80,78,71,13,10,26,10]).copy(bytes); return bytes;};
const generation = image => ({kind:'generation', requestId:'fixture-request', taskRef:'fixture-task',
  userRequest:'이 사진으로 영상을 만들어줘', prompt:'고요한 바다의 영상',
  image:{mimeType:'image/png', data:image.toString('base64'), assetRef:'fixture:image'}});
const envelope = (name,args,extra={}) => JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/call',
  params:{name, arguments:args, ...extra}});
function definitions() {
  const tools=new Map(); let serviceReads=0;
  registerGeminiMediaTools({z, env:{JH_GEMINI_GENERATION_ENABLED:'1'}, textResult:value=>value,
    registerOAuthTool:(name,config,handler)=>tools.set(name,{...config,handler}),
    getService:()=>{serviceReads++; throw Error('BUSINESS_CALL_FORBIDDEN');}});
  return {tools, serviceReads:()=>serviceReads};
}

const receiver=readFileSync(new URL('../server-integration/server.mjs',import.meta.url),'utf8');
const start=receiver.indexOf('      let b="";for await(const ch of req)');
const end=receiver.indexOf('\n    }\n\n    if(!authorized)',start);
assert(start>0&&end>start,'receiver anchor changed: review the actual body limit');
const guard=receiver.slice(start,end);
async function receive(body) {
  let status, parsed=false;
  const req={async *[Symbol.asyncIterator](){
    // ASCII boundary fixtures; production can chunk at arbitrary byte offsets.
    for(let offset=0;offset<body.length;offset+=65536) yield Buffer.from(body.slice(offset,offset+65536));
  }};
  const res={writeHead(code){status=code; return this;},end(){return this;}};
  await vm.runInNewContext(`(async()=>{let parsedBody;${guard}; markParsed(parsedBody);})()`,
    {req,res,Buffer,markParsed(){parsed=true;}});
  return {status,parsed};
}

test('public preview/submit schema, policy and inline binary ceiling agree',()=>{
  const d=definitions();
  assert.equal(MAX_BYTES,1_048_576); assert.equal(MAX_BASE64,1_398_104);
  const image=png(MAX_BYTES), input=generation(image), before=structuredClone(input);
  for(const name of ['jh_gemini_media_preview','jh_gemini_media_submit']) {
    const entry=d.tools.get(name);
    const args={request:input,...(name.endsWith('submit')?{quoteId:'00000000-0000-4000-8000-000000000001'}:{})};
    assert.equal(z.object(entry.inputSchema).safeParse(args).success,true);
    const oversized={...args,request:{...input,image:{...input.image,data:'A'.repeat(2_097_152)}}};
    assert.equal(z.object(entry.inputSchema).safeParse(oversized).success,false);
    assert.match(entry.description,/1 MiB/);
    assert.equal(assertGeminiMcpBody(envelope(name,args)).fits,true);
  }
  assert.equal(normalizeMediaRequest(input).image.byteLength,MAX_BYTES);
  // Base64 rounds to groups of 3 bytes: +1 byte can have the same encoded length.
  assert.equal(png(MAX_BYTES+1).toString('base64').length,MAX_BASE64);
  assert.throws(()=>normalizeMediaRequest(generation(png(MAX_BYTES+1))),error=>error.code==='IMAGE_INLINE_LIMIT_EXCEEDED');
  assert.deepEqual(input,before); assert.equal(d.serviceReads(),0);
});

test('bounded public request fields at maximum JSON escaping fit the real receiver',async()=>{
  const d=definitions();
  const input={...generation(png(MAX_BYTES)),requestId:'r'.repeat(80),taskRef:'t'.repeat(80),
    userRequest:'\0'.repeat(4000),prompt:'\0'.repeat(8000),sourceUrl:'\0'.repeat(2048),
    startSeconds:Number.MAX_SAFE_INTEGER,endSeconds:Number.MAX_SAFE_INTEGER,resolution:'1080p',
    durationSeconds:15,aspectRatio:'16:9'};
  input.image.assetRef='a'.repeat(256);
  const args={request:input,quoteId:'00000000-0000-4000-8000-000000000001'};
  assert.equal(z.object(d.tools.get('jh_gemini_media_submit').inputSchema).safeParse(args).success,true);
  // Controls are rejected by the business policy. They still represent the
  // public schema's largest JSON escape expansion; this is a transport bound.
  const body=envelope('jh_gemini_media_submit',args,{_meta:{fixture:'m'.repeat(64*1024)}});
  assert(body.length<1_550_000,`bound drift: ${body.length}`);
  assert.equal(assertGeminiMcpBody(body).fits,true);
  assert.deepEqual(await receive(body),{status:undefined,parsed:true});
  assert.equal(d.serviceReads(),0);
});

test('exact body guard boundary includes every envelope character',async()=>{
  const frame=envelope('jh_gemini_media_preview',{request:{fixture:''}});
  for(const offset of [-1,0,1]) {
    const body=frame.replace('"fixture":""','"fixture":"'+'a'.repeat(BODY_LIMIT-frame.length+offset)+'"');
    assert.equal(body.length,BODY_LIMIT+offset);
    assert.equal(inspectGeminiMcpBody(body).fits,offset<=0);
    if(offset>0) assert.throws(()=>assertGeminiMcpBody(body),e=>e.code==='GEMINI_MCP_BODY_TOO_LARGE'&&!e.message.includes('aaaa'));
    const result=await receive(body);
    assert.equal(result.parsed,offset<=0);
    assert.equal(result.status,offset>0?413:undefined);
  }
});

test('JavaScript code units and UTF-8 bytes are reported separately',()=>{
  const body=JSON.stringify({sample:'가😀'}), metrics=inspectGeminiMcpBody(body);
  assert.equal(metrics.jsStringLength,body.length);
  assert.equal(metrics.utf8Bytes,Buffer.byteLength(body));
  assert(metrics.utf8Bytes>metrics.jsStringLength);
  assert.throws(()=>inspectGeminiMcpBody({sample:'not serialized'}),/SERIALIZED_MCP_BODY_REQUIRED/);
});

test('small valid image cannot exempt an oversized id, metadata or command argument',()=>{
  const args={request:generation(png(8))};
  for(const body of [
    JSON.stringify({jsonrpc:'2.0',id:'i'.repeat(BODY_LIMIT),method:'tools/call',params:{name:'jh_gemini_media_preview',arguments:args}}),
    envelope('jh_gemini_media_preview',args,{_meta:{fixture:'m'.repeat(BODY_LIMIT)}}),
    envelope('jh_gemini_media_preview',{...args,command_id:'c'.repeat(BODY_LIMIT)})
  ]) assert.throws(()=>assertGeminiMcpBody(body),e=>e.code==='GEMINI_MCP_BODY_TOO_LARGE');
});
