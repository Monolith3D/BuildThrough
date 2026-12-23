import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { STEP_KERNEL_TEST } from '../affected.ts';

const KERNEL = '--require-step-kernel', argv = process.argv.slice(2);
if (!argv.some(arg => !arg.startsWith('--'))) {
  process.stderr.write('Usage: node scripts/ci/run-tests.ts [--full] [--require-step-kernel] [--jobs=N] <test file>...\n');
  process.exit(2);
}
if (argv.includes(KERNEL)) {
  const { cacheKernel, kernelFixture } = await import('../cache-step-kernel.ts');
  console.log(`STEP kernel: ${(kernelFixture().missing.length ? await cacheKernel() : kernelFixture()).cache}`);
}
const args = argv.filter(arg => arg !== KERNEL || argv.includes(STEP_KERNEL_TEST));
process.exitCode = spawnSync(process.execPath, ['scripts/run_js_tests.ts', ...args], { cwd: path.resolve(import.meta.dirname, '..', '..'), stdio: 'inherit', windowsHide: true }).status ?? 1;
