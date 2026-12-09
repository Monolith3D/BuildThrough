import { checkOwnedProject } from './typecheck-project.ts';

process.exitCode = checkOwnedProject('tsconfig.node.json', 'Node typecheck', 'entry points');
