import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { KERNEL_BASE, KERNEL_VERSION } from '../core/step-assembly/kernel.ts';

const VERSION: string = '1.1.0';
const FILES: Record<string, string> = {
  'replicad_single.js': '018e57538fcb773f0124eae60aee4de693d3aae01c55b2b883a874911ab121c3',
  'replicad_single.wasm': '4c9f22e9f3828dca6f3c95405934cdbe624e593c35266f47f392ab337478dbde',
};
const defaultWork = (): string => process.env.STEP_ASSEMBLER_WORK || join(process.env.LOCALAPPDATA || join(homedir(), '.cache'), 'monolith-step-assembler');
const assertVersion = (): void => {
  if (KERNEL_VERSION !== VERSION) throw new Error('Update STEP test kernel pins for runtime ' + KERNEL_VERSION);
};
function verify(name: string, bytes: Uint8Array): void {
  assertVersion();
  if (createHash('sha256').update(bytes).digest('hex') !== FILES[name]) throw new Error('STEP kernel content mismatch: ' + name + '. Run node scripts/cache-step-kernel.ts to repair the local cache.');
}

export interface KernelFixture {
  cache: string;
  glue: string;
  wasm: string;
  missing: string[]
}

export function kernelFixture(work: string = defaultWork()): KernelFixture {
  assertVersion();
  const cache = join(work, 'cache');
  const missing = Object.keys(FILES).filter(n => !existsSync(join(cache, n)));
  if (!missing.length) for (const n of Object.keys(FILES)) verify(n, readFileSync(join(cache, n)));
  return { cache, glue: join(cache, 'replicad_single.js'), wasm: join(cache, 'replicad_single.wasm'), missing };
}

export async function cacheKernel(work: string = defaultWork()): Promise<KernelFixture> {
  assertVersion();
  const cache = join(work, 'cache'), files: { name: string; bytes: Buffer }[] = [];
  for (const name of Object.keys(FILES)) {
    const res = await fetch(KERNEL_BASE + name, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error('STEP kernel download failed: ' + name + ' HTTP ' + res.status);
    const bytes = Buffer.from(await res.arrayBuffer());
    verify(name, bytes);
    files.push({ name, bytes });
  }
  mkdirSync(cache, { recursive: true });
  for (const { name, bytes } of files) {
    const tmp = join(cache, `${name}.${process.pid}.${randomUUID()}.tmp`);
    try {
      writeFileSync(tmp, bytes);
      renameSync(tmp, join(cache, name));
    } finally {
      rmSync(tmp, { force: true });
    }
  }
  return kernelFixture(work);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) console.log('Verified STEP kernel ' + VERSION + ' at ' + (await cacheKernel()).cache);
