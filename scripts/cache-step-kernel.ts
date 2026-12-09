import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { KERNEL_BASE, KERNEL_VERSION } from '../core/step-assembly/kernel.js';

const VERSION: string = '1.1.0';
const FILES: Record<string, string> = {
  'replicad_single.js': '018e57538fcb773f0124eae60aee4de693d3aae01c55b2b883a874911ab121c3',
  'replicad_single.wasm': '4c9f22e9f3828dca6f3c95405934cdbe624e593c35266f47f392ab337478dbde'
};
const defaultWork = (): string => process.env.STEP_ASSEMBLER_WORK || join(process.env.LOCALAPPDATA || join(homedir(), '.cache'), 'monolith-step-assembler');
function verify(name: string, bytes: Uint8Array): void {
  if (KERNEL_VERSION !== VERSION) throw new Error('Update STEP test kernel pins for runtime ' + KERNEL_VERSION);
  if (createHash('sha256').update(bytes).digest('hex') !== FILES[name])
    throw new Error('STEP kernel content mismatch: ' + name + '. Run node scripts/cache-step-kernel.ts to repair the local cache.');
}

export interface KernelFixture {
  cache: string;
  glue: string;
  wasm: string;
  missing: string[];
}

export function kernelFixture(work: string = defaultWork()): KernelFixture {
  if (KERNEL_VERSION !== VERSION) throw new Error('Update STEP test kernel pins for runtime ' + KERNEL_VERSION);
  const cache = join(work, 'cache'), glue = join(cache, 'replicad_single.js'), wasm = join(cache, 'replicad_single.wasm');
  const missing = Object.keys(FILES).filter(name => !existsSync(join(cache, name)));
  if (!missing.length) for (const name of Object.keys(FILES)) verify(name, readFileSync(join(cache, name)));
  return {cache, glue, wasm, missing};
}

export async function cacheKernel(work: string = defaultWork()): Promise<KernelFixture> {
  if (KERNEL_VERSION !== VERSION) throw new Error('Update STEP test kernel pins for runtime ' + KERNEL_VERSION);
  const cache = join(work, 'cache');
  const files: {name: string; bytes: Buffer}[] = [];
  for (const name of Object.keys(FILES)) {
    const response = await fetch(KERNEL_BASE + name, {signal: AbortSignal.timeout(60000)});
    if (!response.ok) throw new Error('STEP kernel download failed: ' + name + ' HTTP ' + response.status);
    const bytes = Buffer.from(await response.arrayBuffer());
    verify(name, bytes);
    files.push({name, bytes});
  }
  mkdirSync(cache, {recursive: true});
  for (const {name, bytes} of files) {
    const temporary = join(cache, name + '.' + process.pid + '.' + randomUUID() + '.tmp');
    try { writeFileSync(temporary, bytes); renameSync(temporary, join(cache, name)); }
    finally { rmSync(temporary, {force: true}); }
  }
  return kernelFixture(work);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const fixture = await cacheKernel();
  console.log('Verified STEP kernel ' + VERSION + ' at ' + fixture.cache);
}
