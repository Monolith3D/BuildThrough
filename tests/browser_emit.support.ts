import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { browserSource } from '../server/browser_build.ts'

const root = path.resolve(import.meta.dirname, '..')

function transpile(file: string): string {
  return ts.transpileModule(browserSource(ts, fs.readFileSync(file, 'utf8')), {
    fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true, removeComments: true },
  }).outputText
}

export function emittedScript(name: string): string {
  return transpile(path.resolve(root, name.replace(/\.js$/, '.ts')))
}

export function browserFile(name: string): Buffer | string | null {
  const file = path.resolve(root, '.' + name)
  if (!file.startsWith(root + path.sep)) return null
  const script = /^\/(?:(?:builder|core)\/.+|assets\/monolith-ui-primitives)\.js$/.test(name)
  const source = script ? file.slice(0, -3) + '.ts' : file
  if (!fs.statSync(source, { throwIfNoEntry: false })?.isFile()) return null
  return script ? transpile(source) : fs.readFileSync(file)
}
