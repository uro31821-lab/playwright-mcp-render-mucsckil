/** Private parent supplies both files. stdin carries connector responses only. */
import {fileURLToPath} from 'node:url';
import {isAbsolute} from 'node:path';
import {readFile} from 'node:fs/promises';
import {createRpc} from './chatgpt-task-cli.mjs';
import {sessionConfig,runLedgerSession} from './ledger-session.mjs';

export async function serveSession(rpc,bindings,context) {
  const config=sessionConfig(bindings,context);
  return runLedgerSession({config,
    guardStore:{read:a=>rpc.call('GUARD_READ',a),replace:a=>rpc.call('GUARD_CAS',a)},
    readCurrent:a=>rpc.call('LEDGER_READ',a),replaceCurrent:a=>rpc.call('LEDGER_CAS',a)});
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const rpc=createRpc(process.stdin,process.stdout);
  try {
    const [flag,path,scope,source]=process.argv.slice(2);
    if(flag!=='--bindings'||scope!=='--host-context'||!isAbsolute(path)||!isAbsolute(source))
      throw new Error('HOST_CONTEXT_REQUIRED');
    const load=async p=>JSON.parse(await readFile(p,'utf8'));
    rpc.sendResult(await serveSession(rpc,await load(path),await load(source)));
  } catch {rpc.sendResult({status:'unverified',retryAllowed:false});}
  finally {rpc.close();}
}
