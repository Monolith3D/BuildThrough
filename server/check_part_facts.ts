import fs from 'node:fs'
import path from 'node:path'
import { asRecord, checkArrayItems, checkRecordEntries, checkOptionalStrings, requireString } from '../core/doc-check.ts'
import { rigidMatrix } from '../core/scene-assets.ts'
import { sizeRecipeProblems } from '../core/size-recipe.ts'
import { manifestParts } from './json_value.ts'
import { asVec3, dot, len } from './joins/vec.ts'
import { ASSEMBLY_FACTS_FORMAT, CONNECTIONS_FORMAT, FASTENER_FACTS_FORMAT, factsFileOf } from './part_facts.ts'
import { folderName, projectFile, projectFolders } from './project_files.ts'

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
const text = (v: unknown, at: string): string[] => requireString(v, at, { nonEmpty: true })
const direction = (value: unknown) => {
  const v = asVec3(value)
  return v && Math.abs(len(v) - 1) < 1e-5 ? v : null
}

function seats(doc: unknown, at: string, rows: ReadonlySet<string>): string[] {
  const data = asRecord(doc)
  if (data?.schema !== 1 || !positive(data.toleranceMm)) return [at + ' needs schema 1 and positive toleranceMm']
  return checkRecordEntries(data.seats, at + '.seats', (value, key, id) => {
    const entry = asRecord(value), issues = text(entry?.file, key + '.file')
    if (!rows.has(id)) issues.push(key + ' names no decision row')
    try { rigidMatrix(entry?.matrix) }
    catch { issues.push(key + '.matrix must be a rigid 4 by 4 placement') }
    for (const field of ['matched', 'fileParts', 'rowParts']) {
      const count = entry?.[field]
      if (!positive(count) || !Number.isSafeInteger(count)) issues.push(key + '.' + field + ' must be a positive integer')
    }
    return issues
  })
}

function sizingRule(value: unknown, at: string): string[] {
  const rule = asRecord(value)
  if (!rule) return [at + ' must be a sizing rule']
  const issues = checkOptionalStrings(rule, at, ['station', 'corner'], { nonEmpty: true })
  if (rule.hole !== undefined && !Number.isSafeInteger(rule.hole)) issues.push(at + '.hole must be an integer')
  if (rule.member === undefined) {
    if (rule.station === undefined) issues.push(at + ' needs a station or member')
  } else {
    const member = asRecord(rule.member)
    issues.push(...text(member?.role, at + '.member.role'), ...text(member?.family, at + '.member.family'))
    if (!positive(member?.lengthMm)) issues.push(at + '.member.lengthMm must be positive')
    if (member) issues.push(...checkOptionalStrings(member, at + '.member', ['pos', 'variant']))
  }
  return issues
}

export function partFactProblems(root: string, dataset: string): string[] {
  const issues: string[] = []
  const read = (file: string): unknown => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) }
    catch {
      issues.push(path.basename(file) + ' is missing or unreadable')
      return null
    }
  }
  const file = (kind: 'manifest' | 'decisionTree' | 'sizing' | 'stepSeats' | 'sizeRecipe') => projectFile(root, dataset, kind)
  const occurrence = new Map<string, string>()
  const invalid = () => { issues.push('manifest.json needs CAD parts with occurrence and geometry IDs') }
  for (const part of manifestParts(read(file('manifest')), { onInvalidRoot: invalid, onInvalidEntry: invalid, onInvalidPart: invalid })) {
    if (typeof part.occId === 'string' && part.occId && typeof part.geomId === 'string' && part.geomId) occurrence.set(part.occId, part.geomId)
    else invalid()
  }
  const geometries = new Set(occurrence.values()), measured = new Set<string>()
  const facts = asRecord(read(factsFileOf(root, dataset))), parts = asRecord(facts?.parts)
  const fasteners = asRecord(parts?.fasteners), connections = asRecord(facts?.connections)
  if (facts?.format !== ASSEMBLY_FACTS_FORMAT || facts.dataset !== dataset) issues.push('facts.json has the wrong format or dataset')
  if (fasteners?.format !== FASTENER_FACTS_FORMAT) issues.push('facts.json.parts.fasteners has the wrong format')
  issues.push(...checkRecordEntries(fasteners?.geometries, 'facts.json.parts.fasteners.geometries', (value, key, id) => {
    const fact = asRecord(value), axis = direction(fact?.axis), head = direction(fact?.head)
    const errors: string[] = []
    if (!geometries.has(id)) errors.push(key + ' names no CAD geometry')
    if (value === null) return errors
    if (axis) measured.add(id)
    else errors.push(key + '.axis must be a unit vector')
    if (fact?.head !== null && (!head || (axis && Math.abs(dot(axis, head)) < 1 - 1e-5))) errors.push(key + '.head must be null or along the axis')
    if (fact?.score !== undefined && !Number.isFinite(fact.score)) errors.push(key + '.score must be finite')
    return errors
  }))
  if (connections?.format !== CONNECTIONS_FORMAT || connections.dataset !== dataset) issues.push('facts.json.connections has the wrong format or dataset')
  issues.push(...checkArrayItems(connections?.connections, 'facts.json.connections.connections', (value, key) => {
    const link = asRecord(value), errors = ['id', 'kind', 'status'].flatMap(field => text(link?.[field], key + '.' + field))
    if (Array.isArray(link?.members) && link.members.length < 2) errors.push(key + ' needs at least two members')
    return errors.concat(checkArrayItems(link?.members, key + '.members', (item, at) => {
      const member = asRecord(item), occ = member?.occ, problems = text(member?.role, at + '.role')
      const geometry = typeof occ === 'string' && occurrence.get(occ.replace(/^occ\|/, ''))
      if (!geometry) problems.push(at + '.occ names no CAD occurrence')
      else if (member?.role === 'fastener' && !measured.has(geometry)) problems.push(at + '.occ needs a fastener axis for ' + geometry)
      return problems
    }))
  }))
  if (parts?.seats != null || fs.existsSync(file('stepSeats'))) {
    const rows = asRecord(read(file('decisionTree')))?.rows
    const ids = new Set(Array.isArray(rows) ? rows.flatMap(row => {
      const id = asRecord(row)?.id
      return typeof id === 'string' ? [id] : []
    }) : [])
    if (parts?.seats != null) issues.push(...seats(parts.seats, 'facts.json.parts.seats', ids))
    if (fs.existsSync(file('stepSeats'))) issues.push(...seats(read(file('stepSeats')), folderName('stepSeats'), ids))
  }
  const declared = projectFolders().find(p => p.id === dataset)?.row['sizes']
  if (declared === folderName('sizing') || fs.existsSync(file('sizing'))) {
    const data = asRecord(read(file('sizing'))), name = folderName('sizing')
    if (data?.schema !== 1 || !positive(data.baselineMm)) issues.push(name + ' needs schema 1 and positive baselineMm')
    issues.push(...checkRecordEntries(data?.containers, name + '.containers', sizingRule))
    issues.push(...checkRecordEntries(data?.parts, name + '.parts', (value, key, id) =>
      sizingRule(value, key).concat(occurrence.has(id) ? [] : [key + ' names no CAD occurrence'])))
  }
  if (declared === folderName('sizeRecipe') || fs.existsSync(file('sizeRecipe'))) {
    const recipe = read(file('sizeRecipe')), name = folderName('sizeRecipe')
    issues.push(...sizeRecipeProblems(recipe).map(issue => name + ': ' + issue))
    for (const [family, rules] of Object.entries(asRecord(asRecord(recipe)?.parts) ?? {})) {
      for (const id of Object.keys(asRecord(rules) ?? {})) {
        if (!occurrence.has(id)) issues.push(name + '.parts.' + family + '.' + id + ' names no CAD occurrence')
      }
    }
  }
  return issues
}
