// Reversible final layer, only for the peer + camera owner runtime.
const prefix=`import {createChannel} from '../chrome-display/router.mjs';
import {createPermits} from '../chrome-display/permit.mjs';
`;
const changes=[];
const edit=(from,to)=>changes.push([from,to]);
const prior='jhCameraHost56.classify(job,payload)??jhAudioHost56.classify(job,payload)';
edit('classifyExtension:(job,payload)=>'+prior,'classifyExtension:(job,payload)=>jhDisplayChannel407.classify(job,payload)??'+prior);
edit('command_id:z.string().optional()',"command_id:['life_android_prepare_example_display','life_android_compare_example_display'].includes(name)?config.inputSchema.command_id:z.string().optional()");
const diag="const code=String(e?.message||'command_unconfirmed');";
edit(diag,"if(['life_android_prepare_example_display','life_android_compare_example_display'].includes(name))return textResult({ok:false,code:'EXAMPLE_DISPLAY_UNAVAILABLE',resultVerified:false,automaticReplayAllowed:false});\n          "+diag);
edit('function createMcp(peerRequest){','function createMcp(peerRequest,input63){');
edit('  registerOAuthTool("life_status",{','  permits407.register(z,registerOAuthTool,input63);\n  jhDisplayChannel407.register(z,registerOAuthTool,input63);\n  registerOAuthTool("life_status",{');
edit('    let parsedBody=undefined;','    let parsedBody=undefined, raw63=null;');
edit('try{parsedBody=JSON.parse(b||"{}");}', 'try{parsedBody=JSON.parse(b||"{}");raw63=b;}');
edit('    const server=createMcp(req);','    const server=createMcp(req,{req,res,parsedBody,raw63});');
edit('next.status="in_progress";next.startedAtMs=Date.now();',`
    if(!jhDisplayChannel407.dispatch(next,d,dm,secureHeaderPresent)){res.writeHead(409).end();return;}
    next.status="in_progress";next.startedAtMs=Date.now();
    if(!jhDisplayChannel407.confirm(next)){res.writeHead(409).end();return;}`);
edit('    let body;try{body=JSON.parse(raw.toString("utf8")||"{}");}catch{raw.fill(0);res.writeHead(400).end("invalid json");return;}raw.fill(0);',`
    const dedicated63=jhDisplayChannel407.owns(j);
    if(dedicated63&&!j.secureSessionId){raw.fill(0);jhDisplayChannel407.end(j);res.writeHead(409).end();return;}
    let body;try{body=JSON.parse(raw.toString("utf8")||"{}");}catch{raw.fill(0);if(dedicated63)jhDisplayChannel407.end(j);res.writeHead(400).end("invalid json");return;}
    if(dedicated63 && (!body || Array.isArray(body) || typeof body!=="object" ||
        !Object.hasOwn(body,"result") || Object.keys(body).length!==1 ||
        !body.result || Array.isArray(body.result) || typeof body.result!=="object" ||
        raw.length>=4096 || !raw.equals(Buffer.from(JSON.stringify(body))))){
      raw.fill(0);jhDisplayChannel407.end(j);res.writeHead(400).end("invalid completion");return;
    }
    if(!dedicated63){raw.fill(0);if(body===null){res.writeHead(400).end("invalid json");return;}}`);
edit('    if(!durableReceipt.allowed){','    if(!durableReceipt.allowed){if(dedicated63){raw.fill(0);jhDisplayChannel407.end(j);}');
edit('    j.stage26CompletionDigest56=stage26RawDigest56;',`
    if(dedicated63){
      let ok=false;
      try{ok=jhDisplayChannel407.receipt(j,raw,completeMatch[1]);}finally{raw.fill(0);}
      res.writeHead(ok?200:409,{"content-type":"application/json","cache-control":"no-store"}).end(JSON.stringify({ok}));return;
    }
    j.stage26CompletionDigest56=stage26RawDigest56;`);
// Dedicated jobs get the stricter original deadline. The generic signature and
// all original data, HMAC and completion checks are preserved.

edit('expiresAt=Math.min(a.expiresAt,Date.now()+SECURE56_JOB_MS),pd=payloadDigest56(p);',
  'expiresAt=j.type==="compare_example_display"?Math.min(a.expiresAt,j.createdAtMs+SECURE56_JOB_MS,p.secureInvocationExpiresAt,Date.now()+SECURE56_JOB_MS):Math.min(a.expiresAt,Date.now()+SECURE56_JOB_MS),pd=payloadDigest56(p);');
const tail=`
const displayHost407={jobs,queues,recentJobs,devices,
  catalog:SECURE56_TOOL_CATALOG_DIGEST,life:{
    current:jhCommandVersion56,workflows:jhMcpWorkflows56,durable:jhWorkflowDurable56,requireWorkflow:jhRequireWorkflow56,
    requireCommand:jhRequireCommand56,blocked:jhBlockedCommands56,runtimeDigest:jhWorkflowRuntimeDigest56,
    persist:()=>jhWriteDiscardFile56(jhWorkflowStateFile56,[...jhMcpWorkflows56.values()].map(jhWorkflowSerializable56))},
  active56,sha56,hmac56,eqHex56,payloadDigest56,select:chooseDevice,mcpCallerAuthorized56,oauthAccessAuthorized56,mk,
  discard:j=>durableNativeHooks56?.discardTransient(j),textResult,
  call:async(name,args,fn)=>{const x={...args};delete x.command_id;return fn(x);}};
const permits407=createPermits(displayHost407);
const jhDisplayChannel407=createChannel(displayHost407,jhWorkflowStateDir56,()=>Date.now());
jhDisplayChannel407.install(permits407.take);
`;
function apply(s,from,to){
 if(s.split(from).length!==2)throw Error('DISPLAY_RUNTIME_ANCHOR_CHANGED');
 return s.replace(from,()=>to);
}
export function installDisplay(s){
 if(!s.includes('function createMcp(peerRequest){')||!s.includes(prior))return s;
 if(s.includes(prefix)||s.includes(tail))throw Error('DISPLAY_ALREADY_INSTALLED');
 for(const [a,b] of changes)s=apply(s,a,b);
 return prefix+s+tail;
}
export function reverseDisplay(s){
 if(!s.startsWith(prefix)&&!s.endsWith(tail))return s;
 if(!s.startsWith(prefix)||!s.endsWith(tail))throw Error('DISPLAY_CHANGED');
 let parent=s.slice(prefix.length,-tail.length);
 for(const [a,b] of changes.slice().reverse())parent=apply(parent,b,a);
 if(installDisplay(parent)!==s)throw Error('DISPLAY_REVERSE_FAILURE');
 return parent;
}
