import {strict as assert} from 'node:assert';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {inspectTargets} from './inspect-targets.mjs';
const url='https://notebook.google.com/notebook/00112233-4455-4677-8899-aabbccddeeff?authuser=1';
const target={notebookUrl:url,notebookTitle:'New fixture',ownerEmail:'test@example.invalid',otherSetting:'do-not-print'};

function setup(t,configs) {
  const root=mkdtempSync(join(tmpdir(),'jh-test-target-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const paths=[];
  for (const [i,config] of configs.entries()) {
    const dir=join(root,(i+1).toString().repeat(40));mkdirSync(dir);
    writeFileSync(join(dir,'worker.mjs'),'throw Error("do not execute");');
    const loc=join(dir,'owner.local.json');paths.push(loc);
    if(config!==null)writeFileSync(loc,typeof config==='string'?config:'\uFEFF'+JSON.stringify(config));
  }
  return {paths,read:()=>inspectTargets(root,url,target.notebookTitle,target.ownerEmail)};
}
test('two builds, old configured ID and new unconfigured build: select neither',t=>{
  const f=setup(t,[{...target,notebookUrl:url.replace('00112233','10112233')},null]);
  const data=f.read();assert.equal(data.status,'no_matching_settings');
  assert.deepEqual(data.results.map(x=>x.result),['target_fields_differ','settings_absent']);
});
test('one valid target is reported without rewriting or printing private fields',t=>{
  const f=setup(t,[null,target]);const original=readFileSync(f.paths[1]);const result=f.read();
  assert.equal(result.status,'one_matching_settings');assert.deepEqual(readFileSync(f.paths[1]),original);
  const out=JSON.stringify(result);
  for (const x of [url,target.ownerEmail,target.notebookTitle,target.otherSetting])assert.ok(!out.includes(x));
});
test('multiple matches never select an active build',t=>{
  assert.equal(setup(t,[target,target]).read().status,'multiple_matching_settings');
});
test('invalid JSON, wrong owner and wrong title provide no matches',t=>{
  const f=setup(t,['{',{...target,ownerEmail:'other@example.invalid'},{...target,notebookTitle:'Old'}]);
  const r=f.read();assert.equal(r.matches,0);
  assert.deepEqual(r.results.map(x=>x.result),['settings_unreadable','target_fields_differ','target_fields_differ']);
});
