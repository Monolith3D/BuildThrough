import fs from 'node:fs';
import { errorText } from '../server/errors.ts';
import { guideProblems } from '../server/guide_file.ts';
import { takePluginsOption } from '../server/plugins.ts';
import { takeProjectsOption } from '../server/project_files.ts';

function main(args: string[]): number {
  const source = takePluginsOption(takeProjectsOption(args)).find(arg => !arg.startsWith('--')), answer = (envelope: unknown): void => { process.stdout.write(JSON.stringify(envelope) + '\n'); };
  if (!source) {
    process.stderr.write('usage: node scripts/validate_sequence_doc.ts <guide.json|->\n');
    return 2;
  }
  try {
    const problems = guideProblems(JSON.parse(fs.readFileSync(source === '-' ? 0 : source, 'utf8')));
    answer({ ok: true, problems });
    return problems.length ? 1 : 0;
  } catch (error) {
    answer({ ok: false, error: errorText(error) || 'the guide could not be read' });
    return 2;
  }
}

process.exitCode = main(process.argv.slice(2));
