import {readFileSync} from 'node:fs';

export const hostTools=JSON.parse(readFileSync(new URL('./peer-host-tools.json',import.meta.url)));

// Synthetic intermediate generations retain the full known property contracts.
// Dereference before filtering: the recorded schema's references use union indices.
function expand(value,root) {
  if(Array.isArray(value))return value.map(x=>expand(x,root));
  if(value&&typeof value==='object') {
    if(value.$ref) {
      let target=root;
      for(const part of value.$ref.slice(2).split('/'))target=target[part.replace(/~1/g,'/').replace(/~0/g,'~')];
      return expand(target,root);
    }
    return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,expand(v,root)]));
  }
  return value;
}
export function generationTool(fields) {
  const tool=structuredClone(hostTools.current);
  tool.inputSchema=expand(tool.inputSchema,tool.inputSchema);
  const keys=fields.map(field=>field==='documents'?'noticeId':field);
  tool.inputSchema.properties.workInput.anyOf=tool.inputSchema.properties.workInput.anyOf.filter(
    branch=>keys.some(key=>Object.hasOwn(branch.properties,key)));
  return tool;
}
