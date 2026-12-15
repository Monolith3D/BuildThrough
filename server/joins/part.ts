import { globMatch, type Graph } from './model.ts';
import { STACK_AXIS_TOL_MM, seatedIn, type GraphModel } from './resolve.ts';
import { sampleHasOccurrence, type Project, type Sample, type Seat } from './project.ts';
import { boxSize, boxVolume, cross, dot, extentAlong, len, round, sub, type Vec3 } from './vec.ts';
import { head, into, occName, pushTo } from './util.ts';
import { referencesOf } from './vars.ts';
import { listDeflections } from './declarations.ts';
import { componentBaseName } from '../studio_geometry_meshes.ts';

type Json = Record<string, unknown>;
const LIMIT = 40;

export function partIds(project: Project, value: string): string[] {
  const id = value.replace(/^occ\|/, '');
  return project.occ.has(id) ? [id] : [...project.occ.values()].filter(o => o.name === value || globMatch(value, o.name)).map(o => o.occId);
}

function roundAxis(seat: Seat): Vec3 | null {
  const size = boxSize(seat.box);
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= 0.05 * Math.max(a, b) + 0.1;
  const k = [0, 1, 2].find(k => {
    const [i, j] = [0, 1, 2].filter(x => x !== k) as [number, number];
    return near(size[i] ?? 0, size[j] ?? 0) && !near(size[k] ?? 0, size[i] ?? 0);
  });
  return k === undefined ? null : [0, 1, 2].map(i => (i === k ? 1 : 0)) as Vec3;
}

function inFrame(seat: Seat, d: Vec3): string {
  const local = [0, 1, 2].map(j => [0, 1, 2].reduce((sum, i) => sum + (seat.world[i]?.[j] ?? 0) * (d[i] ?? 0), 0));
  const k = local.findIndex(v => Math.abs(v) > 0.999);
  return k >= 0 ? `base:${(local[k] ?? 0) > 0 ? '+' : '-'}${'xyz'[k]}` : `base:${local.map(v => round(v)).join(',')}`;
}

function placementsOf(project: Project, samples: readonly Sample[], ids: readonly string[], limit: number): Json[] {
  const out: Json[] = [];
  const nameOf = (id: string): string => occName(project, id);
  const strip = (segment: string): string => segment.replace(/:\d+$/, '');
  for (const sample of samples) {
    const units = new Map<string, string[]>();
    for (const id of ids) {
      const occ = project.occ.get(id);
      if (occ && sample.occIds.has(id) && sample.seat(id)) pushTo(units, occ.path.slice(0, -1).join('>'), id);
    }
    for (const [unit, here] of units) {
      if (here.length < 2) continue;
      const path = unit.split('>');
      const where = path.map(strip);
      const name = nameOf(here[0] ?? '');
      const inside = [...sample.occIds].filter(id => {
        const p = project.occ.get(id)?.path;
        return !!p && p.length > path.length && path.every((s, i) => p[i] === s) && nameOf(id) !== name;
      });
      const groups = new Map<string, { shaft?: string; within?: string; axis?: Vec3; occ: string[] }>();
      const seated = inside.flatMap(c => {
        const s = sample.seat(c);
        return s ? [{ c, s }] : [];
      });
      for (const id of here) {
        const at = sample.seat(id) as Seat;
        const axis = at.fastener?.axis ?? at.directional?.axis ?? roundAxis(at);
        const length = (box: Seat['box']): number => {
          if (!axis) return 0;
          const [a0, a1] = extentAlong(box, axis);
          return a1 - a0;
        };
        const shaft = axis ? seated.filter(({ s }) => {
          const [a0, a1] = extentAlong(s.box, axis);
          const [p0, p1] = extentAlong(at.box, axis);
          const across = Math.max(...boxSize(s.box).filter((_, k) => Math.abs(axis[k] ?? 0) < 0.5));
          return len(cross(sub(s.center, at.center), axis)) <= STACK_AXIS_TOL_MM && a1 - a0 >= across && p1 >= a0 - STACK_AXIS_TOL_MM && p0 <= a1 + STACK_AXIS_TOL_MM;
        }).sort((x, y) => length(y.s.box) - length(x.s.box))[0]?.c : undefined;
        const within = shaft ? undefined : seated.filter(({ s }) => [0, 1, 2].every(k => (s.box.min[k] ?? 0) <= (at.center[k] ?? 0) && (at.center[k] ?? 0) <= (s.box.max[k] ?? 0))).sort((x, y) => boxVolume(x.s.box) - boxVolume(y.s.box))[0]?.c;
        into(groups, shaft ? 'shaft|' + shaft : within ? 'within|' + within : 'none', () => ({ ...(shaft ? { shaft } : {}), ...(within ? { within } : {}), ...(shaft && axis ? { axis } : {}), occ: [] })).occ.push(id);
      }
      const selector = (n: string) => ({ name: n, in: where });
      const holders = new Map<string, string[]>();
      for (const id of here) {
        const holder = seated.filter(({ c }) => seatedIn(project, sample, id, c)).sort((x, y) => boxVolume(x.s.box) - boxVolume(y.s.box))[0]?.c;
        if (holder) pushTo(holders, nameOf(holder), id);
      }
      out.push({
        sample: sample.label, unit: path.join(' > '), count: here.length,
        ...(holders.size ? { seated: [...holders].map(([holder, occurrences]) => ({ in: holder, occurrences, select: { part: { ...selector(name), seatedIn: selector(holder) } }, note: `the ${name} seated in ${holder} (in a bore or pocket of it), in a given's parts with ${holder} as a unit the kit supplies, or in any selector` })) } : {}),
        groups: [...groups.values()].map(g => {
          if (!g.shaft || !g.axis) {
            const others = here.filter(id => !g.occ.includes(id));
            const around = g.within ? sample.seat(g.within) : undefined;
            const past = (id: string, d: Vec3): number => dot(sub((sample.seat(id) as Seat).center, around?.center ?? [0, 0, 0]), d);
            const axes = around ? [0, 1, 2].flatMap(j => {
              const d = [0, 1, 2].map(i => around.world[i]?.[j] ?? 0) as Vec3;
              return [d, d.map(v => -v) as Vec3];
            }) : [];
            const split = others.length ? axes.find(d => g.occ.every(id => past(id, d) > 0.1) && others.every(id => past(id, d) < -0.1)) : undefined;
            const pick = !others.length ? { part: selector(name) } : around && split ? { part: { ...selector(name), side: inFrame(around, split) }, note: `with ${nameOf(g.within ?? '')} as the join base` }
              : { part: null, note: `the name also takes the unit's other ${name}, and no axis of ${g.within ? nameOf(g.within) : 'a part around them'} separates these: take the others in their stacks, keep these with the side of a base that separates them, or, where they sit in a bore or pocket of a part, with seatedIn (seated below)` };
            return { ...(g.within ? { within: nameOf(g.within) } : {}), occurrences: g.occ, select: pick };
          }
          const shaft = sample.seat(g.shaft) as Seat, axis = g.axis;
          const along = (id: string): number => round(dot(sub((sample.seat(id) as Seat).center, shaft.center), axis));
          const occ = [...g.occ].sort((a, b) => along(a) - along(b));
          const sides = [occ.filter(id => along(id) > 0.1), occ.filter(id => along(id) < -0.1)];
          return {
            shaft: nameOf(g.shaft), axis, occurrences: occ.map(id => ({ occ: id, alongMm: along(id) })),
            select: { carrier: selector(nameOf(g.shaft)), stack: selector(name) },
            ...(sides.every(s => s.length) ? { sides: [inFrame(shaft, axis), inFrame(shaft, axis.map(v => -v) as Vec3)].map((side, i) => ({ side, occurrences: sides[i], note: 'with the shaft as the join base' })) } : {}),
          };
        }),
      });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export function partOf(model: GraphModel, graph: Graph, ids: readonly string[], limit = LIMIT, samples: readonly Sample[] = []): Json {
  const project = model.project;
  const mine = new Set(ids);
  const names = [...new Set(ids.map(id => occName(project, id)))];
  const first = project.occ.get(ids[0] ?? '');
  const nameOf = (id: string): string => occName(project, id.replace(/^occ\|/, ''));
  const declared = first ? listDeflections(project).filter(d => d.components.includes(componentBaseName(first.name))) : [];
  const connections = new Map<string, { kind: string; role: string; with: string; status: string; n: number }>();
  for (const id of ids) for (const c of project.connectionsOf.get(id) ?? []) {
    const role = c.members.find(m => m.occId === id)?.role ?? '';
    const others = c.members.filter(m => m.occId !== id).map(m => `${m.role} ${nameOf(m.occId)}`).sort().join(', ');
    into(connections, [c.kind, role, others, c.status].join('|'), () => ({ kind: c.kind, role, with: others, status: c.status, n: 0 })).n++;
  }
  const grouped = <T>(value: (id: string) => T | null): { value: T; count: number; occurrences: string[] }[] => {
    const out = new Map<string, { value: T; count: number; occurrences: string[] }>();
    for (const id of ids) {
      const v = value(id);
      if (v === null) continue;
      const row = into(out, JSON.stringify(v), () => ({ value: v, count: 0, occurrences: [] }));
      row.count++;
      if (row.occurrences.length < 8) row.occurrences.push(id);
    }
    return [...out.values()].sort((a, b) => b.count - a.count);
  };
  const fastener = grouped(id => {
    const f = project.occ.get(id)?.fastener;
    return f ? { axis: f.axis.map(v => round(v)), head: f.head?.map(v => round(v)) ?? null, ...(f.inferredHead ? { inferredHead: f.inferredHead.map(v => round(v)) } : {}) } : null;
  });
  const directional = grouped(id => {
    const d = project.occ.get(id)?.directional;
    return d ? { axis: d.axis.map(v => round(v)), trailing: d.trailing.map(v => round(v)), ...(d.leadingRadius !== undefined ? { leadingRadius: round(d.leadingRadius) } : {}) } : null;
  });
  const facts = {
    fastener: fastener.length ? fastener : null, directional: directional.length ? directional : null,
    deflection: declared.length ? declared.map(d => ({ component: d.component, deflects: d.deflects, into: d.into, ...(d.maxMm !== undefined ? { maxMm: d.maxMm } : {}), reason: d.reason })) : null,
    ...(first?.deflection?.kind === 'spring-named' && !declared.length ? { inferredSpring: 'named a spring: the checks excuse nothing for it until it is declared (joins_edit op:"declare-deflection")' } : {}),
    omitted: ids.every(id => project.omitted.has(id)), connections: head([...connections.values()].sort((a, b) => b.n - a.n), limit),
  };
  const configurations = project.samples.map(s => ({ sample: s.label, code: s.code, count: ids.filter(id => sampleHasOccurrence(s, id)).length })).filter(r => r.count);
  const joins = new Map<string, { join: string; verb: string; chapter: string; title?: string; roles: Set<string>; samples: Set<string> }>();
  const add = (join: string, role: string, sample: string): void => {
    const j = graph.joins.find(x => x.id === join);
    if (!j) return;
    const row = into(joins, join, () => ({ join, verb: j.verb, chapter: j.chapter ?? '', ...(graph.presentation?.steps?.[join]?.title ? { title: graph.presentation.steps[join].title } : {}), roles: new Set<string>(), samples: new Set<string>() }));
    row.roles.add(role);
    row.samples.add(sample);
  };
  for (const sm of model.samples) {
    for (const id of ids) {
      const owner = sm.owner.get(id);
      if (owner) add(owner.join, owner.role, sm.sample.label);
    }
    for (const [join, node] of sm.nodes) if (node.exists) for (const inst of node.instances) {
      if (inst.startParts.some(p => mine.has(p))) add(join, ['given', 'reference'].includes(node.join.verb) ? node.join.verb : 'base', sm.sample.label);
      if (inst.baseParts.some(p => mine.has(p))) add(join, 'base', sm.sample.label);
      if (inst.arrivals.some(a => a.occ.some(p => mine.has(p)))) add(join, 'input', sm.sample.label);
    }
    for (const [join, ops] of sm.operations) if (ops.some(op => !op.copy && op.movers.some(m => mine.has(m)))) add(join, 'moves', sm.sample.label);
  }
  const joinRows = [...joins.values()].map(r => ({ join: r.join, verb: r.verb, chapter: r.chapter, ...(r.title ? { title: r.title } : {}), roles: [...r.roles].sort(), samples: r.samples.size }));
  const vars = referencesOf(graph).filter(r => joins.has(r.join)).map(r => ({ join: r.join, path: r.path, var: r.name, type: r.type, value: graph.vars?.[r.name]?.value ?? null, why: graph.vars?.[r.name]?.why ?? null }));
  const accepted = new Map<string, { reason: string; code: string; with: string; phases: Set<string>; joins: Set<string>; n: number }>();
  for (const j of graph.joins) for (const a of j.intent?.acceptances ?? []) {
    if (![a.mover?.occ, a.other?.occ].some(p => p && mine.has(p))) continue;
    const other = (mine.has(a.mover?.occ ?? '') ? a.other?.name : a.mover?.name) ?? '';
    const reason = a.reason ?? a.decision ?? '';
    const row = into(accepted, [reason, a.code, other].join('|'), () => ({ reason, code: a.code, with: other, phases: new Set<string>(), joins: new Set<string>(), n: 0 }));
    if (a.code === 'SWEEP_COLLISION' && a.phase) row.phases.add(a.phase);
    row.joins.add(j.id);
    row.n++;
  }
  const acceptances = [...accepted.values()].sort((a, b) => b.n - a.n).map(r => ({ reason: r.reason, code: r.code, with: r.with, phases: [...r.phases].sort(), findings: r.n, joins: [...r.joins].sort() }));
  const sample = project.checkSamples.values().next().value;
  const seat = sample && first ? sample.seat(first.occId) : undefined;
  return {
    part: names.length === 1 ? names[0] : names, occurrences: head(ids.map(id => ({ occ: id, path: (project.occ.get(id)?.path ?? []).join(' > ') })), limit),
    ...(seat && sample ? { size: { at: sample.label, mm: [0, 1, 2].map(k => round((seat.box.max[k] ?? 0) - (seat.box.min[k] ?? 0))) } } : {}),
    facts, configurations, joins: head(joinRows, limit), vars: head(vars, limit), acceptances: head(acceptances, limit), placements: placementsOf(project, samples, ids, limit),
    reading: reading(names, ids.length, facts, configurations.length, project.samples.length, joinRows.length, acceptances),
  };
}

function reading(names: string[], count: number, facts: { deflection: unknown; fastener: unknown; omitted: boolean; connections: { count: number }; inferredSpring?: string }, configs: number, samples: number, joins: number, acceptances: { reason: string; findings: number; with: string }[]): string {
  const out = [`${names.join(', ')}: ${count} occurrence${count === 1 ? '' : 's'}, in ${configs} of ${samples} configurations, taken by ${joins} join${joins === 1 ? '' : 's'}.`];
  if (facts.omitted) out.push('Declared an omitted duplicate representation.');
  if (facts.deflection) out.push('Declared to deflect into its seat: the checks excuse it against its declared partners, within any declared bound.');
  else if (facts.inferredSpring) out.push('Named a spring, not declared: the checks excuse nothing for it.');
  if (facts.fastener) out.push('A fastener: its axis and head side are known.');
  if (facts.connections.count) out.push(`${facts.connections.count} kind${facts.connections.count === 1 ? '' : 's'} of connection.`);
  const byReason = new Map<string, number>();
  for (const a of acceptances) byReason.set(a.reason, (byReason.get(a.reason) ?? 0) + a.findings);
  const repeated = [...byReason].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
  if (repeated.length) out.push(`Accepted findings repeat one reason: ${repeated.slice(0, 3).map(([d, n]) => `${d} x${n}`).join(', ')}. A part fact may say this once.`);
  return out.join(' ');
}
