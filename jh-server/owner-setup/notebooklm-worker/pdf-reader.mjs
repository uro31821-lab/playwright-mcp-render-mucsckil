import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {digest, pdfText} from './local.mjs';

const require=createRequire(import.meta.url);
export const assetHashes=new Map([
  ['pdf.mjs','43c67d941a73a2d65be72c97f5e68d9a7963df53b219cc1c0aa85f2b8bd1c9bd'],
  ['pdf.worker.mjs','08ee175af31a8537ee0ddee910717db78c6751e2016c4ddc3f033d5047ed5aa0'],
]);
const localOrigin='https://local-pdf.invalid';

function readAssets() {
  const files=new Map();
  for (const [name,sha] of assetHashes) {
    let bytes;
    try {bytes=readFileSync(fileURLToPath(new URL('./pdfjs/'+name,import.meta.url)));}
    catch(error) {
      if (error.code!=='ENOENT') throw error;
      try {bytes=readFileSync(require.resolve('pdfjs-dist/build/'+name));}
      catch {throw Error('pdf_reader_unavailable');}
    }
    if (digest(bytes)!==sha) throw Error('pdf_reader_unavailable');
    files.set('/'+name,bytes);
  }
  return files;
}

// All routes are fulfilled from memory or rejected. The reader has no sign-in,
// persistent profile, permitted external resources, or application downloads.
export async function pdfJsText(bytes, browserOptions={}) {
  const files=readAssets();
  const {chromium}=require('playwright');
  const browser=await chromium.launch({headless:true,...browserOptions});
  let timer;
  try {
    const context=await browser.newContext({acceptDownloads:false,serviceWorkers:'block'});
    const page=await context.newPage();
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if (url.origin!==localOrigin || url.search || route.request().method()!=='GET') return route.abort();
      if (url.pathname==='/') return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Local PDF reader</title>'});
      if (url.pathname==='/source.pdf') return route.fulfill({contentType:'application/pdf',body:bytes});
      if (files.has(url.pathname)) return route.fulfill({contentType:'text/javascript',body:files.get(url.pathname)});
      return route.abort();
    });
    await page.goto(localOrigin+'/',{timeout:10000});
    const text=page.evaluate(async()=>{
      const pdfjs=await import('/pdf.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc='/pdf.worker.mjs';
      const data=new Uint8Array(await (await fetch('/source.pdf')).arrayBuffer());
      const task=pdfjs.getDocument({data,isEvalSupported:false,useWasm:false,useSystemFonts:false,disableFontFace:true,
        disableAutoFetch:true,disableStream:true,disableRange:true});
      const doc=await task.promise;
      try {
        const parts=[];
        let size=0;
        for(let i=1;i<=doc.numPages;i++) {
          const page=await doc.getPage(i);
          const {items}=await page.getTextContent();
          for(const item of items) {
            if (typeof item.str!=='string') continue;
            size+=item.str.length+1;
            if (size>16*1024*1024) throw Error('pdf_text_too_large');
            parts.push(item.str);
          }
          page.cleanup();
        }
        return parts.join(' ').replace(/\s+/gu,' ').trim();
      } finally {await doc.destroy();}
    });
    const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('original_text_unavailable')),20000);});
    const result=await Promise.race([text,deadline]);
    if (!result) throw Error('original_text_unavailable');
    return result;
  } finally {clearTimeout(timer);await browser.close();}
}

export function checkPdfReader(settings) {
  const tool=spawnSync(settings.pdfTextExecutable ?? 'pdftotext',['-v'],{timeout:5000,windowsHide:true,encoding:'utf8'});
  if (tool.status === 0) return 'pdftotext';
  readAssets();
  return 'pdfjs';
}

export async function readPdf(bytes,settings) {
  try {return pdfText(bytes,settings.pdfTextExecutable);}
  catch {return pdfJsText(bytes,settings.browserChannel?{channel:settings.browserChannel}:{});}
}
