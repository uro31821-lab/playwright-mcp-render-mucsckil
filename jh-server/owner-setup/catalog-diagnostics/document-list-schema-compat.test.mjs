/** Only synthetic inputs. Real Zod and MCP SDK; no provider, OAuth or device calls. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {z} from 'zod';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {documentListSchema} from '../ordinary-peer/document-list-schema.mjs';
import {workInputSchema} from '../ordinary-peer/role-calculations.mjs';

const previous = z.string().min(1).max(32).regex(/^[^\p{C}\p{Zl}\p{Zp}〔〕]+$/u).nullish();
const current = documentListSchema(z);
const fixture = () => ({
  requirements: [{id: 'R1', document_type: 'sample', subject_ref: 'S1'}],
  documents: [{ref: 'D1'}]
});
const fields = [
  (x,v) => {x.as_of=v;},
  (x,v) => {x.requirements[0].issued_on_or_after=v;},
  (x,v) => {x.documents[0].issued_on=v;},
  (x,v) => {x.documents[0].valid_until=v;}
];
const samples = [undefined, null, '', '2026-12-09', '2024-02-29', '한국어',
  '2026/12/09', 'pCZlP{}', ' '.repeat(32), 'a'.repeat(33),
  '\n', '2026-12-09\n', '\r', '\u0000', '\u007f', '\u0085', '\u200d',
  '\u2028', '\u2029', '\uE000', '\u0378', '\uD800', '〔', '〕',
  '😀', '😀'.repeat(17), 20261209, {}, [], true];

test('all four date fields preserve the old Zod acceptance predicate including Unicode and nullish values', () => {
  for (const set of fields) {
    for (const value of samples) {
      const input=fixture(); set(input,value);
      assert.equal(current.safeParse(input).success, previous.safeParse(value).success,
        'parity for '+JSON.stringify(value));
    }
  }
  assert.equal(current.safeParse({...fixture(), unknown: true}).success,false);
  assert.equal(current.safeParse({...fixture(), requirements: Array(13).fill(fixture().requirements[0])}).success,false);
  assert.equal(current.safeParse({...fixture(), documents: Array(25).fill(fixture().documents[0])}).success,false);
  console.log('date predicate parity: '+(fields.length*samples.length)+' comparisons; strict/size checks preserved');
});

test('real SDK exposes all 20 branches without flag-dependent date patterns, and still enforces the same predicate', async () => {
  const server = new McpServer({name:'synthetic-document-list',version:'1.0.0'});
  const client = new Client({name:'synthetic-catalog-test',version:'1.0.0'},{capabilities:{}});
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let calls=0;
  server.registerTool('fixture_peer', {description:'Synthetic input only',inputSchema:{workInput:workInputSchema}},
    () => {calls++;return {content:[{type:'text',text:'synthetic local validation only'}]};});
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const tools=(await client.listTools()).tools;
    assert.equal(tools.length,1);
    assert.equal(calls,0);
    const wire=tools[0].inputSchema;
    const branches=wire.properties.workInput.anyOf||wire.properties.workInput.oneOf;
    assert.equal(branches.length,20);
    const documentBranch=branches.find(b=>b.properties?.as_of&&b.properties?.requirements);
    assert(documentBranch);
    const resolve = schema => schema.$ref ? schema.$ref.slice(2).split('/').reduce((x,k)=>x[k.replace(/~1/g,'/').replace(/~0/g,'~')],wire) : schema;
    const check = schema => {
      const s=resolve(schema.anyOf?.find(x=>x.type!=='null')??schema);
      assert.equal(s.type,'string');assert.equal(s.minLength,1);assert.equal(s.maxLength,32);
      assert.equal(Object.hasOwn(s,'pattern'),false);
    };
    check(documentBranch.properties.as_of);
    check(documentBranch.properties.requirements.items.properties.issued_on_or_after);
    check(documentBranch.properties.documents.items.properties.issued_on);
    check(documentBranch.properties.documents.items.properties.valid_until);
    const good=fixture(); good.as_of='2026-12-09';
    const result=await client.callTool({name:'fixture_peer',arguments:{workInput:good}});
    assert(!result.isError);assert.equal(calls,1);
    for (const set of fields) {
      const bad=fixture();set(bad,'bad\u0000date');
      let rejected=false;
      try {const result=await client.callTool({name:'fixture_peer',arguments:{workInput:bad}});rejected=result.isError===true;}
      catch (e) {rejected=/invalid|validation|argument/i.test(String(e));}
      assert(rejected,'invalid field must not dispatch');
      assert.equal(calls,1);
    }
    console.log('real SDK: 20 branches, all four date schemas portable; 4 invalid calls blocked before handler');
  } finally {await client.close();await server.close();}
});
