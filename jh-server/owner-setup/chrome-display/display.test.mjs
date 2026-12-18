import test from 'node:test';
import assert from 'node:assert/strict';
import {createPermits} from './permit.mjs';
import {TYPE} from './review.mjs';
import {installDisplay,reverseDisplay} from './composition.mjs';
import {readFileSync} from 'node:fs';
function fixture(){
 const command='a'.repeat(32),req={headers:{authorization:'Bearer synthetic'}};
 let t=10;
 const session={sessionId:'test',ownerDigest:'test',trustId:'test',deviceDigest:'test',expiresAt:200000};
 const h={select:()=>1,active56:()=>session,mcpCallerAuthorized56:()=>true,oauthAccessAuthorized56:()=>true,
 life:{current:()=>command,requireCommand:()=>command,blocked:new Set(),durable:true,workflows:new Map()}};
 const p=createPermits(h,()=>t);
 return {h,p,command,session,req,advance:()=>t+=90000};
}
test('one task and one signed job admission per request',()=>{
 const {p,req,command,session}=fixture();
 const a=p.issue(req,command);
 assert.equal(a.phoneApprovalRequired,true);
 assert.equal(p.issue(req,command).ok,false);
 const args={command_id:command,task_digest:a.task_digest};
 assert.equal(p.take(req,args,{...session}),null);
 assert.equal(p.take({headers:{authorization:'Bearer other'}},args,session),null);
 const g=p.take(req,args,session);
 assert.equal(p.take(req,args,session),null);
 assert.equal(g.open(),true);assert.equal(g.open(),false);
 const r={commandId:command,workflowId:'test',device:1};
 const j={...r,type:TYPE,taskDigest:a.task_digest,secureSessionId:'test',targetDeviceId:1};
 assert.equal(g.admit(j,r),true);assert.equal(g.admit(j,r),false);
});
for(const [name,change] of Object.entries({
 expiry:x=>x.advance(),trust:x=>x.session.trustId='changed',owner:x=>x.session.ownerDigest='changed',
 blocked:x=>x.h.life.blocked.add(1),command:x=>x.h.life.current=()=>null,
 revoked:x=>x.h.oauthAccessAuthorized56=()=>false,device:x=>x.h.select=()=>2
}))test(name+' invalidates an outstanding permit',()=>{
 const x=fixture(),{p,req,command,session}=x;
 const g=p.take(req,{command_id:command,task_digest:p.issue(req,command).task_digest},session);
 change(x);assert.equal(g.held(),false);assert.equal(g.open(),false);
});
test('runtime layer is reversible and refuses partial or ambiguous input',async()=>{
 const code=readFileSync(new URL('./composition.mjs',import.meta.url),'utf8');
 const {changes}=await import('data:text/javascript;base64,'+Buffer.from(code+'\nexport {changes};').toString('base64'));
 const src=changes.map(([a])=>a).join('\n');
 const out=installDisplay(src);
 assert.notEqual(out,src);assert.equal(reverseDisplay(out),src);
 assert.throws(()=>installDisplay(src+src));assert.throws(()=>reverseDisplay(out.slice(1)));
 assert.equal(installDisplay('other parent'),'other parent');
});
