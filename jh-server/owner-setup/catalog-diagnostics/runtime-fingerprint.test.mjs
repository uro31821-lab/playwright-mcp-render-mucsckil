import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {runtimeFingerprint} from './runtime-fingerprint.mjs';

function json(file,value) {mkdirSync(path.dirname(file),{recursive:true});writeFileSync(file,JSON.stringify(value));}
function dependency(root,name,version,extra={}) {
  const dir=path.join(root,'node_modules',name);
  json(path.join(dir,'package.json'),{name,version,main:'index.cjs',...extra});
  writeFileSync(path.join(dir,'index.cjs'),"throw Error('DEPENDENCY_MUST_NOT_BE_IMPORTED');\n");
  if(name==='@modelcontextprotocol/sdk') {
    mkdirSync(path.join(dir,'server'),{recursive:true});
    writeFileSync(path.join(dir,'server/mcp.js'),"throw Error('PROVIDER_IMPORT_FORBIDDEN');\n");
  }
}
function fixture(t) {
  const root=mkdtempSync(path.join(tmpdir(),'jh-fingerprint-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const upper=path.join(root,'jh-server'),nested=path.join(upper,'owner-setup');
  const deps={'@modelcontextprotocol/sdk':'1.25.2',zod:'3.25.76'};
  json(path.join(upper,'package.json'),{name:'fixture-upper',dependencies:deps});
  json(path.join(nested,'package.json'),{private:true,dependencies:deps});
  json(path.join(nested,'owner-enrollment/package.json'),{name:'fixture-enrollment',dependencies:{}});
  json(path.join(nested,'package-lock.json'),{lockfileVersion:3,fixture:'lock-v1'});
  dependency(upper,'@modelcontextprotocol/sdk','1.32.2');dependency(upper,'zod','3.25.76');
  dependency(nested,'@modelcontextprotocol/sdk','1.25.2');dependency(nested,'zod','3.25.76');
  return {root,upper,nested};
}

test('resolves the upper and nested package from each real import location without importing it',t=>{
  const {root,nested}=fixture(t);
  const first=runtimeFingerprint({projectRoot:root,includeGraph:true});
  assert.equal(first.locations.find(x=>x.label==='jh_server').sdk.version,'1.32.2');
  for(const item of first.locations.filter(x=>x.label.startsWith('owner_'))) {
    assert.equal(item.sdk.version,'1.25.2');assert.equal(item.zod.version,'3.25.76');
    assert.equal(item.entryExists,false,'resolution of a potential generated location is not a loaded server');
  }
  assert.equal(first.graph.traversalComplete,true);
  assert.equal(first.graph.reproducibleRollback,false);
  assert.equal(first.loadedServerVerified,false);
  assert.equal(first.ownerScopeEsm.comparedProjectRoot,false);
  assert.equal(runtimeFingerprint({projectRoot:root,includeGraph:true}).fingerprintSha256,first.fingerprintSha256);
  const sdk=path.join(nested,'node_modules/@modelcontextprotocol/sdk/package.json');
  json(sdk,{...JSON.parse(readFileSync(sdk)),version:'1.25.3'});
  const changed=runtimeFingerprint({projectRoot:root,includeGraph:true});
  assert.equal(changed.locations.find(x=>x.label==='owner_generated_audio').sdk.version,'1.25.3');
  assert.notEqual(changed.fingerprintSha256,first.fingerprintSha256);
});

test('omits environment values, manifest credentials, dependency URLs, absolute paths and raw errors',t=>{
  const {root,nested}=fixture(t),secret='DO_NOT_LOG_PRIVATE_CREDENTIAL_123';
  const previous=process.env.JH_FINGERPRINT_TEST_SECRET;
  process.env.JH_FINGERPRINT_TEST_SECRET=secret;
  t.after(()=>{if(previous===undefined)delete process.env.JH_FINGERPRINT_TEST_SECRET;else process.env.JH_FINGERPRINT_TEST_SECRET=previous;});
  dependency(nested,'fixture-private','2.0.0',{
    description:secret,resolved:'https://user:'+secret+'@private.invalid/archive',
    scripts:{postinstall:'echo '+secret},homepage:'https://private.invalid/'+secret,
    dependencies:{['https://private.invalid/'+secret]:'file:'+root}
  });
  json(path.join(nested,'package.json'),{dependencies:{'fixture-private':'https://user:'+secret+'@private.invalid/archive'}});
  const output=JSON.stringify(runtimeFingerprint({projectRoot:root,includeGraph:true}));
  for(const forbidden of [secret,'https://','private.invalid','file:',root,'postinstall'])assert.equal(output.includes(forbidden),false,forbidden);
  assert.match(output,/INVALID_PACKAGE_NAME/);
});

test('cycles terminate and unresolved optional dependencies remain explicitly incomplete',t=>{
  const {root,nested}=fixture(t);
  dependency(nested,'cycle-a','1.0.0',{dependencies:{'cycle-b':'1.0.0'},optionalDependencies:{'not-installed':'1.0.0'}});
  dependency(nested,'cycle-b','1.0.0',{dependencies:{'cycle-a':'1.0.0'}});
  json(path.join(nested,'package.json'),{dependencies:{'cycle-a':'1.0.0'}});
  const result=runtimeFingerprint({projectRoot:root,includeGraph:true});
  assert.equal(result.graph.nodes.filter(x=>x.name==='cycle-a').length,1);
  assert.equal(result.graph.nodes.filter(x=>x.name==='cycle-b').length,1);
  assert.equal(result.graph.traversalComplete,false);
  assert(result.graph.issues.some(x=>x.name==='not-installed'&&x.kind==='optional'&&x.code==='PACKAGE_UNRESOLVED'));
  const bounded=runtimeFingerprint({projectRoot:root,includeGraph:true,maxNodes:1});
  assert.equal(bounded.graph.nodes.length,1);
  assert.equal(bounded.graph.traversalComplete,false);
  assert(bounded.graph.issues.some(x=>x.code==='GRAPH_NODE_LIMIT'));
});

test('missing locks and unrequested graph are not reported as a reproducible rollback',t=>{
  const {root}=fixture(t);
  const result=runtimeFingerprint({projectRoot:root});
  assert.deepEqual(result.graph,{collected:false,traversalComplete:false,reproducibleRollback:false,reason:'NOT_REQUESTED'});
  assert.equal(result.locks.find(x=>x.file==='jh-server/package-lock.json').status,'unavailable');
  assert.match(result.locks.find(x=>x.file==='jh-server/owner-setup/package-lock.json').sha256,/^[0-9a-f]{64}$/);
  assert.equal(result.productionEnvironmentVerified,false);
  for(const maxNodes of [0,-1,1.5,4097])assert.throws(()=>runtimeFingerprint({projectRoot:root,maxNodes}),/FINGERPRINT_OPTIONS_INVALID/);
});

test('declared npm aliases retain installed package identity without printing the dependency specification',t=>{
  const {root,nested}=fixture(t);
  const alias=path.join(nested,'node_modules/alias-package');
  json(path.join(alias,'package.json'),{name:'actual-package',version:'1.2.3',main:'index.cjs'});
  writeFileSync(path.join(alias,'index.cjs'),"throw Error('ALIAS_MUST_NOT_BE_IMPORTED');\n");
  json(path.join(nested,'package.json'),{dependencies:{'alias-package':'npm:actual-package@^1.2.3'}});
  const report=runtimeFingerprint({projectRoot:root,includeGraph:true});
  assert.equal(report.graph.traversalComplete,true);
  const installed=report.graph.nodes.find(x=>x.name==='actual-package');
  assert.equal(installed.version,'1.2.3');
  assert(report.graph.edges.some(x=>x.dependency==='alias-package'&&x.to===installed.id));
  assert.equal(JSON.stringify(report).includes('npm:'),false);
});
