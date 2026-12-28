/** Local subprocess only. Cloud credentials and document egress are deliberately unsupported. */
// PYTHONUTF8: model files are UTF-8, and Windows Python otherwise reads them in its legacy code page. SYSTEMROOT: Windows Python needs it to start.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, rm, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { privateConfigFile } from './providerSecurity.js';
import { decode } from './documents.js';
import { ocrOutput, OcrUnavailable, type OcrEngine } from './ocr.js';
const exec = promisify(execFile);
export const localOcrConfig = z.object({ engine: z.literal('PADDLE_LOCAL'), python: z.string().refine(isAbsolute), languages: z.record(z.string().regex(/^[a-z]{2,8}$/), z.object({ detection: z.string().refine(isAbsolute), recognition: z.string().refine(isAbsolute) }).strict()), countries: z.record(z.string().regex(/^[A-Z]{2}$/), z.string().regex(/^[a-z]{2,8}$/)) }).strict();
let running = 0;
export function localOcrEngine(configFile = process.env.ONBOARDING_OCR_CONFIG_FILE): OcrEngine {
 return { async extract(mime, bytes, country) {
  if (!configFile) throw new OcrUnavailable('ocr_not_configured');
  if (running >= 1) throw new OcrUnavailable('ocr_busy'); // fail closed rather than queue unbounded CPU/memory work
  running++;
  let dir: string | undefined;
  try {
   const c = localOcrConfig.parse(await privateConfigFile(configFile)); const language = c.countries[country]; const model = language ? c.languages[language] : undefined;
   if (!model || !language) throw new OcrUnavailable('unsupported_country_language');
   const python = await lstat(c.python); if (!python.isFile() && !python.isSymbolicLink()) return undefined;
   decode(mime,bytes.toString('base64'));
   dir = await mkdtemp(join(tmpdir(),'zoiko-ocr-')); const input = join(dir, mime === 'application/pdf' ? 'input.pdf' : mime === 'image/png' ? 'input.png' : 'input.jpg');
   await writeFile(input,bytes,{mode:0o600});
   await writeFile(join(dir,'request.json'),JSON.stringify({input,output:join(dir,'result.json'),language,...model}),{mode:0o600});
   await exec(c.python,[fileURLToPath(new URL('../../scripts/ocr/paddle_worker.py',import.meta.url)),join(dir,'request.json')],{timeout:45000,killSignal:'SIGKILL',maxBuffer:65536,env:{PATH:process.env.PATH,HOME:dir,TMPDIR:dir,PYTHONUTF8:'1',...(process.platform==='win32'&&process.env.SYSTEMROOT?{SYSTEMROOT:process.env.SYSTEMROOT}:{}),PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK:'True',OMP_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1'},windowsHide:true});
   const stat = await lstat(join(dir,'result.json')); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2097152) return undefined;
   const result = ocrOutput.parse(JSON.parse(await readFile(join(dir,'result.json'),'utf8')));
   return result.language === language ? result : undefined;
  } catch (error) { if (error instanceof OcrUnavailable) throw error; return undefined; } // never log subprocess stderr or OCR text (may contain protected identifiers)
  finally { if (dir) await rm(dir,{recursive:true,force:true}); running--; }
 } };
}
