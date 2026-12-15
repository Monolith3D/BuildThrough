import { dirname, resolve } from 'node:path';
import ts from 'typescript';

const format: ts.FormatDiagnosticsHost = { getCanonicalFileName: v => v, getCurrentDirectory: () => ts.sys.getCurrentDirectory(), getNewLine: () => ts.sys.newLine };

export function checkOwnedProject(configName: string, label: string, unit: string, extraFiles: readonly string[] = []): number {
  const configPath = ts.findConfigFile(resolve(import.meta.dirname, '..'), f => ts.sys.fileExists(f), configName);
  if (!configPath) {
    console.error(`${label} failed: ${configName} was not found.`);
    return 1;
  }
  const loaded = ts.readConfigFile(configPath, f => ts.sys.readFile(f));
  if (loaded.error) {
    console.error(ts.formatDiagnostic(loaded.error, format));
    return 1;
  }
  const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, dirname(configPath));
  if (parsed.errors.length) {
    console.error(ts.formatDiagnostics(parsed.errors, format));
    return 1;
  }
  const fileNames = [...parsed.fileNames], owned = new Set(fileNames.map(f => resolve(f)));
  for (const f of extraFiles) {
    const abs = resolve(f);
    if (!owned.has(abs)) {
      owned.add(abs);
      fileNames.push(abs);
    }
  }
  if (!owned.size) {
    console.error(`${label} failed: ${configName} names no files.`);
    return 1;
  }
  const diagnostics = ts.getPreEmitDiagnostics(ts.createProgram(fileNames, parsed.options));
  const mine = diagnostics.filter(d => d.file && owned.has(resolve(d.file.fileName)));
  const theirs = diagnostics.length - mine.length;
  if (mine.length) {
    console.error(ts.formatDiagnosticsWithColorAndContext(mine, format));
    console.error(`${label} failed: ${mine.length} error(s) in ${owned.size} ${unit}.`);
    return 1;
  }
  console.log(`${label} passed (${owned.size} ${unit}${theirs ? `; ${theirs} diagnostic(s) in modules they import, owned by tsconfig.json` : ''}).`);
  return 0;
}
