#!/usr/bin/env node
import fs from 'node:fs';
import { computeRuntimeClosure, type ClosureInput } from '../pipeline/builder_runtime_closure.ts';
import { errorText } from '../server/errors.ts';

try {
  const input = JSON.parse(fs.readFileSync(0, 'utf8')) as ClosureInput;
  process.stdout.write(JSON.stringify(computeRuntimeClosure(input)));
} catch (error) {
  process.stderr.write(errorText(error) + '\n');
  process.exitCode = 1;
}
