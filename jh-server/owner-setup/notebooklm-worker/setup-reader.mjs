import {existsSync,lstatSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {digest} from './local.mjs';
import {assetHashes} from './pdf-reader.mjs';

const licenseSha='0d542e0c8804e39aa7f37eb00da5a762149dc682d7829451287e11b938e94594';

export function setupReader(npmPackage, destination=join(dirname(fileURLToPath(import.meta.url)),'pdfjs')) {
  if (!isAbsolute(npmPackage) || !lstatSync(npmPackage).isDirectory()) throw Error('invalid_package_directory');
  const metadata=JSON.parse(readFileSync(join(npmPackage,'package.json'),'utf8'));
  if (metadata.name!=='pdfjs-dist' || metadata.version!=='5.6.205') throw Error('unexpected_package');
  const sources=[...assetHashes].map(([name,sha])=>[join('build',name),sha]);
  sources.push(['LICENSE',licenseSha]);
  const existing=existsSync(destination);
  if (existing && !lstatSync(destination).isDirectory()) throw Error('invalid_destination');
  const tmp=existing ? null : mkdtempSync(join(dirname(destination),'pdfjs-install-'));
  try {
    for (const [relative,hash] of sources) {
      const original=join(npmPackage,relative);
      if (!lstatSync(original).isFile()) throw Error('invalid_package_file');
      const bytes=readFileSync(original);
      if (digest(bytes)!==hash) throw Error('reader_digest_mismatch');
      const name=basename(relative);
      if (existing) {
        const stored=join(destination,name);
        if (!lstatSync(stored).isFile() || digest(readFileSync(stored))!==hash) throw Error('installed_reader_mismatch');
      } else writeFileSync(join(tmp,name),bytes,{flag:'wx',mode:0o600});
    }
    if (!existing) renameSync(tmp,destination);
    return {status:'reader_verified',version:'5.6.205'};
  } finally {if (tmp) rmSync(tmp,{recursive:true,force:true});}
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {if (process.argv.length!==3) throw Error();console.log(JSON.stringify(setupReader(process.argv[2])));}
  catch {console.error(JSON.stringify({status:'reader_install_unverified'}));process.exitCode=1;}
}
