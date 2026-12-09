import type { Graph, Join } from './model.ts';
import { cameraOf, heldInHand, literalOf, presentationOf, resolvedCamera } from './model.ts';
import { modelsAt } from './project.ts';
import type { GraphModel } from './resolve.ts';
import { repeatPartType } from './repeat.ts';
import { referencesOf } from './vars.ts';

type Json = Record<string, unknown>;

const SAME = { distance: 0.5, spread: 0.5, zoom: 0.05, angle: 0.5 } as const;
const DEFAULT_LIMIT = 50;
const DEFAULT_GROUPS = 20;

interface InputWork {
  join: string; input: number; verb: string
  types: string
  parts: string
  distance?: { value: number; authored: boolean }
  spread?: number
  angle?: number
  dir?: string
}
interface JoinWork { join: string; verb: string; chapter: string; sample: string; types: string; inputs: InputWork[] }

const exact = (v: number): number => Math.round(v * 1e4) / 1e4 + 0;
function page<T>(all: readonly T[], limit: number, cursor = 0): { count: number; items: T[]; next?: number } {
  const items = all.slice(cursor, cursor + limit);
  return { count: all.length, items, ...(cursor + limit < all.length ? { next: cursor + limit } : {}) };
}
function head<T>(all: readonly T[], limit: number): { count: number; items: T[]; truncated?: true } {
  return { count: all.length, items: all.slice(0, limit), ...(all.length > limit ? { truncated: true as const } : {}) };
}
function counted(values: readonly string[]): string {
  const n = new Map<string, number>();
  for (const v of values) n.set(v, (n.get(v) ?? 0) + 1);
  return [...n].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([v, k]) => (k > 1 ? `${v} x${k}` : v)).join(', ');
}

function workOf(model: GraphModel): Map<string, JoinWork> {
  const samples = modelsAt(model.samples, model.project.checkSamples.values()).filter(sm => sm.sample.stored);
  const out = new Map<string, JoinWork>();
  for (const join of model.graph.joins) {
    if (join.verb === 'given' || join.verb === 'reference') continue;
    const sm = samples.find(s => s.nodes.get(join.id)?.exists && s.nodes.get(join.id)?.instances.some(i => i.arrivals.length));
    if (!sm) continue;
    const node = sm.nodes.get(join.id);
    const inst = node?.instances.find(i => i.arrivals.length);
    if (!node || !inst) continue;
    const inputs: InputWork[] = [];
    for (const i of [...new Set(inst.arrivals.map(a => a.input))].sort((a, b) => a - b)) {
      const arrivals = inst.arrivals.filter(a => a.input === i);
      const occ = arrivals.flatMap(a => a.occ);
      const distances = [...new Set(arrivals.filter(a => a.distance > 0).map(a => exact(a.distance)))];
      const how = i >= 0 ? join.inputs?.[i]?.how : undefined;
      inputs.push({
        join: join.id, input: i, verb: join.verb, types: counted(occ.map(p => repeatPartType(model, p))),
        parts: counted(occ.map(p => model.project.occ.get(p)?.name ?? p)),
        ...(distances.length === 1 ? { distance: { value: distances[0] as number, authored: arrivals.every(a => a.authoredDistance) } } : {}),
        ...(literalOf(how?.spread) !== undefined ? { spread: literalOf(how?.spread) as number } : {}),
        ...(typeof how?.rock?.angle === 'number' ? { angle: how.rock.angle } : {}),
        ...(how?.dir !== undefined ? { dir: typeof how.dir === 'string' ? how.dir : JSON.stringify(how.dir) } : {}),
      });
    }
    if (!inputs.length) continue;
    out.set(join.id, { join: join.id, verb: join.verb, chapter: node.chapter, sample: sm.sample.label, types: counted(inst.arrivals.flatMap(a => a.occ).map(p => repeatPartType(model, p))), inputs });
  }
  return out;
}

function cameraFields(graph: Graph, join: Join): Json[] {
  const own = presentationOf(graph, join.id).camera, merged = cameraOf(graph, join);
  const source = (field: 'view' | 'zoom'): string => (own?.[field] !== undefined ? 'join' : 'chapter');
  const out: Json[] = [];
  if (merged?.view !== undefined) out.push({ field: 'camera.view', value: merged.view, source: source('view') });
  if (merged?.zoom !== undefined) out.push({ field: 'camera.zoom', value: merged.zoom, source: source('zoom') });
  for (const [n, head] of Object.entries(own?.heads ?? {})) {
    if (head.view !== undefined) out.push({ field: `camera.heads.${n}.view`, value: head.view, source: 'join' });
    if (head.zoom !== undefined) out.push({ field: `camera.heads.${n}.zoom`, value: head.zoom, source: 'join' });
  }
  if (join.rests && !heldInHand(join.rests)) out.push({ field: 'rests.face', value: join.rests.face, source: 'join' });
  return out;
}

type Kind = keyof typeof SAME | 'exact';
export const same = (kind: Kind, a: number | string, b: number | string): boolean => (kind !== 'exact' && typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= SAME[kind] + 1e-9 : a === b);
const kindOf = (field: string): Kind => (field.endsWith('.zoom') ? 'zoom' : field.endsWith('.distance') ? 'distance' : field.endsWith('.spread') ? 'spread' : field.endsWith('.angle') ? 'angle' : 'exact');
const inputFields = (w: InputWork): [string, number | string][] => [
  ...(w.distance ? [['how.distance', w.distance.value] as [string, number]] : []), ...(w.spread !== undefined ? [['how.spread', w.spread] as [string, number]] : []), ...(w.angle !== undefined ? [['how.rock.angle', w.angle] as [string, number]] : []),
  ...(w.dir !== undefined ? [['how.dir', w.dir] as [string, string]] : []),
];
function agreement(members: readonly [string, number | string][][]): { agree: boolean; values: Record<string, (number | string)[]> } {
  const values: Record<string, (number | string)[]> = {};
  for (const fields of members) for (const [field, v] of fields) values[field] = [...new Set([...(values[field] ?? []), v])];
  const agree = Object.entries(values).every(([field, list]) => {
    const kind = kindOf(field), numbers = list.filter((v): v is number => typeof v === 'number');
    return kind !== 'exact' && numbers.length === list.length ? Math.max(...numbers) - Math.min(...numbers) <= SAME[kind] + 1e-9 : list.length === 1;
  });
  return { agree, values: Object.fromEntries(Object.entries(values).map(([f, list]) => [f, [...list].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))])) };
}
function compare<T extends { join: string }>(peers: readonly T[], value: (p: T) => number | string | undefined, own: number | string, kind: Kind, limit: number) {
  const equal: Json[] = [], differ: Json[] = [];
  for (const p of peers) {
    const v = value(p);
    if (v === undefined) continue;
    const row = { join: p.join, ...('input' in p ? { input: (p as unknown as InputWork).input } : {}), value: v };
    (same(kind, v, own) ? equal : differ).push(row);
  }
  return { sameValueOn: head(equal, limit), differentOn: head(differ, limit) };
}

function sharedBy(authored: Graph, join: string, field: string, limit: number): Json {
  const refs = referencesOf(authored), own = refs.find(r => r.join === join && r.path === field);
  if (!own) return {};
  return { var: own.name, why: authored.vars?.[own.name]?.why ?? '', users: head(refs.filter(r => r.name === own.name).map(r => ({ join: r.join, field: r.path })), limit) };
}

export function usesOf(model: GraphModel, authored: Graph, req: { join?: string; var?: string; limit?: number; cursor?: number }): Json {
  const graph = model.graph, work = workOf(model);
  const limit = Math.max(1, Math.floor(req.limit ?? DEFAULT_LIMIT));
  const cursor = Math.max(0, Math.floor(req.cursor ?? 0));
  const refs = referencesOf(authored);
  if (req.var !== undefined) {
    const value = authored.vars?.[req.var];
    const resolved = (r: typeof refs[number]): unknown => {
      const holder: unknown = r.scope === 'join' ? graph.joins.find(j => j.id === r.join) : graph.presentation.steps?.[r.join];
      const link = r.scope === 'presentation' && (r.path === 'camera.view' || r.path === 'camera.zoom') ? presentationOf(graph, r.join).camera?.orientationLink : undefined;
      const source = link ? graph.joins.find(j => j.id === link.join) : undefined, shown = source ? resolvedCamera(cameraOf(graph, source)) : undefined;
      if (link) return { linked: link, value: r.path === 'camera.view' ? shown?.view ?? null : shown?.zoom ?? 1 };
      return r.path.split(/\.|\[|\]/).filter(Boolean).reduce<unknown>((at, k) => (at && typeof at === 'object' ? (at as Json)[k] : undefined), holder) ?? null;
    };
    return { var: req.var, ...(value ? { definition: value } : { missing: true }), users: page(refs.filter(r => r.name === req.var).map(r => ({ join: r.join, field: r.path, resolves: resolved(r) })), limit, cursor) };
  }
  const allInputs = [...work.values()].flatMap(w => w.inputs);
  const sameInput = (a: InputWork, b: InputWork): boolean => a.verb === b.verb && a.types === b.types && !(a.join === b.join && a.input === b.input);
  const links = graph.joins.flatMap(j => { const l = presentationOf(graph, j.id).camera?.orientationLink; return l ? [{ from: j.id, to: l.join, transform: l.transform }] : []; });

  if (!req.join) {
    const groups: Json[] = [];
    const seen = new Set<string>();
    for (const w of allInputs) {
      const key = `${w.verb}|${w.types}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const members = allInputs.filter(x => x.verb === w.verb && x.types === w.types);
      if (members.length < 2) continue;
      groups.push({ kind: 'input', verb: w.verb, moves: w.parts, ...agreement(members.map(inputFields)), members: head(members.map(m => ({ join: m.join, input: m.input, ...Object.fromEntries(inputFields(m)) })), limit) });
    }
    const joinsByWork = new Map<string, JoinWork[]>();
    for (const w of work.values()) joinsByWork.set(`${w.verb}|${w.types}`, [...(joinsByWork.get(`${w.verb}|${w.types}`) ?? []), w]);
    for (const members of joinsByWork.values()) {
      if (members.length < 2) continue;
      const fields = members.map(m => cameraFields(graph, graph.joins.find(j => j.id === m.join) as Join).map(f => [String(f['field']), f['value'] as number | string] as [string, number | string]));
      groups.push({ kind: 'join', verb: members[0]?.verb, moves: members[0]?.inputs.map(i => i.parts).join(' | '), ...agreement(fields), members: head(members.map((m, k) => ({ join: m.join, ...Object.fromEntries(fields[k] ?? []) })), limit) });
    }
    groups.sort((a, b) => Number(a['agree']) - Number(b['agree']) || (b['members'] as { count: number }).count - (a['members'] as { count: number }).count);
    const vars = Object.entries(authored.vars ?? {}).map(([name, v]) => ({ name, type: v.type, value: v.value, why: v.why, users: refs.filter(r => r.name === name).length }));
    return { vars: head(vars, limit), groups: page(groups, Math.max(1, Math.floor(req.limit ?? DEFAULT_GROUPS)), cursor), links: head(links, limit) };
  }

  const join = graph.joins.find(j => j.id === req.join) as Join;
  const own = work.get(join.id);
  const sample = model.samples.find(sm => sm.sample.label === own?.sample);
  const classes = (sample?.copies.classes.get(join.id) ?? []).map(c => ({ instances: c, proof: c.length > 1 ? 'repeat.ts witness' : 'own class' }));
  const peers = own ? [...work.values()].filter(w => w.join !== join.id && w.verb === own.verb && w.types === own.types) : [];
  const fields: Json[] = [];
  for (const f of cameraFields(graph, join)) {
    const field = String(f['field']);
    const value = f['value'] as number | string;
    const kind = kindOf(field);
    const peerValue = (p: JoinWork): number | string | undefined => cameraFields(graph, graph.joins.find(j => j.id === p.join) as Join).find(x => x['field'] === field)?.['value'] as number | string | undefined;
    fields.push({ ...f, ...sharedBy(authored, join.id, field, limit), ...compare(peers, peerValue, value, kind, limit) });
  }
  for (const w of own?.inputs ?? []) {
    const inputPeers = allInputs.filter(x => sameInput(w, x));
    if (w.distance) fields.push({ field: `inputs[${w.input}].how.distance`, value: w.distance.value, authored: w.distance.authored, moves: w.parts, ...sharedBy(authored, join.id, `inputs[${w.input}].how.distance`, limit), ...compare(inputPeers, p => p.distance?.value, w.distance.value, 'distance', limit) });
    if (w.spread !== undefined) fields.push({ field: `inputs[${w.input}].how.spread`, value: w.spread, moves: w.parts, ...sharedBy(authored, join.id, `inputs[${w.input}].how.spread`, limit), ...compare(inputPeers, p => p.spread, w.spread, 'spread', limit) });
    if (w.angle !== undefined) fields.push({ field: `inputs[${w.input}].how.rock.angle`, value: w.angle, moves: w.parts, ...sharedBy(authored, join.id, `inputs[${w.input}].how.rock.angle`, limit), ...compare(inputPeers, p => p.angle, w.angle, 'angle', limit) });
    if (w.dir !== undefined) fields.push({ field: `inputs[${w.input}].how.dir`, value: w.dir, moves: w.parts, ...sharedBy(authored, join.id, `inputs[${w.input}].how.dir`, limit), ...compare(inputPeers, p => p.dir, w.dir, 'exact', limit) });
  }
  for (const r of refs.filter(x => x.join === join.id && !fields.some(f => f['field'] === x.path))) fields.push({ field: r.path, ...sharedBy(authored, join.id, r.path, limit) });
  return {
    join: join.id, verb: join.verb, ...(own ? { sample: own.sample, chapter: own.chapter } : {}),
    classes,
    fields,
    candidates: page(peers.map(p => ({ join: p.join, chapter: p.chapter, proof: 'unproven', basis: `same verb (${p.verb}), moves ${p.inputs.map(i => i.parts).join(' | ')}` })), limit, cursor),
    linksTo: links.filter(l => l.from === join.id),
    linkedFrom: head(links.filter(l => l.to === join.id), limit),
  };
}
