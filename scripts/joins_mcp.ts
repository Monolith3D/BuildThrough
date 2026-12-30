import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { closeRender, discardRenderOutput } from '../server/joins/render.ts';
import { handle } from '../server/joins/api.ts';
import { closeSession, killSession } from '../server/joins/geometry.ts';
import { closeReads, killReads } from '../server/joins/reads.ts';
import { enableBackgroundProof } from '../server/joins/proof.ts';
import { readGraph, readGraphState } from '../server/joins/store.ts';
import { isInside } from '../server/files.ts';
import { stateLayout } from '../server/studio_local_state.ts';
import { takePluginsOption } from '../server/plugins.ts';
import { ensureNodePluginsLoaded } from '../server/plugin_runtime.ts';
import { areaFolderRel, takeProjectsOption } from '../server/project_files.ts';
import { isObject } from '../server/json_value.ts';

const SEQUENCE_DOCUMENT = `${areaFolderRel('sequence')}<dataset>.json`;
v8.setFlagsFromString('--heap-growing-percent=25');
enableBackgroundProof();

type Json = Record<string, unknown>;
const str = (description: string, extra?: Json): Json => ({ type: 'string', ...extra, description });
const num = (description: string, extra?: Json): Json => ({ type: 'number', ...extra, description });
const bool = (description: string): Json => ({ type: 'boolean', description });
const arr = (description: string, items?: Json, extra?: Json): Json => ({ type: 'array', ...(items ? { items } : {}), ...extra, description });
const nullable = (type: string | string[], description: string, items?: Json, extra?: Json): Json => ({
  type: [...(Array.isArray(type) ? type : [type]), 'null'], ...(items ? { items } : {}), ...extra, description,
});
const desc = (description: string): Json => ({ description });
const obj = (description: string, extra?: Json): Json => ({ type: 'object', ...extra, description });
const STR_ITEM = { type: 'string' };
const OBJ_ITEM = { type: 'object' };
const NUM_ITEM = { type: 'number' };
const BOOL_ITEM = { type: 'boolean' };
const ARR_ITEM = { type: 'array' };

const dataset = str('Dataset id');
const expectedRev = num('Graph rev (stale refused)');
const reason = str('Physical or presentation intent');
const replaceIntent = bool('Replace protected intent');
const scope = str('With propose: full checks every join, not only what it changes', { enum: ['full'] });
const editExpectedRev = num('Rev guard: graph rev or facts rev (deflection)');
const config = desc('Params, sample, family, or list (default: every build)');
const readConfig = desc('One config: sample, params, or family (default first)');
const readAt = desc('Join id or {join, instance?, moment?:"arrival"|"before"|"after"}');
const part = desc('occ id, CAD glob, {name, in?, parent?, occ?}, or "@pos"');
const direction = desc('"+x".."-z", [x,y,z], or "head"|"-head"|"axis"|"-axis"');
const selector = desc('Parts across configs (* size): glob, "@pos", {occ:[ids]}, or {name,in?,parent?,count?,side?,seatedIn?,along?,with?,supplied?}. side:"base:+x"|"base:+x-y"|"base:x,y,z" (positive side). seatedIn:{name,in?,parent?} (bore/pocket). along:"x"|"y"|"z" (longest extent, none -> FILTER_EMPTY). with/supplied bind factory-seated or supplied-whole bodies.');

const VERBS = ['join', 'given', 'reference', 'inspect', 'actuate', 'unscrew', 'retighten', 'prepare', 'tool', 'push', 'smart'] as const;
const PHASES = ['Plan', 'Configure', 'Download', 'Prepare', 'Assemble', 'Verify', null] as const;
const READ_MODES = ['graph', 'walk', 'inventory', 'facts', 'configuration', 'catalog', 'part', 'uses', 'motions', 'brief', 'ops'] as const;
const GEOMETRY_OPS = ['distance', 'neighbours', 'obstruction', 'features', 'section', 'brep', 'free-directions', 'rest-faces', 'faces', 'geometry-status'] as const;
const EDIT_OPS = ['add', 'edit', 'delete', 'move', 'batch', 'set-var', 'set-position', 'set-acceptance', 'declare-deflection', 'remove-deflection', 'renumber', 'seed'] as const;
const PRESENTATION_OPS = ['set-camera', 'set-text', 'set-label', 'set-teaching', 'set-narration', 'set-presentation'] as const;
const VERIFY_MODES = ['check', 'invariants', 'gate', 'report', 'compile'] as const;

const join: Json = {
  type: 'object',
  properties: {
    id: STR_ITEM, verb: { type: 'string', enum: [...VERBS], default: 'join' }, chapter: STR_ITEM, name: STR_ITEM,
    base: OBJ_ITEM, inputs: { type: 'array', items: OBJ_ITEM }, parts: ARR_ITEM, distance: NUM_ITEM,
    motion: OBJ_ITEM, operations: { type: 'array', items: OBJ_ITEM }, returns: BOOL_ITEM,
    walk: {}, rests: OBJ_ITEM, workingFrame: OBJ_ITEM, source: {}, intent: OBJ_ITEM,
  },
  description: [
    'v2 join. Reverse authoring only: unjoined parts form {result:"rest"}, removals go outward (move {id,after:"rest"} inserts earlier), forward/disconnected chains emit REVERSE_AUTHORING_REQUIRED.',
    'base:{part:selector}|{result:joinId|branch,count?,in?,origin?} (copies make one instance per part, results bind whole instances only).',
    'inputs:[{part|result|stack:[deepest first],count?,in?,origin?,carrier?,axis?,screw?,threadedInto?,threadedOnto?,leave?,how:{kind:place|screw|stack|slide|path,dir?,distance?,spread?,via?: ([x,y,z]|[{dir,distance},...])[] (start first, e.g. [[{dir:"+z",distance:20}],[{dir:"+x",distance:10}]], result paths may start with {from:"start",at:[x,y,z]}, seat implicit last),open?,align?,rock?:{axis,pivot:{part,point|at},angle,coupled?:true|"entry"},slideIn?,thread?:{pitch?,length?}},together?,blind?,held?:boolean|"threaded",short?}].',
    'A screw or path result input with threadedInto or threadedOnto turns the whole unit on that thread. how.thread (mm) is only for a pitch or length the names and CAD do not say.',
    'Stationary mid-unit work uses verb:"inspect" (or retighten/prepare with joins_geometry op:"faces" ids) continuing base:{result}.',
    'Stacks feed along carrier/axis (two stacks with side:"base:<dir>" on double-ended shafts). held:"threaded" drives into receiver first. tool places stand-ins, push drives short inputs home, smart takes {descriptor,initial,chapter,initialVisible?}. chapter is the name of the stage.',
    'rests:{face:TOP|BOTTOM|FRONT|BACK|LEFT|RIGHT,reason}|{hand:true,reason}. CAD root mm (Z up), never write full from/to poses. Presentation goes to joins_presentation (set-text, set-camera, set-teaching, set-label, set-narration, set-presentation).',
  ].join(' '),
  examples: [
    { id: 'tap', verb: 'prepare', base: { part: 'Base' }, operations: [{ id: 'tap_holes', faces: [{ part: 'Base', groups: ['fg_tap'] }] }] },
    { id: 'drill', verb: 'prepare', base: { result: 'tap' }, operations: [{ id: 'drill_holes', faces: [{ part: 'Base', groups: ['fg_drill'] }] }] },
    { id: 'check', verb: 'inspect', base: { result: 'drill' }, parts: ['Base'] },
  ],
};

const rules = (key: 'mode' | 'op', values: readonly string[], overrides: Record<string, string[]>, fallback: string[] = []): Json[] =>
  values.map(value => {
    const req = overrides[value] ?? fallback;
    return { properties: { [key]: { const: value } }, ...(req.length ? { required: req } : {}) };
  });
const rev = (...fields: string[]): string[] => ['expectedRev', ...fields];
const write = (...fields: string[]): string[] => rev('reason', ...fields);
const deflectionInto = arr('Partner patterns or {pattern, maxMm}', {
  oneOf: [STR_ITEM, { type: 'object', properties: { pattern: { type: 'string', minLength: 1 }, maxMm: { type: 'number', exclusiveMinimum: 0 } }, required: ['pattern', 'maxMm'], additionalProperties: false }],
});

interface ToolSpec {
  name: string;
  description: string;
  readOnly: boolean;
  inputSchema: Json
}
const toolSpec = (name: string, readOnly: boolean, description: string, properties: Json, required: string[], oneOf?: Json[]): ToolSpec => ({
  name, description, readOnly, inputSchema: { type: 'object', properties, required, ...(oneOf ? { oneOf } : {}) },
});

const TOOLS: ToolSpec[] = [
  toolSpec('joins_guide', true,
    'Read AUTHORING.md before authoring. Pass dataset for its knowledge folder and stored preferences. Call first.',
    { dataset: str('Optional dataset id for preferences') }, []),
  toolSpec('joins_read', true,
    'Read-only graph, CAD catalog, and dossier views: graph (rev, walk, chapters, problems, acceptances, proof), walk, inventory (counts by subassembly), facts (rev, connections), configuration, catalog, part (dossier, facts, placements), uses (vars/peers, paged), motions, brief (geometry:true adds free dirs), ops.', {
    mode: str('View', { enum: [...READ_MODES] }), dataset,
    config: desc('Config(s) or one config for catalog (default: every build)'),
    filter: str('inventory subassembly glob'), name: str('catalog CAD glob', { default: '*' }),
    in: desc('catalog ancestor glob(s)'), parent: str('catalog subassembly glob'),
    part: str('part CAD glob or occ id'), join: desc('brief join id/object or uses join id'),
    var: str('uses var name'), ids: arr('motions join ids (or chapter, one is required)', STR_ITEM), chapter: str('motions stage name'),
    geometry: bool('brief: add free dirs'), bench: bool('brief: bench free dirs'),
    timeoutMs: num('brief deadline ms', { exclusiveMinimum: 0 }),
    limit: num('part/uses max items', { minimum: 1 }), cursor: num('uses cursor', { minimum: 0 }),
  }, ['mode'], rules('mode', READ_MODES, { part: ['dataset', 'part'], brief: ['dataset', 'join'], ops: [] }, ['dataset'])),
  toolSpec('joins_geometry', true,
    'Read-only B-rep, clearance, rest-face, and hole-face queries. Pass op or queries[] (inherits config/at): distance, neighbours, obstruction, features, section (PNG/SVG), brep, free-directions, rest-faces (6 faces, settledFootprintMm2, printBuildPlate, REST_NOT_LARGEST), faces (round holes and wall face groups for prepare, tap/drill/clearance fit), geometry-status.', {
    dataset, op: str('Op (exclusive with queries)', { enum: [...GEOMETRY_OPS] }), config: readConfig, at: readAt, part,
    parts: arr('obstruction/free-directions movers, or section filter'),
    a: desc('distance part A'), b: desc('distance part B'), exact: bool('distance: exact OCCT'),
    within: num('neighbours mm', { default: 5, minimum: 0, maximum: 200 }), dir: direction,
    distance: num('obstruction mm (default clear)', { exclusiveMinimum: 0 }),
    path: arr('obstruction: outward waypoints [x,y,z] or [{dir,distance}] from seat'),
    via: arr('obstruction: how.via (start first), outward'), all: bool('obstruction: all blockers'),
    near: desc('features/brep near filter'), other: desc('brep contact partner'),
    touch: num('brep contact mm', { default: 0.02, minimum: 0, maximum: 5 }),
    plane: obj('section {normal, offset|point} or {normal}+around'), around: desc('section cut/window part'),
    radius: num('section window mm', { default: 15, exclusiveMinimum: 0 }), image: bool('section PNG'), svg: bool('section SVG'),
    with: desc('rest-faces co-seated hardware'),
    tolerance: num('rest-faces contact mm', { default: 0.02, minimum: 0, maximum: 0.5 }),
    band: num('rest-faces rock band mm', { default: 0.2, minimum: 0, maximum: 5 }),
    minTipDeg: num('rest-faces min tip deg', { default: 10, minimum: 0, maximum: 90 }),
    kind: str('faces kind', { default: 'hole' }), limit: num('brep/faces max items', { default: 60, minimum: 1 }),
    queries: { type: 'array', minItems: 1, description: 'Ordered op batch without dataset', items: { type: 'object', properties: { op: { type: 'string', enum: [...GEOMETRY_OPS] } }, required: ['op'] } },
  }, ['dataset'], [...rules('op', GEOMETRY_OPS, { distance: ['op', 'a', 'b'], obstruction: ['op'], section: ['op'], 'free-directions': ['op'], 'geometry-status': ['op'] }, ['op', 'part']), { required: ['queries'] }]),
  toolSpec('joins_edit', false,
    'Mutate graph, declarations, revisions, or cache (affectedStages, staleCameras, stageContinuity, lint). move links after join or "rest" (bare inspect moved after a join joins it). declare-deflection uses facts rev. Parts no guide has to place and options without a guide are marked in decision_matrix.json (background, duplicates, guide: false).', {
    op: str('Mutation op', { enum: [...EDIT_OPS] }), dataset, expectedRev: editExpectedRev, reason, replaceIntent, join,
    id: str('Join id'), set: obj('edit patch (null removes)'), after: str('move target id or "rest"'), ops: arr('batch ops', OBJ_ITEM),
    name: str('Var, position, or acceptance name'),
    type: str('set-var type', { enum: ['distance', 'spread', 'view', 'zoom', 'ground', 'spacing', 'plane', 'angle', 'direction'] }),
    value: nullable(['number', 'string'], 'set-var value (null removes)'), why: str('set-var rationale'),
    from: str('set-var view exemplar id'), selector,
    acceptance: nullable('object', 'set-acceptance {components,reason,by,on}', undefined, { properties: { components: { type: 'array', items: STR_ITEM }, reason: STR_ITEM, by: STR_ITEM, on: STR_ITEM } }),
    component: str('CAD part name/pattern (*,?)'), deflects: str('Deflection kind', { enum: ['flexure', 'spring'] }), into: deflectionInto,
    maxMm: num('Default max overlap mm', { exclusiveMinimum: 0 }), replace: bool('Replace existing declaration'),
    broad: bool('Acknowledge broad pattern'),
    count: num('Matched count when broad:true', { minimum: 1 }), file: str(`seed: ${SEQUENCE_DOCUMENT}`),
  }, ['op', 'dataset'], rules('op', EDIT_OPS, {
    add: write('join'), edit: write('id', 'set'), delete: write('id'), move: write('id', 'after'),
    batch: write('ops'), 'set-var': write('name'), 'set-position': write('name', 'selector'),
    'set-acceptance': write('name', 'acceptance'),
    'declare-deflection': rev('component', 'deflects', 'into', 'reason'), 'remove-deflection': rev('component'),
    renumber: rev(), seed: ['file'],
  })),
  toolSpec('joins_presentation', false,
    'Edit presentation after motion settles (returns affectedCameras). set-camera uses gizmo views (free quaternions refused, unset carries prior, rested keeps ground up, hand keeps insertion level). batch runs presentation ops only.', {
    op: str('Presentation op or batch', { enum: [...PRESENTATION_OPS, 'batch'] }),
    dataset, expectedRev, reason, id: str('Join id'), replaceIntent,
    camera: nullable('object', '{view?,zoom?,projection?,reason (needed with view or zoom and in each heads entry),focus?,cover?,heads?,protected?}. orientationLink:{join,transform:identity|mirror-yz} takes view, zoom and projection from another join instead', undefined, { properties: { projection: { type: 'string', enum: ['orthographic', 'perspective'] } } }),
    title: nullable('string', 'First step title'), heads: nullable('array', 'Later arrival titles', STR_ITEM),
    classes: nullable('array', 'Other class titles', STR_ITEM), copies: nullable('string', 'Remaining-copies title'), body: nullable('string', 'Step body'),
    input: { type: ['number', 'string'], description: 'Input index, motion, batch:n, or concurrent:n' },
    label: nullable('string', 'Callout text', undefined, { maxLength: 60 }),
    teaching: nullable('object', 'Input teaching order', undefined, {
      properties: { batches: ARR_ITEM, concurrent: ARR_ITEM, magazine: BOOL_ITEM, copies: BOOL_ITEM, stops: BOOL_ITEM },
    }),
    phase: { type: ['string', 'null'], enum: [...PHASES], description: 'Journey phase' },
    continues: nullable('string', 'Prior join id'),
    presentation: obj('Guide {title?,home?,chapters?,chapterOrder?,steps?} (500 ms beats)'),
    ops: arr('Presentation ops only', OBJ_ITEM),
  }, ['op', 'dataset', 'expectedRev', 'reason'], rules('op', [...PRESENTATION_OPS, 'batch'], {
    'set-camera': ['id', 'camera'], 'set-label': ['id', 'input', 'label'],
    'set-teaching': ['id', 'teaching'], 'set-presentation': ['presentation'], batch: ['ops'],
  }, ['id'])),
  toolSpec('joins_verify', true,
    'Read-only checks: check (OCCT sweeps, cached, propose), invariants (6), gate (compile, invariants, collisions), report, compile (dry-run lint, FASTENER_APPROACH_UNEVEN, refuses write:true).', {
    mode: str('Mode', { enum: [...VERIFY_MODES] }), dataset, config, scope,
    join: str('check join id'), joins: arr('check join ids', STR_ITEM), chapter: str('check stage name'),
    propose: arr('check hypothetical writes', OBJ_ITEM), geometry: bool('check: false skips sweeps'), force: bool('check: ignore cache'),
    timeoutMs: num('check total deadline ms', { default: 600000, exclusiveMinimum: 0 }),
    arrivalTimeoutMs: num('check per-sweep deadline ms', { default: 600000, exclusiveMinimum: 0 }),
    limit: num('invariants/gate max items', { minimum: 0 }),
    full: bool('invariants/gate write full lists to MONOLITH_EPHEMERAL_DIR'),
    fullCapMb: num('gate full output MB cap', { exclusiveMinimum: 0 }),
    report: str('compile report', { enum: ['full', 'summary'], default: 'summary' }),
    rev: num('compile past rev', { minimum: 0 }), arrivals: bool('compile: false skips arrival lint'),
  }, ['mode', 'dataset']),
  toolSpec('joins_camera', true,
    'Read-only camera: data (4:3 measures, ranked views), shots (4:3 1200x900 START and END tinted PNGs in 6h temp), appearance (real-material PNGs), motion (single-join start/mid/end PNGs in OS temp deleted after use).', {
    dataset, mode: str('Camera mode', { enum: ['data', 'shots', 'appearance', 'motion'], default: 'data' }),
    id: str('Join id'), ids: arr('Join ids', STR_ITEM), chapter: str('Stage name'),
    config: desc('Configs or "all"'), shots: bool('false skips PNGs'),
    tint: bool('false for real materials'), appearance: bool('true for untinted materials'), cover: bool('true renders stage cover'),
  }, ['dataset']),
  toolSpec('joins_build', false,
    `Compile graph to ${SEQUENCE_DOCUMENT}. storeOnly:true writes the report, not the guide.`, {
    dataset,
    expectedRev: num('Graph rev (ignored when storeOnly:true)'),
    storeOnly: bool('Report only'), arrivals: bool('storeOnly:true: false skips arrival lint'),
  }, ['dataset'], [
    { properties: { storeOnly: { const: false } }, required: ['expectedRev'] },
    { properties: { storeOnly: { const: true } }, required: ['storeOnly'] },
  ]),
];

const GUIDE = path.resolve(import.meta.dirname, '..', 'docs', 'AUTHORING.md');
const GUIDE_RESOURCE = { uri: 'joins://guide', name: 'AUTHORING.md', title: 'Authoring guide', description: 'Authoring guide served by joins_guide.', mimeType: 'text/markdown' };
const instructions = (): string => {
  const text = fs.readFileSync(GUIDE, 'utf8');
  return `${text.slice(0, text.search(/^## /m)).replace(/^# .*\n/, '').trim()}\n\nCall joins_guide for the full guide, and pass dataset for project preferences.`;
};
const MAX_DISCOVERED = 20;
const VALID_DATASET_ID = /^[A-Za-z0-9_-]+$/;
const realOrSelf = (file: string): string => { try { return fs.realpathSync(file); } catch { return file; } };
const nonEmpty = (v: unknown): string | undefined => typeof v === 'string' && v.trim() ? v.trim() : undefined;
const lookupKey = (map: unknown, key: string): unknown => {
  if (!isObject(map)) return undefined;
  const hit = Object.hasOwn(map, key) ? key : Object.keys(map).find(k => k.toLowerCase() === key.toLowerCase());
  return hit !== undefined ? map[hit] : undefined;
};
function collectKnowledgeFiles(folder: string): { entries: Array<{ name: string; path: string }>; warnings: string[] } {
  const entries: Array<{ name: string; path: string }> = [], warnings: string[] = [], visited = new Set<string>();
  let omittedWarnings = 0;
  const warn = (msg: string): void => { if (warnings.length < MAX_DISCOVERED) warnings.push(msg); else omittedWarnings++; };
  const walk = (dir: string, prefix: string): void => {
    let realDir: string, dirents: fs.Dirent[];
    try { realDir = fs.realpathSync(dir); } catch { warn(`Knowledge folder could not be read: ${dir}`); return; }
    if (visited.has(realDir)) return;
    visited.add(realDir);
    try { dirents = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); }
    catch { warn(`Knowledge folder could not be listed: ${dir}`); return; }
    for (const d of dirents) {
      if (d.name.startsWith('.')) continue;
      const rel = prefix ? `${prefix}/${d.name}` : d.name, full = path.join(dir, d.name);
      let stat: fs.Stats;
      try { stat = fs.statSync(full); } catch { warn(`Broken or unreadable knowledge link: ${rel}`); continue; }
      if (stat.isDirectory()) walk(full, rel);
      else if (stat.isFile()) entries.push({ name: rel, path: realOrSelf(full) });
    }
  };
  if (fs.existsSync(folder)) walk(folder, '');
  if (omittedWarnings > 0) warnings.push(`${omittedWarnings} more knowledge discovery warning${omittedWarnings === 1 ? '' : 's'} omitted.`);
  return { entries, warnings };
}
function resolveKnowledge(requestedName: string, stateRoot: string): { graphDataset: string | null; knowledge: Json } {
  const root = path.join(stateRoot, 'knowledge'), indexPath = path.join(root, 'index.json'), warnings: string[] = [];
  let index: Json | null = null;
  if (fs.existsSync(indexPath)) {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      if (isObject(raw)) index = raw; else warnings.push(`Knowledge index ${indexPath} is not a JSON object.`);
    } catch (error) { warnings.push(`Knowledge index ${indexPath} could not be parsed: ${(error as Error).message}`); }
  }
  const resolvedKey = nonEmpty(lookupKey(index?.['aliases'], requestedName)) ?? requestedName;
  const rawEntry = lookupKey(index?.['projects'], resolvedKey) ?? lookupKey(index?.['projects'], requestedName);
  const entry = isObject(rawEntry) ? rawEntry : null;
  const candidate = nonEmpty(entry?.['dataset']) ?? resolvedKey, validId = (id: string): boolean => VALID_DATASET_ID.test(id);
  const graphDataset = validId(requestedName) && !readGraphState(requestedName).missingStore ? requestedName
    : validId(candidate) ? candidate : validId(requestedName) ? requestedName : null;
  if (graphDataset === null && entry === null) throw new Error(`dataset ${requestedName} is not a dataset id`);
  let folder = validId(resolvedKey) ? path.join(root, resolvedKey) : graphDataset !== null ? path.join(root, graphDataset) : null;
  const configured = nonEmpty(entry?.['folder']);
  if (configured) {
    const target = path.resolve(root, configured);
    if (isInside(target, root)) folder = target; else warnings.push(`Ignored knowledge folder outside the session knowledge root: ${configured}`);
  }
  const entryWarnings = Array.isArray(entry?.['warnings']) ? entry['warnings'].map(nonEmpty).filter((w): w is string => Boolean(w)) : [];
  const discovered = folder ? collectKnowledgeFiles(folder) : { entries: [], warnings: [] };
  warnings.push(...entryWarnings, ...discovered.warnings);
  const links: Json[] = [], seen = new Set<string>();
  let validLinks = 0, discoveredListed = 0, omittedLinks = 0;
  for (const raw of Array.isArray(entry?.['links']) ? entry['links'] as unknown[] : []) {
    const rawPath = isObject(raw) ? nonEmpty(raw['path']) : undefined;
    if (!isObject(raw) || !rawPath) continue;
    const target = path.resolve(root, rawPath), role = nonEmpty(raw['role']), name = nonEmpty(raw['name']);
    if (fs.existsSync(target)) { validLinks++; seen.add(realOrSelf(target)); }
    else warnings.push(`Knowledge link target does not exist: ${target}`);
    links.push({ ...(role ? { role } : {}), ...(name ? { name } : {}), path: target });
  }
  for (const file of discovered.entries) {
    if (seen.has(file.path)) continue;
    seen.add(file.path); validLinks++;
    if (discoveredListed < MAX_DISCOVERED) { discoveredListed++; links.push(file); } else omittedLinks++;
  }
  if (omittedLinks > 0) warnings.push(`Showing ${discoveredListed} of ${discoveredListed + omittedLinks} discovered knowledge files (${omittedLinks} omitted).`);
  if (graphDataset === null && !entryWarnings.length && !links.length) throw new Error(`dataset ${requestedName} is not a dataset id`);
  if (graphDataset !== null && !discovered.entries.length && !validLinks && !warnings.length) warnings.push(`No project knowledge files found for ${requestedName} in ${folder ?? root}.`);
  const knowledge: Json = {
    ...(folder ? { folder } : {}), files: discovered.entries.length, ...(resolvedKey !== requestedName ? { resolved: resolvedKey } : {}),
    links, ...(omittedLinks > 0 ? { omittedLinks } : {}), warnings: [...new Set(warnings)],
  };
  return { graphDataset, knowledge };
}
function preferences(name: string): Json {
  const { graphDataset, knowledge } = resolveKnowledge(name, stateLayout(path.resolve(import.meta.dirname, '..')).root);
  if (graphDataset === null) return { dataset: name, rev: 0, knowledge, acceptances: [], sharedValues: {}, protectedCameras: [] };
  const graph = readGraph(graphDataset);
  const protectedCameras = [
    ...Object.entries(graph.presentation.chapters ?? {}).map(([chapter, c]) => ({ chapter, camera: c.camera })),
    ...Object.entries(graph.presentation.steps ?? {}).map(([step, c]) => ({ step, camera: c.camera })),
  ].filter(c => c.camera?.protected !== undefined).map(({ camera, ...at }) => ({ ...at, ...camera }));
  return {
    dataset: graphDataset, ...(name !== graphDataset ? { requestedDataset: name } : {}), rev: graph.rev, knowledge, acceptances: graph.acceptances ?? [],
    sharedValues: Object.fromEntries(Object.entries(graph.vars ?? {}).map(([key, v]) => [key, { value: v.value, why: v.why }])), protectedCameras,
  };
}

const GEOMETRY_OP_SET = new Set<string>(GEOMETRY_OPS);
const PRESENTATION_OP_SET = new Set<string>(PRESENTATION_OPS);
const actionSpec = (field: 'mode' | 'op', domain: string, allowed: readonly string[], set: ReadonlySet<string> = new Set(allowed), hint?: string) =>
  ({ field, domain, allowed, set, ...(hint ? { hint } : {}) });
const ACTIONS: Record<string, ReturnType<typeof actionSpec>> = {
  joins_read: actionSpec('mode', 'read', READ_MODES),
  joins_geometry: actionSpec('op', 'geometry', GEOMETRY_OPS, GEOMETRY_OP_SET, ' (or queries[])'),
  joins_edit: actionSpec('op', 'edit', EDIT_OPS),
  joins_presentation: actionSpec('op', 'presentation', [...PRESENTATION_OPS, 'batch']),
  joins_verify: actionSpec('mode', 'verify', VERIFY_MODES),
};
const annotations = (tool: ToolSpec): Json => ({ readOnlyHint: tool.readOnly, destructiveHint: !tool.readOnly, idempotentHint: true, openWorldHint: false });

const MODERN_VERSIONS = ['2026-07-28'];
const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const VERSIONS = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];
const VERSION = 'io.modelcontextprotocol/protocolVersion';
const CLIENT_CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities';
const SERVER_INFO = { name: 'monolith-joins', version: '1' };
const CAPABILITIES = { tools: {}, resources: {} };
const LIGHTWEIGHT_METHODS = new Set(['initialize', 'ping', 'server/discover', 'tools/list', 'resources/list', 'resources/templates/list', 'resources/read']);

type Id = string | number;
const send = (message: Json): void => { process.stdout.write(JSON.stringify(message) + '\n'); };
const fail = (id: Id | undefined, code: number, message: string, data?: unknown): void =>
  send({ jsonrpc: '2.0', ...(id === undefined ? {} : { id }), error: { code, message, ...(data === undefined ? {} : { data }) } });

const TRACE_FILE = process.env['JOINS_MCP_TRACE_FILE'] ?? '';
if (TRACE_FILE) fs.writeFileSync(TRACE_FILE, '', { flag: 'a' });
const pending = new Set<Id>();
const cancelled = new Set<Id>();
const inflight = new Set<Promise<void>>();
const workQueue: Array<{ id: Id; method: string; params: Json }> = [];
const track = (promise: Promise<void>): void => {
  inflight.add(promise);
  void promise.finally(() => {
    inflight.delete(promise);
  });
};
const defer = (fn: () => Promise<void>): Promise<void> => new Promise(resolve => {
  setImmediate(() => {
    void fn().finally(resolve);
  });
});

function progressHooks(id: Id, token: unknown): Parameters<typeof handle>[1] {
  if (token === undefined) return {};
  let progress = 0, catalogEvents = 0;
  return {
    onProgress: p => {
      if (p.phase === 'catalog') catalogEvents = 2 * p.catalogTotal;
      progress++;
      const seconds = (n: number): string => `${Math.round(n / 100) / 10} s`;
      const message = p.phase === 'compile' ? `compile: ${p.step} done, ${seconds(p.ms)}`
        : p.phase === 'look' ? `look: ${p.sample} shot and reviewed (${p.done}/${p.total}), so far in ${p.manifest}`
          : p.phase === 'catalog' ? `CAD catalog ${p.catalogDone}/${p.catalogTotal} (${p.family}): ${p.status}, ${seconds(p.ms)}`
            : `${p.join} (${p.family}): ${p.status}${p.cached ? ', kept' : ''}, ${seconds(p.ms)}`;
      const total = p.phase === 'compile' ? undefined : Math.max(progress, p.total + catalogEvents);
      if (!cancelled.has(id)) send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress, ...(total !== undefined ? { total } : {}), message } });
    },
  };
}

const badAction = (op: string, message: string, alternatives: readonly string[]) =>
  ({ ok: false as const, op, refused: true as const, problems: [{ code: 'BAD_SHAPE', message, alternatives: [...alternatives] }] });

function resolveDispatch(name: string, request: Json): { req: Json & { op: string }; camera?: true } | { error: Json } {
  if (name === 'joins_camera') return { req: { ...request, op: 'camera' }, camera: true };
  const { mode: _mode, op: _op, storeOnly, ...rest } = request;
  if (name === 'joins_build') return { req: storeOnly === true ? { ...rest, op: 'compile', write: true } : { ...rest, op: 'build' } };
  const spec = ACTIONS[name];
  if (!spec) return { error: badAction(name, `unknown tool ${name}`, TOOLS.map(t => t.name)) };
  const picked = typeof request[spec.field] === 'string' ? request[spec.field] as string : '';
  if (!spec.set.has(picked)) return { error: badAction(spec.domain, `${name} requires ${spec.field} in: ${spec.allowed.join(', ')}${spec.hint ?? ''}`, spec.allowed) };
  if (name === 'joins_presentation' && picked === 'batch') {
    const subOps = request['ops'];
    if (!Array.isArray(subOps) || !subOps.length) return { error: badAction('presentation', 'joins_presentation batch requires non-empty ops[]', PRESENTATION_OPS) };
    for (const item of subOps) {
      const subOp = isObject(item) ? String(item['op'] ?? '') : '';
      if (!PRESENTATION_OP_SET.has(subOp)) return { error: badAction('presentation', `joins_presentation batch only accepts presentation ops (${PRESENTATION_OPS.join(', ')}), got ${subOp || 'missing op'}. Use joins_edit for structural writes.`, PRESENTATION_OPS) };
    }
  }
  if (name === 'joins_verify' && picked === 'compile') {
    if (rest['write'] === true) return { error: badAction('verify', 'joins_verify is read-only. Use joins_build with storeOnly: true to write the compile report.', ['joins_build']) };
    return { req: { ...rest, op: picked, write: false } };
  }
  return { req: { ...rest, op: picked } };
}

function extractImage(answer: Json, index?: number): { sanitized: Json; block: Json | null } {
  const image = isObject(answer['image']) ? answer['image'] : null;
  if (!image) return { sanitized: answer, block: null };
  const note = index === undefined ? 'the PNG is the next content block' : `PNG at image content block #${index}`;
  return {
    sanitized: { ...answer, image: { legend: image['legend'], scaleMmPerPixel: image['scaleMmPerPixel'], ...(index === undefined ? {} : { imageIndex: index }), note } },
    block: { type: 'image', data: image['data'], mimeType: image['mimeType'] },
  };
}

async function handleGeometryBatch(
  id: Id, request: Json, hooks: Parameters<typeof handle>[1], reply: (result: Json) => void, replyError: (payload: Json) => void,
): Promise<void> {
  if (request['op'] !== undefined) {
    replyError(badAction('geometry', 'joins_geometry takes either op or queries[], not both', GEOMETRY_OPS));
    return;
  }
  if (!Array.isArray(request['queries']) || !request['queries'].length) {
    replyError(badAction('geometry', 'joins_geometry queries[] must be a non-empty array', GEOMETRY_OPS));
    return;
  }
  const shared: Json = { ...(request['config'] !== undefined ? { config: request['config'] } : {}), ...(request['at'] !== undefined ? { at: request['at'] } : {}) };
  const validated: (Json & { op: string })[] = [];
  for (const raw of request['queries'] as unknown[]) {
    const q = isObject(raw) ? raw : null, picked = q && typeof q['op'] === 'string' ? q['op'] : '';
    if (!q || !GEOMETRY_OP_SET.has(picked)) {
      replyError(badAction('geometry', `each query in joins_geometry queries[] requires op in: ${GEOMETRY_OPS.join(', ')}`, GEOMETRY_OPS));
      return;
    }
    if (q['dataset'] !== undefined && q['dataset'] !== request['dataset']) {
      replyError(badAction('geometry', 'queries[] items cannot override the top-level dataset', GEOMETRY_OPS));
      return;
    }
    validated.push({ ...shared, ...q, dataset: request['dataset'], op: picked });
  }
  const results: Json[] = [], images: Json[] = [];
  for (const q of validated) {
    if (cancelled.has(id)) return;
    const { sanitized, block } = extractImage(await handle(q, hooks), images.length);
    if (block) images.push(block);
    results.push(sanitized);
  }
  const ok = results.every(r => r['ok'] === true);
  reply({ content: [{ type: 'text', text: JSON.stringify({ ok, op: 'geometry', results }) }, ...images], isError: !ok });
}

async function onRequest(id: Id, method: string, params: Json): Promise<void> {
  if (method === 'initialize') {
    const asked = params['protocolVersion'];
    send({ jsonrpc: '2.0', id, result: { protocolVersion: typeof asked === 'string' && LEGACY_VERSIONS.includes(asked) ? asked : LEGACY_VERSIONS[0], capabilities: CAPABILITIES, serverInfo: SERVER_INFO, instructions: instructions() } });
    return;
  }
  const meta = isObject(params['_meta']) ? params['_meta'] : {};
  const named = VERSION in meta || CLIENT_CAPABILITIES in meta;
  const version = meta[VERSION];
  const capabilities = meta[CLIENT_CAPABILITIES];
  if (named || method === 'server/discover') {
    if (typeof version !== 'string' || !isObject(capabilities)) {
      fail(id, -32602, `Invalid params: _meta names ${VERSION} and ${CLIENT_CAPABILITIES}`);
      return;
    }
    if (!VERSIONS.includes(version)) {
      fail(id, -32022, 'Unsupported protocol version', { supported: VERSIONS, requested: version });
      return;
    }
  }
  const modern = method === 'server/discover' || (named && MODERN_VERSIONS.includes(String(version)));
  const reply = (result: Json, cacheable = false): void => {
    if (!cancelled.has(id)) send({ jsonrpc: '2.0', id, result: modern ? { resultType: 'complete', ...result, ...(cacheable ? { ttlMs: 0, cacheScope: 'private' } : {}), _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO } } : result });
  };
  if (method === 'server/discover') {
    reply({ supportedVersions: VERSIONS, capabilities: CAPABILITIES, instructions: instructions() }, true);
    return;
  }
  if (method === 'ping' && !modern) {
    reply({});
    return;
  }
  if (method === 'tools/list') {
    reply({ tools: TOOLS.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: annotations(t) })) }, true);
    return;
  }
  if (method === 'resources/list') {
    reply({ resources: [GUIDE_RESOURCE] }, true);
    return;
  }
  if (method === 'resources/templates/list') {
    reply({ resourceTemplates: [] }, true);
    return;
  }
  if (method === 'resources/read') {
    if (params['uri'] !== GUIDE_RESOURCE.uri) {
      fail(id, modern ? -32602 : -32002, 'Resource not found', { uri: params['uri'] });
      return;
    }
    reply({ contents: [{ uri: GUIDE_RESOURCE.uri, mimeType: GUIDE_RESOURCE.mimeType, text: fs.readFileSync(GUIDE, 'utf8') }] }, true);
    return;
  }
  if (method !== 'tools/call') {
    fail(id, -32601, `unknown method ${method}`);
    return;
  }
  const name = params['name'], request = params['arguments'] ?? {};
  if (typeof name !== 'string' || !isObject(request)) {
    fail(id, -32602, 'Invalid params for tools/call: name is a string and arguments an object');
    return;
  }
  if (!TOOLS.some(t => t.name === name)) {
    fail(id, -32602, `unknown tool ${name}`);
    return;
  }
  if (TRACE_FILE) fs.appendFileSync(TRACE_FILE, `${name}\n`);
  if (name === 'joins_guide') {
    const guide = fs.readFileSync(GUIDE, 'utf8'), project = request['dataset'];
    try {
      reply({ content: [{ type: 'text', text: typeof project === 'string' ? `${guide}\n## Preferences of ${project}\n\n${JSON.stringify(preferences(project), null, 1)}\n` : guide }] });
    }
    catch (error) {
      reply({ content: [{ type: 'text', text: `no preferences for ${String(project)}: ${(error as Error).message}` }], isError: true });
    }
    return;
  }
  const replyError = (payload: Json): void => reply({ content: [{ type: 'text', text: JSON.stringify(payload) }], isError: true });
  const hooks = progressHooks(id, meta['progressToken']);
  if (name === 'joins_geometry' && request['queries'] !== undefined) {
    await handleGeometryBatch(id, request, hooks, reply, replyError);
    return;
  }
  const routed = resolveDispatch(name, request);
  if ('error' in routed) {
    replyError(routed.error);
    return;
  }
  const answer = await handle(routed.req, hooks);
  const { sanitized, block } = extractImage(answer);
  const frames = routed.camera && Array.isArray(answer['frames'])
    ? (answer['frames'] as Json[]).map(frame => ({ type: 'image', data: fs.readFileSync(String(frame['png'])).toString('base64'), mimeType: 'image/png' })) : [];
  try {
    reply({ content: [{ type: 'text', text: JSON.stringify(sanitized) }, ...(block ? [block] : []), ...frames], isError: !answer.ok });
  }
  finally { if (routed.camera) discardRenderOutput(String(answer['directory'] ?? '')); }
}

const flushStdout = (): Promise<void> => new Promise(resolve => {
  if (process.stdout.writableEnded || process.stdout.destroyed) {
    resolve();
    return;
  }
  const done = (): void => {
    process.stdout.off('error', done);
    resolve();
  };
  process.stdout.once('error', done);
  process.stdout.write('', done);
});

const cliArgs = takePluginsOption(takeProjectsOption(process.argv.slice(2)));
if (cliArgs.includes('--help') || cliArgs.includes('-h')) {
  process.stdout.write('usage: node scripts/joins_mcp.ts [--projects <folder>...] [--plugins <folder>...]\n');
  await flushStdout();
  process.exit(0);
}
await ensureNodePluginsLoaded();

async function executeRequest(id: Id, method: string, params: Json): Promise<void> {
  try { if (!cancelled.has(id)) await onRequest(id, method, params); }
  catch (error: unknown) { if (!cancelled.has(id)) fail(id, -32603, String(error)); }
  finally {
    pending.delete(id);
    cancelled.delete(id);
  }
}

let drainPromise: Promise<void> | null = null;
function scheduleDrain(): void {
  if (drainPromise) return;
  drainPromise = defer(async () => {
    try {
      while (workQueue.length) {
        const next = workQueue.shift();
        if (next) await executeRequest(next.id, next.method, next.params);
      }
    }
    finally {
      drainPromise = null;
      if (workQueue.length) scheduleDrain();
    }
  });
  track(drainPromise);
}

const lines = readline.createInterface({ input: process.stdin });
lines.on('line', line => {
  if (!line.trim()) return;
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch {
    fail(undefined, -32700, 'Parse error: Invalid JSON');
    return;
  }
  const message = isObject(parsed) ? parsed : {};
  const id = message['id'];
  const method = message['method'];
  const params = message['params'] ?? {};
  const readable = typeof id === 'string' || typeof id === 'number' ? id : undefined;
  if (method === undefined && id !== undefined && ('result' in message || 'error' in message)) return;
  if (message['jsonrpc'] !== '2.0' || typeof method !== 'string' || (id !== undefined && readable === undefined)) {
    fail(readable, -32600, 'Invalid request: one JSON-RPC 2.0 request object per line, with a method and a string or number id');
    return;
  }
  if (readable === undefined) {
    const cancels = isObject(params) ? params['requestId'] : undefined;
    if (method === 'notifications/cancelled' && (typeof cancels === 'string' || typeof cancels === 'number') && pending.has(cancels)) {
      const queuedAt = workQueue.findIndex(entry => entry.id === cancels);
      if (queuedAt >= 0) {
        workQueue.splice(queuedAt, 1);
        pending.delete(cancels);
      } else cancelled.add(cancels);
    }
    return;
  }
  if (!isObject(params)) {
    fail(readable, -32602, 'Invalid params: params is an object');
    return;
  }
  pending.add(readable);
  if (LIGHTWEIGHT_METHODS.has(method)) {
    track(defer(() => executeRequest(readable, method, params)));
    return;
  }
  workQueue.push({ id: readable, method, params });
  scheduleDrain();
});
lines.on('close', () => {
  void (async () => {
    while (inflight.size) await Promise.all([...inflight]);
    closeReads();
    await Promise.all([closeSession(), closeRender()]);
    await flushStdout();
    process.exit(0);
  })();
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] as const) {
  process.on(signal, () => {
    killSession();
    killReads();
    void closeRender().finally(() => process.exit(130));
  });
}
