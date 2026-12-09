import { dirname } from 'node:path';
import { resolve } from 'node:path';
import ts from 'typescript';

const format: ts.FormatDiagnosticsHost = {
  getCanonicalFileName: value => value,
  getCurrentDirectory: () => ts.sys.getCurrentDirectory(),
  getNewLine: () => ts.sys.newLine,
};

export function checkOwnedProject(configName: string, label: string, unit: string, extraFiles: readonly string[] = []): number {
  const root = resolve(import.meta.dirname, '..');
  const configPath = ts.findConfigFile(root, fileName => ts.sys.fileExists(fileName), configName);
  if (!configPath) {
    console.error(`${label} failed: ${configName} was not found.`);
    return 1;
  }
  const loaded = ts.readConfigFile(configPath, fileName => ts.sys.readFile(fileName));
  if (loaded.error) {
    console.error(ts.formatDiagnostic(loaded.error, format));
    return 1;
  }
  const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, dirname(configPath));
  if (parsed.errors.length) {
    console.error(ts.formatDiagnostics(parsed.errors, format));
    return 1;
  }
  const fileNames = [...parsed.fileNames];
  const owned = new Set(fileNames.map(file => resolve(file)));
  for (const file of extraFiles) {
    const abs = resolve(file);
    if (!owned.has(abs)) {
      owned.add(abs);
      fileNames.push(abs);
    }
  }
  if (!owned.size) {
    console.error(`${label} failed: ${configName} names no files.`);
    return 1;
  }
  const program = ts.createProgram(fileNames, parsed.options);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  const mine = diagnostics.filter(d => d.file && owned.has(resolve(d.file.fileName)));
  const theirs = diagnostics.length - mine.length;
  if (mine.length) {
    console.error(ts.formatDiagnosticsWithColorAndContext(mine, format));
    console.error(`${label} failed: ${mine.length} error(s) in ${owned.size} ${unit}.`);
    return 1;
  }
  console.log(`${label} passed (${owned.size} ${unit}`
    + (theirs ? `; ${theirs} diagnostic(s) in modules they import, owned by tsconfig.json` : '') + ').');
  return 0;
}
