import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { browserSource } from '../server/browser_build.ts'

export function emittedScript(name: string): string {
  const source = path.resolve(import.meta.dirname, '..', name.replace(/\.js$/, '.ts'))
  return ts.transpileModule(browserSource(ts, fs.readFileSync(source, 'utf8')), {
    fileName: source, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true, removeComments: true },
  }).outputText
}
