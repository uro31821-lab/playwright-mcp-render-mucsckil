import {lstatSync,readdirSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {notebookId} from './session.mjs';

// Read only the per-install owner.local.json. Do not enumerate browser profiles,
// show personal configuration, start a worker, or rank builds by folder order.
export function inspectTargets(root, expectedUrl, expectedTitle, expectedOwner) {
  const wanted=notebookId(expectedUrl);
  if (!wanted || !expectedTitle?.trim() || !/^[^\s@]+@[^\s@]+$/.test(expectedOwner??'')) throw Error('invalid_target');
  if (!lstatSync(root).isDirectory()) throw Error('install_root_unavailable');
  const results=[];
  for (const entry of readdirSync(root,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !/^[a-f0-9]{40}$/i.test(entry.name)) continue;
    const path=join(root,entry.name);
    if (!lstatSync(join(path,'worker.mjs'),{throwIfNoEntry:false})?.isFile()) continue;
    let result;
    try {
      const file=join(path,'owner.local.json');
      const stat=lstatSync(file,{throwIfNoEntry:false});
      if (!stat) result='settings_absent';
      else if (!stat.isFile() || stat.size>16384) result='settings_unreadable';
      else {
        const config=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/u,''));
        if (!notebookId(config?.notebookUrl) || typeof config.notebookTitle!=='string' ||
            typeof config.ownerEmail!=='string' || !config.ownerEmail.trim()) result='settings_invalid';
        else {
          const targetMatches=notebookId(config.notebookUrl)===wanted &&
            config.notebookTitle===expectedTitle &&
            config.ownerEmail.trim().toLowerCase()===expectedOwner.trim().toLowerCase();
          result=targetMatches?'target_fields_match':'target_fields_differ';
        }
      }
    } catch {result='settings_unreadable';}
    results.push({installId:entry.name,result});
  }
  const matches=results.filter(x=>x.result==='target_fields_match').length;
  return {results,matches,status:matches===0?'no_matching_settings':matches===1?'one_matching_settings':'multiple_matching_settings'};
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (!process.env.LOCALAPPDATA || process.argv.length!==5) throw Error('invalid_arguments');
    const result=inspectTargets(join(process.env.LOCALAPPDATA,'JH-STATION','notebooklm'),...process.argv.slice(2));
    console.log(JSON.stringify(result));
    if (result.matches!==1) process.exitCode=2;
  } catch {console.error(JSON.stringify({status:'unable_to_inspect'}));process.exitCode=1;}
}
