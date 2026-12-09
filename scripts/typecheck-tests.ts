import { externalTestDirs, externalTestFiles, parseExternalArgs } from './run_js_tests.ts';
import { checkOwnedProject } from './typecheck-project.ts';

const parsed = parseExternalArgs(process.argv.slice(2));
if (parsed.rest.length) {
  console.error('Usage: node scripts/typecheck-tests.ts [--projects DIR]... [--tests DIR]... [--site PROFILE]');
  process.exitCode = 2;
} else {
  const { dirs } = externalTestDirs(parsed);
  const extra = externalTestFiles(dirs, ['.test.ts', '.support.ts']);
  process.exitCode = checkOwnedProject('tsconfig.tests.json', 'Test fixture typecheck', 'test files', extra);
}
