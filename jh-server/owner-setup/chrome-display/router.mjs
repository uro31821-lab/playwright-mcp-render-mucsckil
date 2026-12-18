import {isDeepStrictEqual as same} from 'node:util';
import {attach} from './host.mjs';
import {TYPE,TOOL} from './review.mjs';
const no=Object.freeze({ok:false,code:'EXAMPLE_DISPLAY_UNAVAILABLE',resultVerified:false,automaticReplayAllowed:false});
const deny=Object.freeze({kind:'DENY',code:'EXAMPLE_SCOPE_UNAVAILABLE'});
const mark=x=>x?.type===TYPE||x?.mcpToolName===TOOL||x?.operation==='COMPARE_EXAMPLE_DISPLAY'||Object.hasOwn(x??{},'exampleExtension');
function trustedTag(j,id){
  const d=Object.getOwnPropertyDescriptor(j,'trustBindingId');
  return !!d && 'value' in d && d.enumerable===false && d.configurable===false && d.writable===true &&
    typeof id==='string' && d.value===id;
}
export function createChannel(h,root,now){
  let issuing=null,source=null;
  const heldById=new Map(),heldByJob=new WeakMap(),runs=new Set();
  const owns=j=>heldByJob.has(j)||heldById.has(j?.id)||mark(j);
  const find=j=>heldByJob.get(j);
  const end=j=>find(j)?.gate.stop();
  function classify(j,p){
    if(!mark(j)&&!mark(p))return null; // Existing policies decide all other work.
    const x=issuing;
    if(!x||x.job||x.closed||!runs.has(x)||j.type!==TYPE||j.mcpToolName!==TOOL||
       j.targetDeviceId!==x.device||p.commandId!==x.args.command_id||p.taskDigest!==x.args.task_digest||
       heldById.has(j.id)||!same(p,x.payload)||!trustedTag(j,x.trust))return deny;
    x.job=j;x.id=j.id;heldById.set(j.id,x);heldByJob.set(j,x);
    // This tentative classification alone never dispatches. The complete policy,
    // signed job and durable reservation must pass synchronously before publication.
    return {kind:'READ'};
  }
  function dispatch(j,d,meta,present){
    if(!owns(j))return true;
    const x=find(j);
    if(!x||!x.ready||x.closed||heldById.get(j.id)!==x||!trustedTag(j,x.trust)) {end(j);return false;}
    return x.gate.hooks.dispatch(j,d,meta,present);
  }
  function confirm(j){
    if(!owns(j))return true;
    const x=find(j);
    if(!x||!trustedTag(j,x.trust)||x.id!==j.id){end(j);return false;}
    return x.gate.hooks.confirm(j);
  }
  function receipt(j,raw,id){
    const x=find(j);
    if(!x?.ready||x.id!==id||heldById.get(id)!==x||!trustedTag(j,x.trust)){end(j);return false;}
    return x.gate.hooks.authenticated(j,raw,id)&&!x.cleanupFailed;
  }
  function clean(x){
    if(x.closed)return;
    x.closed=true;runs.delete(x);clearTimeout(x.timer);clearInterval(x.tick);
    x.res.off('close',x.cancel);
    if(x.job){
      try{h.discard(x.job);}catch{x.cleanupFailed=true;}
      heldByJob.delete(x.job);
      if(heldById.get(x.id)===x)heldById.delete(x.id);
      if(h.jobs.get(x.id)===x.job)h.jobs.delete(x.id);
      for(const [k,v] of h.recentJobs)if(v.v===x.job)h.recentJobs.delete(k);
      for(const [k,q] of h.queues)if(q.includes(x.id))h.queues.set(k,q.filter(id=>id!==x.id));
    }
    x.resolve();
  }
  function sweep(){
    for(const x of [...runs]){
      try{
        if(!x.live()||x.grant.held()!==true||x.args.command_id!==h.life.current(x.device)||
           x.session!==h.active56(x.device)||x.session.trustId!==x.trust || (x.job&&!trustedTag(x.job,x.trust)))
          x.gate.stop();
        else x.gate.expire();
      }catch{x.gate.stop();}
    }
  }
  function original(input,stripped){
    const b=input?.parsedBody;
    if(!b||Array.isArray(b)||b.method!=='tools/call'||b.params?.name!==TOOL||!Object.hasOwn(b,'id')||
      !['string','number'].includes(typeof b.id)||input.raw63?.length>16384)return null;
    // Keep the original pre-SDK shape. For this route require unambiguous JSON.
    // Whitespace outside quoted fields is harmless. Duplicate keys or inconsistent encodings are refused.
    if(input.raw63.replace(/"(?:[^"\\]|\\.)*"|\s+/gu,s=>s.startsWith('"')?s:'')!==JSON.stringify(b))return null;
    const a=b.params.arguments;
    if(!a || !same(a,{command_id:a.command_id,task_digest:a.task_digest})||
       !same(stripped,{task_digest:a.task_digest})|| !/^[0-9a-f]{32}$/.test(a.command_id)||
       !/^[0-9a-f]{64}$/.test(a.task_digest))return null;
    return Object.freeze({...a});
  }
  async function handle(input,stripped,extra){
    let x;
    try{
      const args=original(input,stripped);
      const valid=()=>h.mcpCallerAuthorized56(input.req)===true &&
        h.oauthAccessAuthorized56(String(input.req.headers.authorization??'').slice(7))===true;
      if(!args||!source||!valid()||runs.size>=8)return no;
      const device=h.select(null),session=h.active56(device);
      if(!session||h.life.current(device)!==args.command_id)return no;
      const live=()=>!input.res.destroyed&&!input.res.writableEnded&&!extra?.signal?.aborted&&
        !input.req.aborted&&valid();
      if(!live())return no;
      const grant=source(input.req,args,session);
      if(!grant)return no;
      const done=Promise.withResolvers();
      x={device,session,trust:session.trustId,args,grant,live,res:input.res,resolve:done.resolve,ready:false,closed:false};
      const local={...h,mk(type,p,d){
        if(issuing||x.closed||type!==TYPE||d!==device)throw Error('SCOPE');
        x.payload=p;issuing=x;
        try{return h.mk(type,p,d);}finally{issuing=null;}
      }};
      x.gate=attach(local,root,now,{
        held:(a,s)=>a===args&&s===session&&live()&&grant.held()===true,
        open:(a,s)=>a===args&&s.device===device&&grant.open()===true,
        admit:(j,r)=>x.job===j&&trustedTag(j,x.trust)&&grant.admit(j,r)===true,
        closed:()=>clean(x)
      });
      x.cancel=()=>x.gate.stop();
      runs.add(x);x.res.once('close',x.cancel);
      if(!(await x.gate.start(input.req,args))||x.closed||!x.job||!live())return no;
      x.ready=true;x.timer=setTimeout(x.cancel,45000);x.tick=setInterval(sweep,35);
      await done.promise;
      return x.cleanupFailed?no:x.gate.read();
    }catch{return no;}
    finally{if(x){x.gate?.stop();clean(x);}}
  }
  function register(z,registerOAuthTool,input){
    registerOAuthTool(TOOL,{title:'Compare example.com in the right Chrome toolbar',
      description:'Use only the digest from life_android_prepare_example_display for this command. The phone requires local approval. Only compares the displayed host. No navigation or automatic replay.',
      inputSchema:{task_digest:z.string().regex(/^[a-f0-9]{64}$/),command_id:z.string().regex(/^[a-f0-9]{32}$/)},
      annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},
      async(stripped,extra)=>h.textResult(await handle(input,stripped,extra)));
  }
  return Object.freeze({register,classify,dispatch,confirm,receipt,owns,end,sweep,
    install(f){if(source||typeof f!=='function')throw Error('duplicate source');source=f;},
    counts:()=>[heldById.size,runs.size]});
}
