import fs from 'node:fs'
import path from 'node:path'
import { InputError } from './errors.ts'
import { isFilled, storedText } from './json_value.ts'
import { JsonFloat, dumps, parseBytes } from './storage_json.ts'
import type { JsonValue } from './storage_json.ts'
import { DIRECTIONAL_MINIMUM_MM, DIRECTIONAL_RADIUS_RATIO, SCREW_AXIS_MIN_SCORE, componentBaseName, headDirection, isBoreSeatedComponent, isDirectionalComponent, isFastenerComponent, isTNutComponent, leadingRadius, loadGeometryCatalog, screwAxisCandidate, screwAxisEntry, trailingEnd } from './studio_geometry_meshes.ts'
import type { GeometryCatalog, LocalMesh } from './studio_geometry_meshes.ts'
import { datasetDocument } from './dataset_documents.ts'

export const ASSEMBLY_FACTS_FORMAT = 'monolith-assembly-facts-v1'
const CONNECTIONS_FORMAT = 'monolith-connections-v1'
export const FASTENER_FACTS_FORMAT = 'monolith-fastener-facts-v1'
export const DIRECTIONAL_FACTS_FORMAT = 'monolith-directional-facts-v1'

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

const plainNum = (value: unknown): number => value instanceof JsonFloat ? value.value : Number(value)
const round6 = (value: number): number => Math.round(value * 1e6) / 1e6 + 0

export function fastenerFact(names: readonly string[], mesh: LocalMesh, roundSeats: ReadonlySet<string>): FastenerFact | null {
  if (names.some(name => roundSeats.has(componentBaseName(name)))) return null
  const entry = screwAxisEntry(names, mesh.vertices)
  if (entry === null) return null
  const local = (entry['local'] as unknown[] | null | undefined ?? []).map(plainNum), axis = unit(local)
  if (axis === null) return null
  const head = headDirection(mesh.vertices, axis)
  return { axis: local, score: plainNum(entry['score'] ?? 0), head: head === null ? null : head.map(plainNum) }
}

interface LoadedPartCatalog {
  entries: Map<string, LocalMesh>
  names: Map<string, Set<string>>
}

function catalogParts(catalog: Pick<GeometryCatalog, 'entries' | 'parts'>): LoadedPartCatalog {
  const names = new Map<string, Set<string>>()
  for (const part of catalog.parts) {
    const geomId = isFilled(part.geomId) ? storedText(part.geomId) : ''
    if (geomId) names.set(geomId, (names.get(geomId) ?? new Set<string>()).add(isFilled(part.comp) ? storedText(part.comp) : ''))
  }
  return { entries: catalog.entries, names }
}

function loadPartCatalog(modelDir: string): LoadedPartCatalog {
  return catalogParts(loadGeometryCatalog(
    path.join(modelDir, 'manifest.json'),
    path.join(modelDir, 'shared.glb'),
    path.join(modelDir, 'derived', 'bbox_index.json'),
  ))
}

function directionalFromCatalog(catalog: LoadedPartCatalog): { doc: Record<string, unknown>; count: number; withTrailing: number } {
  const geometries: Record<string, unknown> = {}
  let count = 0
  let withTrailing = 0
  for (const geomId of [...catalog.names.keys()].sort()) {
    const comps = [...catalog.names.get(geomId) ?? []].filter(Boolean).sort()
    const mesh = catalog.entries.get(geomId)
    if (!mesh || !comps.some(isDirectionalComponent)) continue
    const candidate = screwAxisCandidate(mesh.vertices)
    if (!candidate || plainNum(candidate.score) < SCREW_AXIS_MIN_SCORE) continue
    const axis = ((candidate.local as unknown[] | undefined) ?? []).map(plainNum)
    const trailing = trailingEnd(mesh.vertices, axis)
    const leading = trailing ? leadingRadius(mesh.vertices, axis) : null
    geometries[geomId] = {
      names: comps,
      axis: axis.map(round6),
      trailing: trailing ? trailing.map(round6) : null,
      ...(leading !== null ? { leadingRadius: round6(leading) } : {}),
    }
    count++
    if (trailing) withTrailing++
  }
  return {
    doc: { format: DIRECTIONAL_FACTS_FORMAT, ratio: DIRECTIONAL_RADIUS_RATIO, minimumMm: DIRECTIONAL_MINIMUM_MM, geometries },
    count,
    withTrailing,
  }
}

function partFactsFromCatalog(catalog: LoadedPartCatalog, dataset: string, existing?: unknown): { doc: Record<string, unknown>; fasteners: number } {
  const prior = isRecord(existing) ? existing : null
  const priorParts = prior && isRecord(prior['parts']) ? prior['parts'] : null
  const priorFasteners = priorParts && isRecord(priorParts['fasteners']) ? priorParts['fasteners'] : null
  const roundSeat = priorFasteners && Array.isArray(priorFasteners['roundSeat'])
    ? priorFasteners['roundSeat'].filter((entry): entry is string => typeof entry === 'string')
    : []
  const roundSeats = new Set(roundSeat)
  const geometries: Record<string, unknown> = {}
  let fasteners = 0
  for (const geomId of [...catalog.names.keys()].sort()) {
    const comps = [...catalog.names.get(geomId) ?? []].filter(Boolean).sort()
    const mesh = catalog.entries.get(geomId)
    if (!mesh || !fastenerLike(comps)) continue
    const fact = fastenerFact(comps, mesh, roundSeats)
    if (!fact) continue
    geometries[geomId] = {
      axis: fact.axis.map(round6),
      score: round6(fact.score),
      head: fact.head === null ? null : fact.head.map(round6),
    }
    fasteners++
  }
  const connections = prior && isRecord(prior['connections'])
    ? prior['connections']
    : { format: CONNECTIONS_FORMAT, dataset, rules: {}, connections: [] }
  return {
    doc: {
      format: ASSEMBLY_FACTS_FORMAT,
      dataset,
      connections,
      parts: {
        seats: priorParts && 'seats' in priorParts ? priorParts['seats'] : null,
        smartObjects: priorParts && 'smartObjects' in priorParts ? priorParts['smartObjects'] : null,
        fasteners: { format: FASTENER_FACTS_FORMAT, roundSeat, geometries },
      },
    },
    fasteners,
  }
}

export interface WrittenPartFacts {
  factsFile: string
  directionalFile: string
  fasteners: number
  directional: number
  directionalWithTrailing: number
}

function readExistingFacts(priorFile: string): unknown {
  if (!fs.existsSync(priorFile)) return null
  try {
    return parseBytes(fs.readFileSync(priorFile))
  } catch (error) {
    throw new InputError(`cannot read ${priorFile}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function writeLoadedPartFacts(catalog: LoadedPartCatalog, options: { dataset: string; factsDir: string; existingFactsFile?: string }): WrittenPartFacts {
  const factsFile = path.join(options.factsDir, 'facts.json')
  const directionalFile = path.join(options.factsDir, 'directional.json')
  const existing = readExistingFacts(options.existingFactsFile ?? factsFile)
  const facts = partFactsFromCatalog(catalog, options.dataset, existing)
  const directional = directionalFromCatalog(catalog)
  fs.mkdirSync(options.factsDir, { recursive: true })
  fs.writeFileSync(factsFile, dumps(facts.doc, { indent: 2, ensureAscii: false }) + '\n')
  fs.writeFileSync(directionalFile, JSON.stringify(directional.doc, null, 2) + '\n')
  return {
    factsFile,
    directionalFile,
    fasteners: facts.fasteners,
    directional: directional.count,
    directionalWithTrailing: directional.withTrailing,
  }
}

export function writeCatalogPartFacts(catalog: Pick<GeometryCatalog, 'entries' | 'parts'>, options: { dataset: string; factsDir: string; existingFactsFile?: string }): WrittenPartFacts {
  return writeLoadedPartFacts(catalogParts(catalog), options)
}

export function writeProjectPartFacts(options: { dataset: string; modelDir: string; factsDir: string }): WrittenPartFacts {
  return writeLoadedPartFacts(loadPartCatalog(options.modelDir), options)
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
