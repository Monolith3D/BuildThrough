import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { refresh } from '../../server/browser_build.ts';
import { STEP_KERNEL_TEST } from '../affected.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const REQUIRE_KERNEL = '--require-step-kernel';

async function main(argv: string[]): Promise<number> {
  const flags = argv.filter(a => a.startsWith('--'));
  const files = argv.filter(a => !a.startsWith('--'));
  if (!files.length) {
    process.stderr.write('Usage: node scripts/ci/run-tests.ts [--full] [--require-step-kernel] [--jobs=N] <test file>...\n');
    return 2;
  }
  if (flags.includes(REQUIRE_KERNEL)) {
    const broken = Object.entries(refresh(ROOT).failed);
    for (const [src, diag] of broken) process.stderr.write(`FAILED browser build: ${src} does not compile\n${diag}\n`);
    if (broken.length) return 1;
    const { cacheKernel, kernelFixture } = await import('../cache-step-kernel.ts');
    console.log(`STEP kernel: ${(kernelFixture().missing.length ? await cacheKernel() : kernelFixture()).cache}`);
  }
  const holder = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-ci-tests-'));
  try {
    const list = path.join(holder, 'files.txt');
    fs.writeFileSync(list, files.join('\n') + '\n', 'utf8');
    const runner = flags.filter(f => f !== REQUIRE_KERNEL || files.includes(STEP_KERNEL_TEST));
    return spawnSync(process.execPath, ['scripts/run_js_tests.ts', ...runner, '--files-from', list], { cwd: ROOT, stdio: 'inherit', windowsHide: true }).status ?? 1;
  } finally { fs.rmSync(holder, { recursive: true, force: true, maxRetries: 5 }); }
}

process.exitCode = await main(process.argv.slice(2));
