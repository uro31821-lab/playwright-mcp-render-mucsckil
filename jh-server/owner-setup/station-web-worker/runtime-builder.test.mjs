import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {extractArchive,verifyArchive} from './build-bundle.mjs';

test('runtime archive verification accepts pinned bytes and rejects altered bytes or missing expected integrity',()=>{
  const bytes=Buffer.from('synthetic archive fixture');
  const sha256=createHash('sha256').update(bytes).digest('hex');
  const integrity='sha512-'+createHash('sha512').update(bytes).digest('base64');
  assert.equal(verifyArchive(bytes,{sha256}),true);
  assert.equal(verifyArchive(bytes,{integrity}),true);
  assert.throws(()=>verifyArchive(Buffer.from('altered'),{sha256}),/RUNTIME_ARCHIVE_HASH_MISMATCH/);
  assert.throws(()=>verifyArchive(bytes,{integrity:integrity.slice(0,10)+'a'.repeat(80)}),/RUNTIME_INTEGRITY_INVALID/);
  assert.throws(()=>verifyArchive(bytes,{}),/RUNTIME_EXPECTED_HASH_REQUIRED/);
});

const makeTar=[
 'import sys,tarfile,io,json',
 'job=json.load(sys.stdin)',
 "with tarfile.open(job['file'],'w:gz') as archive:",
 " for row in job['members']:",
 "  item=tarfile.TarInfo(row['name'])",
 "  if row.get('link'):",
 "   item.type=tarfile.SYMTYPE;item.linkname=row['link'];archive.addfile(item)",
 '  else:',
 "   data=b'synthetic fixture';item.size=len(data);archive.addfile(item,io.BytesIO(data))",
].join('\n');
function fixture(root,members) {
  const file=join(root,'package.tgz');
  const result=spawnSync('python',['-c',makeTar],{input:JSON.stringify({file,members}),encoding:'utf8',shell:false,timeout:10000});
  assert.equal(result.status,0,result.stderr);return file;
}

test('build-host extractor keeps only regular package files inside the selected package root',()=>{
  const root=mkdtempSync(join(tmpdir(),'jh-runtime-builder-'));
  try {
    const file=fixture(root,[{name:'package/lib/browser.js'},{name:'package/LICENSE'}]);
    extractArchive({kind:'npm',archive:file,target:join(root,'runtime')});
    assert.equal(readFileSync(join(root,'runtime/lib/browser.js'),'utf8'),'synthetic fixture');
    assert.equal(readFileSync(join(root,'runtime/LICENSE'),'utf8'),'synthetic fixture');
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('build-host extractor rejects traversal, Windows separators, drive paths, symlinks and case collisions',()=>{
  for(const members of [
    [{name:'package/../escaped.txt'}],
    [{name:'package/lib\\escaped.txt'}],
    [{name:'package/C:/escaped.txt'}],
    [{name:'package/lib.js',link:'../../escaped.txt'}],
    [{name:'package/lib.js'},{name:'package/LIB.js'}],
  ]) {
    const root=mkdtempSync(join(tmpdir(),'jh-runtime-builder-'));
    try {
      const file=fixture(root,members);
      assert.throws(()=>extractArchive({kind:'npm',archive:file,target:join(root,'runtime')}),/RUNTIME_EXTRACTION_FAILED/);
      assert.equal(existsSync(join(root,'escaped.txt')),false);
    }finally{rmSync(root,{recursive:true,force:true});}
  }
});
