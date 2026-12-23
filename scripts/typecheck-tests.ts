import { parseArgs } from 'node:util';
import { EXTERNAL_OPTIONS, externalTestDirs, externalTestFiles } from './run_js_tests.ts';
import { checkOwnedProject } from './typecheck-project.ts';

const { dirs } = externalTestDirs(parseArgs({ options: EXTERNAL_OPTIONS }).values);
process.exitCode = checkOwnedProject('tsconfig.tests.json', 'Test fixture typecheck', 'test files', externalTestFiles(dirs, ['.test.ts', '.support.ts']));
