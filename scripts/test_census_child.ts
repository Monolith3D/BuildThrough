import fs from 'node:fs';
import { registerHooks } from 'node:module';
import type { TestEvent } from 'node:test/reporters';
import v8 from 'node:v8';

export const FAULT_ENV = 'TEST_CENSUS_FAULT', MARK = '\u0001census ';
const planted = process.env[FAULT_ENV];
if (planted !== undefined) {
  const { url: broken = '', source = '' } = JSON.parse(fs.readFileSync(planted, 'utf8')) as { url?: string; source?: string };
  registerHooks({ load: (url, context, next) => url === broken ? { format: url.endsWith('.ts') ? 'module-typescript' : 'module', source, shortCircuit: true } : next(url, context) });
  if (process.env['NODE_V8_COVERAGE']) for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => {
    v8.takeCoverage();
    if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
  });
}

export default async function* reporter(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  for await (const { type, data } of source) {
    if (type === 'test:start') yield `\n${MARK}${JSON.stringify(['start', data.nesting, data.name])}\n`;
    else if (type === 'test:pass' || type === 'test:fail') yield `\n${MARK}${JSON.stringify([type === 'test:fail' ? 'fail' : data.skip || data.todo ? 'skip' : 'pass', data.nesting, data.name, data.details.type ?? 'test'])}\n`;
  }
}
