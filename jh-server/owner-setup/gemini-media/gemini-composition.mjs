import {installDisplay,reverseDisplay} from '../chrome-display/composition.mjs';
/** Additive composition AFTER all existing exact-source/security guards.
 * The signed Android catalog, original OAuth registrar and old tools are unchanged.
 */
import {patchCatalogResponse56, reverseCatalogResponse56} from '../catalog-diagnostics/catalog-composition.mjs';
const IMPORT_ANCHOR = "import {registerJHEvidenceSearchTool} from '../evidence/perplexity-search.mjs';\n";
const IMPORT = "import {installGeminiMediaService,registerGeminiMediaTools,geminiMediaRequested} from '../gemini-media/gemini-tools.mjs';\n" +
  "import {installStationStatusHost} from '../station-readonly/host.mjs';\n";
// The existing ordinary-peer parent adds its authenticated request argument.
const MCP_ANCHORS = ['function createMcp(){', 'function createMcp(peerRequest){'];
const EVIDENCE_ANCHOR = '  // Evidence search: server-side OAuth tool only.';
const HTTP_ANCHOR = '  const url=new URL(req.url||"/","http://localhost");\n';
const STATION_ROUTE = '  if(jhStationStatusHandler56 && await jhStationStatusHandler56(req,res))return;\n';
const SLOT = `let jhGeminiMediaService56=null;
let jhStationStatusHandler56=null;
export function installGeminiMediaStore56(resources,stationOwnerConfig){
  if(jhGeminiMediaService56 || jhStationStatusHandler56)throw Error('GEMINI_RUNTIME_ALREADY_INSTALLED');
  if(geminiMediaRequested(process.env))jhGeminiMediaService56=installGeminiMediaService(resources);
  if(stationOwnerConfig){
    jhStationStatusHandler56=installStationStatusHost(stationOwnerConfig,resources.clock,jhGeminiMediaService56);
  }
  return !!(jhGeminiMediaService56 || jhStationStatusHandler56);
}
export async function closeGeminiMedia56(){
  jhStationStatusHandler56?.close();
  await jhGeminiMediaService56?.close();
}
`;
const REGISTRATION = `  // Gemini media: existing owner OAuth only; both features default OFF.
  if(geminiMediaRequested(process.env)) {
    registerGeminiMediaTools({registerOAuthTool,z,textResult,
      getService:()=>jhGeminiMediaService56});
  }
`;
const count = (source, text) => source.split(text).length - 1;
export function patchGeminiMediaRuntime56(source) {
  if (typeof source !== 'string' || [IMPORT_ANCHOR, EVIDENCE_ANCHOR, HTTP_ANCHOR,
    'const registerOAuthTool=(name,config,handler)=>{', 'const SECURE56_TOOL_CATALOG_DIGEST=']
    .some(anchor => count(source, anchor) !== 1) ||
    MCP_ANCHORS.reduce((total, anchor) => total + count(source, anchor), 0) !== 1 ||
    source.includes('jhGeminiMediaService56')) {
    throw Error('GEMINI_COMPOSITION_ANCHOR_CHANGED');
  }
  const mcpAnchor = MCP_ANCHORS.find(anchor => source.includes(anchor));
  const composed = source.replace(IMPORT_ANCHOR, IMPORT_ANCHOR + IMPORT)
    .replace(HTTP_ANCHOR, HTTP_ANCHOR + STATION_ROUTE)
    .replace(mcpAnchor, SLOT + mcpAnchor)
    .replace(EVIDENCE_ANCHOR, REGISTRATION + EVIDENCE_ANCHOR);
  const result = patchCatalogResponse56(composed);
  if (reverseCatalogResponse56(result).replace(IMPORT, '').replace(SLOT, '').replace(STATION_ROUTE, '').replace(REGISTRATION, '') !== source) throw Error('GEMINI_COMPOSITION_SCOPE_CHANGED');
  return installDisplay(add288(result));
}

/** The supplementary layer must reverse to the complete attested parent. */
export function reverseGeminiMediaRuntime56(source) {
  if (typeof source !== 'string' || [IMPORT, SLOT, STATION_ROUTE, REGISTRATION].some(part => count(source, part) !== 1)) {
    throw Error('GEMINI_COMPOSITION_REVERSE_ANCHOR_CHANGED');
  }
  const original = reverseCatalogResponse56(remove288(reverseDisplay(source))).replace(IMPORT, '').replace(SLOT, '').replace(STATION_ROUTE, '').replace(REGISTRATION, '');
  if (patchGeminiMediaRuntime56(original) !== source) throw Error('GEMINI_COMPOSITION_REVERSE_SCOPE_CHANGED');
  return original;
}

const import288="import {wrapNavigation288} from '../gemini-media/navigation288.mjs';\nimport {createIndependent298} from '../gemini-media/navigation298.mjs';\nimport {createWork297} from '../gemini-media/navigation297.mjs';\n";
const registrar288='const registerOAuthTool=(name,config,handler)=>{';
const per297='const bindWork297=createWork297(),bindChat298=createIndependent298();\n  ';
const line288='\n    handler=wrapNavigation288(name,handler);\n    handler=bindWork297(name,handler);\n    handler=bindChat298(name,handler);\n';
function add288(s){
  if(count(s,registrar288)!==1 || s.includes(import288) || s.includes(line288))throw Error('NAV288_ANCHOR');
  return s.replace(IMPORT_ANCHOR,IMPORT_ANCHOR+import288).replace(registrar288,per297+registrar288+line288);
}
function remove288(s){
  const p=s.replace(import288,'').replace(per297+registrar288+line288,registrar288);
  if(add288(p)!==s)throw Error('NAV288_REVERSE');
  return p;
}
