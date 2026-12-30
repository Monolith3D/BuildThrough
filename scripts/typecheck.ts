import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pruneBrowserOutputs } from '../server/browser_build.ts';

const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
const result = spawnSync(process.execPath, [tsc, '--project', 'tsconfig.json', ...process.argv.slice(2)], {stdio: 'inherit'});
process.exitCode = result.status ?? 1;
if (result.status === 0 && process.argv.length === 2) pruneBrowserOutputs(process.cwd());
