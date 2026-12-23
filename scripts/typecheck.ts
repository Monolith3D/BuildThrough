import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
const result = spawnSync(process.execPath, [tsc, '--project', 'tsconfig.json', '--noEmit', ...process.argv.slice(2)], {stdio: 'inherit'});
process.exitCode = result.status ?? 1;
