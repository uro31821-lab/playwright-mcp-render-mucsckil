/** Reversible last-layer change; never edit the fixed security baseline. */
const LEGACY_SECURITY_BLOCK = "    // MCP SDK v1 serializes OAuth tool security schemes only inside _meta.\n    // ChatGPT OAuth linking requires the canonical top-level securitySchemes field too.\n    // Patch only tools/list JSON responses and mirror the already-advertised _meta value.\n    const isToolsList56=req.method===\"POST\"&&Array.isArray(parsedBody)?false:(req.method===\"POST\"&&parsedBody?.method===\"tools/list\");\n    if(isToolsList56){\n      const originalEnd56=res.end.bind(res);\n      res.end=function(chunk,encoding,callback){\n        try{\n          const raw56=Buffer.isBuffer(chunk)?chunk.toString(\"utf8\"):String(chunk??\"\");\n          const obj56=JSON.parse(raw56);\n          const tools56=obj56?.result?.tools;\n          if(Array.isArray(tools56)){\n            for(const tool56 of tools56){\n              const schemes56=tool56?._meta?.securitySchemes;\n              if(Array.isArray(schemes56)&&!Array.isArray(tool56.securitySchemes)) tool56.securitySchemes=schemes56;\n            }\n            const out56=JSON.stringify(obj56);\n            try{res.removeHeader(\"content-length\");}catch{}\n            return originalEnd56(out56,encoding,callback);\n          }\n        }catch{}\n        return originalEnd56(chunk,encoding,callback);\n      };\n    }\n\n";
const IMPORT = "import {installCatalogResponse56} from '../catalog-diagnostics/catalog-response.mjs';\n";
const LEGACY_FRAMED_BLOCK = LEGACY_SECURITY_BLOCK.replace('    if(isToolsList56){\n', '    if(isToolsList56){\n      installCatalogFraming(res);\n');
// Retain the parent's existing header framing policy; only the end-body rewrite
// moves to Transport.send. The complete parent bytes are restored on reversal.
const RETAINED_FRAMING = `    if(req.method==="POST"&&!Array.isArray(parsedBody)&&parsedBody?.method==="tools/list"){
      installCatalogFraming(res);
    }

`;
const CREATE = ['    const server=createMcp();', '    const server=createMcp(req);'];
const CLOSE = '    res.on("close",()=>{try{transport.close();server.close();}catch{}});';
const INSTALL = `    if(req.method==="POST"&&!Array.isArray(parsedBody)&&parsedBody?.method==="tools/list"){
      installCatalogResponse56(transport,res,parsedBody.id,{runtimeUrl:import.meta.url});
    }
`;
const count = (source, text) => source.split(text).length - 1;

export function patchCatalogResponse56(source) {
  if (typeof source !== 'string' || count(source, LEGACY_SECURITY_BLOCK) + count(source, LEGACY_FRAMED_BLOCK) !== 1 ||
      count(source, CLOSE) !== 1 || CREATE.reduce((n, part) => n + count(source, part), 0) !== 1 ||
      source.includes('installCatalogResponse56')) throw Error('CATALOG_COMPOSITION_ANCHOR_CHANGED');
  const framed = source.includes(LEGACY_FRAMED_BLOCK);
  return IMPORT + source.replace(framed ? LEGACY_FRAMED_BLOCK : LEGACY_SECURITY_BLOCK, framed ? RETAINED_FRAMING : '')
    .replace(CLOSE, INSTALL + CLOSE);
}

export function reverseCatalogResponse56(source) {
  if (typeof source !== 'string' || !source.startsWith(IMPORT) ||
      count(source, IMPORT) !== 1 || count(source, INSTALL) !== 1 || count(source, RETAINED_FRAMING) > 1 ||
      CREATE.reduce((n, part) => n + count(source, part), 0) !== 1) {
    throw Error('CATALOG_COMPOSITION_REVERSE_ANCHOR_CHANGED');
  }
  const create = CREATE.find(part => source.includes(part));
  const framed = source.includes(RETAINED_FRAMING);
  const original = source.slice(IMPORT.length).replace(INSTALL, '').replace(RETAINED_FRAMING, '')
    .replace(create, (framed ? LEGACY_FRAMED_BLOCK : LEGACY_SECURITY_BLOCK) + create);
  if (patchCatalogResponse56(original) !== source) throw Error('CATALOG_COMPOSITION_REVERSE_SCOPE_CHANGED');
  return original;
}
