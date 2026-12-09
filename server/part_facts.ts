import path from 'node:path'
import { isFilled, storedText } from './json_value.ts'
import { JsonFloat, parseBytes } from './storage_json.ts'
import type { JsonValue } from './storage_json.ts'
import { componentBaseName, headDirection, isBoreSeatedComponent, isFastenerComponent, isTNutComponent, screwAxisEntry } from './studio_geometry_meshes.ts'
import type { LocalMesh } from './studio_geometry_meshes.ts'
import { datasetDocument } from './dataset_documents.ts'

export type JsonRecord = { [key: string]: JsonValue }
export const isRecord = (value: unknown): value is JsonRecord => !!value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof JsonFloat)

export interface FastenerFact { axis: number[], score: number, head: number[] | null }

export function partFactsDir(root: string, dataset: string): string {
  return datasetDocument(root, dataset, 'joins')
}
export function factsFileOf(root: string, dataset: string): string {
  return path.join(partFactsDir(root, dataset), 'facts.json')
}
export function directionalFileOf(root: string, dataset: string): string {
  return path.join(partFactsDir(root, dataset), 'directional.json')
}

const unit = (v: readonly number[]): number[] | null => {
  const n = Math.hypot(...v)
  return n > 1e-12 && v.every(Number.isFinite) ? v.map(x => x / n) : null
}

export function fastenerLike(names: Iterable<string>): boolean {
  return [...names].some(name => isFastenerComponent(name) || isTNutComponent(name) || isBoreSeatedComponent(name))
}

export function fastenerFact(names: readonly string[], mesh: LocalMesh, roundSeats: ReadonlySet<string>): FastenerFact | null {
  if (names.some(name => roundSeats.has(componentBaseName(name)))) return null
  const entry = screwAxisEntry(names, mesh.vertices)
  if (entry === null) return null
  const plain = (value: unknown): number => value instanceof JsonFloat ? value.value : Number(value)
  const local = (entry['local'] as unknown[] | null | undefined ?? []).map(plain), axis = unit(local)
  if (axis === null) return null
  const head = headDirection(mesh.vertices, axis)
  return { axis: local, score: plain(entry['score'] ?? 0), head: head === null ? null : head.map(plain) }
}

export const DEFLECTION_FORMAT = 'monolith-part-deflection-v1'
export type Deflection = 'flexure' | 'spring'
export type DeflectionKind = Deflection | 'spring-named'
export type DeflectionPartner = string | { pattern: string, maxMm: number }
export const deflectionPattern = (partner: DeflectionPartner): string => typeof partner === 'string' ? partner : partner.pattern
export interface DeflectionFact { kind: DeflectionKind, into: readonly DeflectionPartner[] | null, maxMm?: number }
export interface DeflectionDeclaration { component: string, deflects: Deflection, into: readonly DeflectionPartner[] | null, reason: string, maxMm?: number }
export const DEFLECTION_FILE = 'part_deflection.json'
export function deflectionPathFor(manifestPath: string): string {
  return path.join(path.dirname(manifestPath), DEFLECTION_FILE)
}

export function readDeflections(bytes: Uint8Array | null | undefined): Map<string, DeflectionDeclaration> {
  const out = new Map<string, DeflectionDeclaration>()
  if (!bytes) return out
  const doc = parseBytes(bytes)
  if (!isRecord(doc) || doc['format'] !== DEFLECTION_FORMAT || !Array.isArray(doc['parts'])) {
    throw new Error(`${DEFLECTION_FILE} is not a ${DEFLECTION_FORMAT} document with a parts list`)
  }
  for (const entry of doc['parts']) {
    const component = isRecord(entry) && isFilled(entry['component']) ? storedText(entry['component']) : ''
    const deflects = isRecord(entry) ? entry['deflects'] : null
    const reason = isRecord(entry) ? entry['reason'] : null
    const into = isRecord(entry) ? entry['into'] : undefined
    const maxMm = isRecord(entry) ? entry['maxMm'] : undefined
    if (maxMm !== undefined && (typeof maxMm !== 'number' || !Number.isFinite(maxMm) || maxMm <= 0)) throw new Error(`${DEFLECTION_FILE} maxMm must be a finite positive number`)
    const partners = Array.isArray(into) && into.length && into.every(partner =>
      typeof partner === 'string' ? !!partner : isRecord(partner) && typeof partner['pattern'] === 'string' && !!partner['pattern'].trim()
        && typeof partner['maxMm'] === 'number' && Number.isFinite(partner['maxMm']) && partner['maxMm'] > 0)
      ? [...into] as DeflectionPartner[] : null
    if (!component || (deflects !== 'flexure' && deflects !== 'spring') || typeof reason !== 'string' || !reason.trim() || (into !== undefined && partners === null)) {
      throw new Error(`${DEFLECTION_FILE} entries name a component, deflects 'flexure' or 'spring', the components it deflects into (a list, optional) and a reason`)
    }
    if (out.has(component)) throw new Error(`${DEFLECTION_FILE} declares ${component} twice`)
    const normalized = partners?.every(p => typeof p === 'string') ? [...new Set(partners)].sort() : partners
    out.set(component, { component, deflects, into: normalized, reason, ...(maxMm !== undefined ? { maxMm } : {}) })
  }
  return out
}

export function namedSpring(name: string): boolean {
  return componentBaseName(name).toLowerCase().split(/[^a-z0-9]+/).some(word => word === 'spring' || word === 'springs')
}

export function deflectionFact(names: readonly string[], declared: ReadonlyMap<string, DeflectionDeclaration>): DeflectionFact | null {
  for (const name of names) {
    const found = declared.get(componentBaseName(name))
    if (found !== undefined) return { kind: found.deflects, into: found.into, ...(found.maxMm !== undefined ? { maxMm: found.maxMm } : {}) }
  }
  return names.some(namedSpring) ? { kind: 'spring-named', into: null } : null
}

export function deflectsInto(fact: DeflectionFact, other: string): boolean {
  return fact.into === null || fact.into.some(p => deflectionPattern(p) === componentBaseName(other))
}

export function deflectionMaxMm(fact: DeflectionFact, other: string): number | undefined {
  const bounds = fact.into?.flatMap(p => typeof p !== 'string' && p.pattern === componentBaseName(other) ? [p.maxMm] : []) ?? []
  return bounds.length ? Math.min(...bounds) : fact.maxMm
}
