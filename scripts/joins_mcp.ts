import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { closeRender, discardRenderOutput } from '../server/joins/render.ts';
import { handle } from '../server/joins/api.ts';
import { closeSession, killSession } from '../server/joins/geometry.ts';
import { closeReads, killReads } from '../server/joins/reads.ts';
import { enableBackgroundProof } from '../server/joins/proof.ts';
import { readGraph } from '../server/joins/store.ts';
import { stateLayout } from '../server/studio_local_state.ts';
import { areaFolderRel, takeProjectsOption } from '../server/project_files.ts';

const SEQUENCE_DOCUMENT = `${areaFolderRel('sequence')}<dataset>.json`;

v8.setFlagsFromString('--heap-growing-percent=25');

enableBackgroundProof();

type Json = Record<string, unknown>;

const dataset = { type: 'string', description: 'Dataset id' };
const expectedRev = { type: 'number', description: 'Last read graph revision (stale refused)' };
const editExpectedRev = {
  type: 'number',
  description: 'Revision guard (stale refused): graph rev for graph writes, joins_read mode:"facts" rev for declare-deflection/remove-deflection, or joins_read mode:"facts" omissionsRev for declare-omission/remove-omission',
};
const reason = { type: 'string', description: 'Physical purpose or presentation intent' };
const replaceIntent = { type: 'boolean', description: 'Replace protected intent' };
const config = { description: 'Config(s): param object, sample label, family, or list. Default: all evaluated samples (unevaluated -> UNEVALUATED).' };
const selector = {
  description: 'Parts by CAD name across configs (* for size): {name: glob, in?: glob|[globs] over ancestor subassemblies, parent?: immediate subassembly glob, count?, side?, seatedIn?, along?, with?, supplied?}, "@position", bare glob, or {occ: [ids]}. side (join/tool input or carrier/axis stack entry): "base:+x"|"base:+x-y"|"base:x,y,z" in base part frame, keeps parts whose seat centre is on the positive side of base centre. seatedIn: {name, in?, parent?} keeps parts seated in a bore/pocket of that part (not merely touching). along: "x"|"y"|"z" keeps parts whose unique longest world extent (>0.1 mm margin) runs along that axis (empty across all configs -> FILTER_EMPTY). with: [name selectors] (base/input part only) binds factory-seated parts rigidly to it. supplied: [name selectors] (base/input part only) binds connected bodies of a supplied-whole assembly rigidly across subassemblies via touching seat boxes, never through another selected instance.',
};
const readConfig = { description: 'One config: sample label, params, or family (reference sample). Default: first sample.' };
const readAt = { description: 'State: join id or {join, instance?, moment?: "arrival"|"before"|"after"}. Omitted: whole config at seats.' };
const part = { description: 'Part: occ_... id, CAD name glob, {name, in?, parent?, occ?}, or "@position"' };
const direction = { description: '"+x".."-z", [x,y,z] (CAD root), or fastener "head"|"-head"|"axis"|"-axis"' };

const join = {
  type: 'object',
  description: [
    'v2 join: {id?, verb?: join|given|reference|inspect|actuate|unscrew|retighten|prepare|tool|push|smart, base?: {part: selector}|{result: joinId|branch, count?, in?, origin?: selector},',
    'inputs?: [{part: selector (may add side: "base:<dir>") | result: joinId | stack: [selectors, deepest first], count?, in?, origin?, carrier?, axis?, screw?, threadedInto?, threadedOnto?, leave?, how: {kind: place|screw|stack|slide|path, dir?: "+x".."-z"|diagonal|"outward"|"inward"|"axis"|"base:<dir>"|[x,y,z], distance?: mm, spread?: mm, via?: ([x,y,z]|[{dir,distance},...])[] (start first, e.g. [[{dir:"+z",distance:20}],[{dir:"+x",distance:10}]], result paths may start with {from:"start",at:[x,y,z]} pickup offsets, seat is implicit last), open?: {axis,through,angle}, align?: {axis,pivot,angle}, rock?: {axis,pivot:{part,point|at},angle,coupled?:true|"entry"}, slideIn?: boolean}, together?, blind?, held?: boolean|"threaded", short?: mm}],',
    'parts?: [selectors] (reference/inspect/unscrew/retighten/push/partial actuate, takes side:"base:<dir>" when based), distance? (unscrew/retighten), motion? (actuate: {kind:translate,dir,distance}|{kind:hinge,axis,through,angle}|{kind:turn,axis,pivot,angle}, optional when:{axis:val|[vals]}), operations? (prepare: [{id,faces:[{part,groups:[joins_geometry op:"faces" ids]}],when?}]), returns?, name?, chapter?, walk?: "early"|{after: joinId},',
    'rests?: {face: TOP|BOTTOM|FRONT|BACK|LEFT|RIGHT, reason}|{hand: true, reason} (hand: held in air, no bench plane, declare per join), workingFrame?: {axis,pivot,angle,offset?}|{offset} (unit first join, CAD mm), source?, intent?: {reason?,notes?,acceptances?:[{code:"SWEEP_COLLISION",identity,reason}]}}.',
    'Reverse authoring only: unjoined parts form implicit base {result:"rest"} (or empty given). Each removal takes inputs off rest (outward how), insert earlier removals via joins_edit op:"move" {id, after:"rest"}. Removed units stay at removal end for disassembly. Givens with parts or disconnected unit chains/instances emit REVERSE_AUTHORING_REQUIRED. Migrate forward graphs using rest/part bases plus with/supplied/seatedIn (check migration.todo and joins_read mode:"part" placements[].seated).',
    'A base naming copies creates one instance per part. Results are taken as whole instances via count, in, or origin (single-instance binding), never occurrence filters. Copies, visibility, and motion are derived.',
    'A stationary step in the middle of a unit\'s build is an inspect ({verb:"inspect", base:{result}, parts, operations?}). Without base it borrows parts on the bench. retighten and prepare continue their base result the same way (prepare faces use joins_geometry op:"faces" ids).',
    'Input count/in/origin select whole instances only, spread is for stacks. threadedInto (headed screw on screw or held:true place) and threadedOnto (headless threaded part on screw with explicit axial how.dir) declare coaxial mating threads without waiving clearance. Stacks play as magazines with spread along carrier (present shaft/bore) or axis ({dir, through:{part,at|point}}), optional terminal screw, deepest first. Without carrier/axis last entry is screw and side is refused. Double-ended shafts use two stacks with side:"base:<dir>", count asserts quantity.',
    'how.rock starts tilted, lowers, and pivots into seat (coupled turns on final leg, "entry" with >=2 via waypoints and slideIn:true tilts on first leg and slides flat in, only final turn excuses bounded flexure, use place/slide/path without open/align).',
    'tool puts render-only stand-ins pushed out on install (reverse last leg or straight leave). push drives short inputs home (retighten drives short screws home, held:"threaded" drives into receiver before clamped members arrive). smart ({verb:"smart",descriptor,initial,chapter,initialVisible?}) declares initial smart state. Directions are CAD root mm (Z up), never write full from/to poses.',
    'Presentation is separate via joins_presentation (set-text, set-camera, set-teaching, set-label, set-narration, set-presentation). Every graph write requires reason.',
  ].join(' '),
  examples: [
    { id: 'tap', verb: 'prepare', base: { part: 'Base' }, operations: [{ id: 'tap_holes', faces: [{ part: 'Base', groups: ['fg_tap'] }] }] },
    { id: 'drill', verb: 'prepare', base: { result: 'tap' }, operations: [{ id: 'drill_holes', faces: [{ part: 'Base', groups: ['fg_drill'] }] }] },
    { id: 'check', verb: 'inspect', base: { result: 'drill' }, parts: ['Base'] },
  ],
};

const rule = (key: 'mode' | 'op', value: string, required: string[]): Json => ({
  properties: { [key]: { const: value } },
  ...(required.length ? { required } : {}),
});

const READ_MODES = ['graph', 'walk', 'inventory', 'facts', 'configuration', 'catalog', 'part', 'uses', 'motions', 'brief', 'scene', 'ops'] as const;
const GEOMETRY_OPS = ['distance', 'neighbours', 'obstruction', 'features', 'section', 'brep', 'free-directions', 'rest-faces', 'faces', 'geometry-status'] as const;
const EDIT_OPS = ['add', 'edit', 'delete', 'move', 'batch', 'set-var', 'set-position', 'set-covers', 'set-acceptance', 'declare-deflection', 'remove-deflection', 'declare-omission', 'remove-omission', 'renumber', 'seed', 'evaluate'] as const;
const PRESENTATION_OPS = ['set-camera', 'set-text', 'set-label', 'set-teaching', 'set-narration', 'set-presentation'] as const;
const VERIFY_MODES = ['check', 'invariants', 'gate', 'report', 'compile'] as const;

const deflectionInto = {
  type: 'array',
  items: {
    oneOf: [
      { type: 'string' },
      { type: 'object', properties: { pattern: { type: 'string', minLength: 1 }, maxMm: { type: 'number', exclusiveMinimum: 0 } }, required: ['pattern', 'maxMm'], additionalProperties: false },
    ],
  },
  description: 'Partner patterns or {pattern, maxMm} (entry overrides declaration maxMm)',
};

interface ToolSpec {
  name: string;
  description: string;
  readOnly: boolean;
  destructive: boolean;
  inputSchema: Json;
}

const TOOLS: ToolSpec[] = [
  {
    name: 'joins_guide',
    description: 'Read AUTHORING.md before authoring any project (tooling scope, loop, rules). Pass dataset to append that project\'s knowledge folder and stored preferences (acceptances, shared values, protected cameras, covered configs). Call this first before inspecting or editing a guide.',
    readOnly: true,
    destructive: false,
    inputSchema: { type: 'object', properties: { dataset: { ...dataset, description: 'Optional dataset id to append project preferences' } }, required: [] },
  },
  {
    name: 'joins_read',
    description: [
      'Read-only graph, CAD catalog, and dossier views (no mutations). Use joins_geometry for B-rep/clearance reads and joins_verify for sweeps or gates.',
      'Modes -> fields:',
      'graph (dataset): compact join graph, rev, walk, compiled chapter order (authoritative over presentation.chapterOrder), standing problems, project-wide acceptances, covered parts per config, and per-family proof status (proven/collision/unchecked/pending).',
      'walk (dataset): derived reader steps in order with chapters, families, and samples.',
      'inventory (dataset, config?, filter?): CAD inventory grouped by subassembly kind (3-digit sizes as *): member names, max count, hardware flag, and per-config instance counts (default covered configs, "all" for every).',
      'facts (dataset): declared flexures/springs (with rev for deflection ops), omissions (with omissionsRev for omission ops), and fastener/connection counts.',
      'configuration (dataset): design families, dimensions, evaluated samples, per-family checkedAt sample, and declared covers.',
      'catalog (dataset, config?, name?, in?, parent?): CAD part names at one config with counts, subassembly paths, sizes, and joined counts for writing selectors.',
      'part (dataset, part, config?, limit?): part dossier by CAD name glob or occ id: occurrences, size, facts (fastener axis/head, insertion dir, deflection/omission, connections), configs, joins and titles, shared vars, accepted findings, and per-unit placements (carrier shaft/side, pocket part, seated/seatedIn selectors).',
      'uses (dataset, join?, var?, limit?, cursor?): advisory view of shared values and peer joins (camera/rests/distance/spread/rock vs peers, candidates, camera links, var refs, paged).',
      'motions (dataset, ids?, chapter?, config?): per-config resolved joins: instances, identity classes, first-instance input kinds/dirs/distances/legs, and class diffs (default first config).',
      'brief (dataset, join, config?, geometry?, bench?, timeoutMs?): per-config join brief for an existing id or proposed join (parts, seats, fastener facts, connections, present parts, derived arrivals, suggestions, geometry:true adds OpenCascade free directions).',
      'scene (dataset, config, meshes?): parametric scene for one config (Builder code, sample label, params, or family): posed reference parts and stretched solids (meshes:false returns counts only).',
      'ops (): list underlying API operations.',
    ].join(' '),
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: [...READ_MODES], description: 'Read view to return' },
        dataset,
        config: { ...config, description: 'Config(s) or one config for catalog/scene. ' + config.description },
        filter: { type: 'string', description: 'inventory: subassembly name glob' },
        name: { type: 'string', description: 'catalog: CAD name glob (default *)' },
        in: { description: 'catalog: ancestor subassembly glob(s)' },
        parent: { type: 'string', description: 'catalog: immediate subassembly glob' },
        part: { type: 'string', description: 'part: CAD name glob or occurrence id' },
        join: { description: 'brief: join id or proposed join object, or uses: join id' },
        var: { type: 'string', description: 'uses: shared var name' },
        ids: { type: 'array', items: { type: 'string' }, description: 'motions: join ids' },
        chapter: { type: 'string', description: 'motions: chapter joins in walk order (instead of ids)' },
        geometry: { type: 'boolean', description: 'brief: true adds OpenCascade free directions' },
        bench: { type: 'boolean', description: 'brief: check free directions among join own parts on bench' },
        timeoutMs: { type: 'number', description: 'brief: deadline ms' },
        meshes: { type: 'boolean', description: 'scene: false returns vertex/triangle counts only' },
        limit: { type: 'number', description: 'part/uses: items per list (part default 40)' },
        cursor: { type: 'number', description: 'uses: pagination cursor' },
      },
      required: ['mode'],
      oneOf: [
        rule('mode', 'graph', ['dataset']),
        rule('mode', 'walk', ['dataset']),
        rule('mode', 'inventory', ['dataset']),
        rule('mode', 'facts', ['dataset']),
        rule('mode', 'configuration', ['dataset']),
        rule('mode', 'catalog', ['dataset']),
        rule('mode', 'part', ['dataset', 'part']),
        rule('mode', 'uses', ['dataset']),
        rule('mode', 'motions', ['dataset']),
        rule('mode', 'brief', ['dataset', 'join']),
        rule('mode', 'scene', ['dataset', 'config']),
        rule('mode', 'ops', []),
      ],
    },
  },
  {
    name: 'joins_geometry',
    description: [
      'Exact CAD B-rep, mesh, clearance, rest-face, and hole-face queries (read-only). Pass one op directly OR batch multiple reads in queries[] in one call (inheriting top-level config/at). Do not use for graph edits or full collision sweeps.',
      'Ops -> fields:',
      'distance (a, b, exact?, config?, at?): min distance (mm, CAD root) between two parts/selectors (nearest pairs first): bounds, contact/overlap, closest points and faces (exact:true adds OCCT B-rep distance).',
      'neighbours (part, within?, dir?, config?, at?): parts within N mm (nearest first) with distance, side axis, and closest points, or with dir parts met moving along dir and travel distance.',
      'obstruction (part|parts, dir?|path?|via?, distance?, all?, config?, at?): measure moving part(s) from seat along dir/path/via: first blocker, travel (atMm, contactFromMm at 0.02 mm), hit face, approach angle, free travel, and seat touches (default distance: clear of all boxes).',
      'features (part, near?, config?): part extents, seat box, cylindrical bores/shafts (axis, diameter, span, arc, end types, wall clearance), and fastener facts (axis, head).',
      'section (plane, around?, radius?, parts?, image?, svg?, config?, at?): 2D plane slice as closed (u,v) mm polylines with plane u/v axes (requires plane.normal plus offset, point, or around part, image:true adds PNG, svg:true adds SVG).',
      'brep (part, other?, near?, touch?, limit?, config?, at?): exact kernel B-rep per solid (volume, CoM, topology counts, closed/valid) and faces largest-first, other returns face pairs within touch mm.',
      'free-directions (part|parts, config?, at?): run obstruction along all 6 CAD axes and fastener head side in one read.',
      'rest-faces (part, with?, tolerance?, band?, minTipDeg?, config?): evaluate bench stability for all 6 gizmo faces (FRONT/BACK/LEFT/RIGHT/TOP/BOTTOM) of part (+ optional with hardware) to pick rests.face (or rests:{hand:true,reason} when none is stable). Reports contact footprint, CoM marginMm, tipDeg, CoM height, nearFootprintMm2 (within band), settledFootprintMm2 (within 3% max extent), ownDown, printBuildPlate (for lone parts), and suggestedRest, ranked by settledFootprintMm2 (default, non-largest requires rests.reason else REST_NOT_LARGEST unless a lone printed part rests on its print build-plate face), stability (minTipDeg), then lower CoM.',
      'faces (part, kind?, limit?, config?): read round holes and their wall face groups (for prepare operations[].faces[].groups) from Builder meshes (no CAD source needed): groups, diameter, depth, shape (through/blind), axis and pose, coaxial screws (diameter, tipBeyondMm, connection), and fit (tap, drill to clearance, clearance).',
      'geometry-status (): stale geometry checks and proof status per join in walk order.',
    ].join(' '),
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        dataset,
        op: { type: 'string', enum: [...GEOMETRY_OPS], description: 'Single geometry query op (mutually exclusive with queries[])' },
        config: readConfig,
        at: readAt,
        part,
        parts: { type: 'array', description: 'obstruction/free-directions: parts moving together (instead of part), or section: filter parts' },
        a: { ...part, description: 'distance: first part' },
        b: { ...part, description: 'distance: second part' },
        exact: { type: 'boolean', description: 'distance: true adds exact OCCT B-rep distance' },
        within: { type: 'number', description: 'neighbours: mm (default 5, max 200)' },
        dir: direction,
        distance: { type: 'number', description: 'obstruction: mm along dir (default until clear)' },
        path: { type: 'array', description: 'obstruction: outward waypoints [x,y,z] or [{dir,distance}] from seat' },
        via: { type: 'array', description: 'obstruction: graph how.via (start first), read outward from seat' },
        all: { type: 'boolean', description: 'obstruction: return all blockers along path' },
        near: { ...part, description: 'features/brep: filter to features or faces near this part' },
        other: { ...part, description: 'brep: second part for contact face pairs' },
        touch: { type: 'number', description: 'brep: contact threshold mm (default 0.02, max 5)' },
        plane: { type: 'object', description: 'section: {normal, offset:mm}|{normal, point:[x,y,z]}|{normal} with around' },
        around: { ...part, description: 'section: part to cut through and window around' },
        radius: { type: 'number', description: 'section: window radius mm (default 15)' },
        image: { type: 'boolean', description: 'section: true adds PNG content block' },
        svg: { type: 'boolean', description: 'section: true adds SVG' },
        with: { description: 'rest-faces: co-seated hardware part(s)/selector(s)' },
        tolerance: { type: 'number', description: 'rest-faces: contact tolerance mm (default 0.02, max 0.5)' },
        band: { type: 'number', description: 'rest-faces: rock band mm for nearFootprintMm2 (default 0.2, max 5)' },
        minTipDeg: { type: 'number', description: 'rest-faces: min tip angle deg for stability (default 10)' },
        kind: { type: 'string', description: 'faces: "hole" (default)' },
        limit: { type: 'number', description: 'brep/faces: max faces, pairs, or holes (default 60)' },
        queries: {
          type: 'array',
          minItems: 1,
          description: 'Batch of geometry queries executed in order (each item takes op plus that op\'s fields without dataset, inheriting top-level config/at)',
          items: { type: 'object', properties: { op: { type: 'string', enum: [...GEOMETRY_OPS] } }, required: ['op'] },
        },
      },
      required: ['dataset'],
      oneOf: [
        rule('op', 'distance', ['op', 'a', 'b']),
        rule('op', 'neighbours', ['op', 'part']),
        rule('op', 'obstruction', ['op']),
        rule('op', 'features', ['op', 'part']),
        rule('op', 'section', ['op']),
        rule('op', 'brep', ['op', 'part']),
        rule('op', 'free-directions', ['op']),
        rule('op', 'rest-faces', ['op', 'part']),
        rule('op', 'faces', ['op', 'part']),
        rule('op', 'geometry-status', ['op']),
        { required: ['queries'] },
      ],
    },
  },
  {
    name: 'joins_edit',
    description: [
      'Mutate the join graph, declarations, revisions, or parametric cache. Graph writes require expectedRev (graph rev) and reason, refuse only malformed input or stale rev, store everything else as findings, and return cross-stage blast radius (affectedStages, staleCameras, stale checks, new stageContinuity breaks, lint, and findings). Use joins_presentation for downstream cameras, titles, labels, and narration.',
      'Ops -> fields:',
      'add (expectedRev, reason, join): add a join at next rev.',
      'edit (expectedRev, reason, id, set, replaceIntent?): edit join fields via set {field: value} (null removes).',
      'delete (expectedRev, reason, id, replaceIntent?): delete an unreferenced join.',
      'move (expectedRev, reason, id, after): re-link a chain member directly after another join. An inspect without a base moved after a join becomes stationary work in its unit (base:{result:after}, walk hint cleared, downstream re-linked).',
      'batch (expectedRev, reason, ops): atomic multi-write transaction at one revision.',
      'set-var (expectedRev, reason, name, type?, value?, why?, from?, replaceIntent?): set/remove (value:null if unused) a named typed shared authoring value referenced via {var:name}. Types: distance, spread, view (receiving part CAD frame, optional mirror:plane|{var} and exemplar from), zoom, ground (rests.face), spacing, plane (YZ|XZ|XY), angle (how.rock.angle), direction (how.dir/path moves incl. base:<axis>). Unresolved refs fall back to default with warning.',
      'set-position (expectedRev, reason, name, selector): name a reusable selector position per config, or remove with null.',
      'set-covers (expectedRev, reason, covers): declare covered configs via family axis values [{axis:val,...}] (null=all). Model, checks, proofs, compile, and camera tools scope to covered configs.',
      'set-acceptance (expectedRev, reason, name, acceptance, replaceIntent?): set/remove (null) a protected project-wide collision acceptance for parts matching components (CAD names/globs), unbounded in depth: {components, reason, by, on (YYYY-MM-DD)}. Reported under acceptedProjectWide in compile, check, gate, and graph. Overwrite/remove requires replaceIntent:true.',
      'declare-deflection (expectedRev=joins_read mode:"facts" rev, component, deflects, into, reason, maxMm?, replace?, broad?, count?): declare flexure/spring deflection into seat along straight approach for declared partners (CAD name patterns *, ?, broad patterns need broad:true + count).',
      'remove-deflection (expectedRev=joins_read mode:"facts" rev, component): remove a deflection declaration by pattern or covered component.',
      'declare-omission (expectedRev=joins_read mode:"facts" omissionsRev, component, duplicates, reason, broad?, count?): declare duplicate CAD representation omitted from guide (counted covered, unjoinable, hidden in Configure, kept in CAD checks, duplicates names joined parts or smart:<descriptor>).',
      'remove-omission (expectedRev=joins_read mode:"facts" omissionsRev, component): remove an omission by pattern or covered component.',
      'renumber (expectedRev, reason?): atomically lift a store revision below the project high-water mark above it, shifting history/receipts by offset (no-op if already above).',
      'seed (file): raise local project revision high-water mark from a served sequence file (_rev/graphRev/joinGraphRev, never lowers, refuses other datasets).',
      'evaluate (config): evaluate and cache one full parametric configuration (minutes, needs JOINS_PARAMETRIC_ROOT and 6 GB free RAM, closes geometry session, runs no checks).',
    ].join(' '),
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: [...EDIT_OPS], description: 'Graph or dataset mutation op' },
        dataset,
        expectedRev: editExpectedRev,
        reason,
        replaceIntent,
        join,
        id: { type: 'string', description: 'edit/delete/move: join id' },
        set: { type: 'object', description: 'edit: field patch {field: value} (null removes)' },
        after: { type: 'string', description: 'move: join id or "rest" to link after' },
        ops: { type: 'array', items: { type: 'object' }, description: 'batch: write requests executed atomically at one rev' },
        name: { type: 'string', description: 'set-var/set-position/set-acceptance: key name' },
        type: { type: 'string', enum: ['distance', 'spread', 'view', 'zoom', 'ground', 'spacing', 'plane', 'angle', 'direction'], description: 'set-var: value type' },
        value: { type: ['number', 'string', 'null'], description: 'set-var: value (null removes if unused)' },
        why: { type: 'string', description: 'set-var: rationale' },
        from: { type: 'string', description: 'set-var: exemplar join id for view vars' },
        selector,
        covers: { type: ['array', 'null'], items: { type: 'object' }, description: 'set-covers: family axis objects [{axis:val,...}] or null for all' },
        acceptance: { type: ['object', 'null'], properties: { components: { type: 'array', items: { type: 'string' } }, reason: { type: 'string' }, by: { type: 'string' }, on: { type: 'string' } }, description: 'set-acceptance: {components, reason, by, on (YYYY-MM-DD)} or null' },
        component: { type: 'string', description: 'declare/remove deflection or omission: CAD part name or pattern (*, ?)' },
        deflects: { type: 'string', enum: ['flexure', 'spring'], description: 'declare-deflection: deflection kind' },
        into: deflectionInto,
        maxMm: { type: 'number', exclusiveMinimum: 0, description: 'declare-deflection: default max overlap depth in mm' },
        replace: { type: 'boolean', description: 'declare-deflection: take over existing declaration components' },
        duplicates: { type: 'array', items: { type: 'string' }, description: 'declare-omission: joined parts or smart:<descriptor> duplicated by component' },
        broad: { type: 'boolean', description: 'declare-deflection/declare-omission: acknowledge broad pattern with count' },
        count: { type: 'number', description: 'declare-deflection/declare-omission: matched component count when broad:true' },
        file: { type: 'string', description: `seed: served ${SEQUENCE_DOCUMENT} path` },
        config: { type: 'object', description: 'evaluate: full parameter map, e.g. {"family":"B","build_x":600,"build_y":600,"build_z":600}' },
      },
      required: ['op', 'dataset'],
      oneOf: [
        rule('op', 'add', ['expectedRev', 'reason', 'join']),
        rule('op', 'edit', ['expectedRev', 'reason', 'id', 'set']),
        rule('op', 'delete', ['expectedRev', 'reason', 'id']),
        rule('op', 'move', ['expectedRev', 'reason', 'id', 'after']),
        rule('op', 'batch', ['expectedRev', 'reason', 'ops']),
        rule('op', 'set-var', ['expectedRev', 'reason', 'name']),
        rule('op', 'set-position', ['expectedRev', 'reason', 'name', 'selector']),
        rule('op', 'set-covers', ['expectedRev', 'reason', 'covers']),
        rule('op', 'set-acceptance', ['expectedRev', 'reason', 'name', 'acceptance']),
        rule('op', 'declare-deflection', ['expectedRev', 'component', 'deflects', 'into', 'reason']),
        rule('op', 'remove-deflection', ['expectedRev', 'component']),
        rule('op', 'declare-omission', ['expectedRev', 'component', 'duplicates', 'reason']),
        rule('op', 'remove-omission', ['expectedRev', 'component']),
        rule('op', 'renumber', ['expectedRev']),
        rule('op', 'seed', ['file']),
        rule('op', 'evaluate', ['config']),
      ],
    },
  },
  {
    name: 'joins_presentation',
    description: [
      'Edit downstream presentation strictly after motion is settled (requires expectedRev and reason, returns affectedCameras carry-over blast radius and zoom-without-focus lint). Use joins_edit for structural or motion changes.',
      'Ops -> fields:',
      'set-camera (id, camera, replaceIntent?): set join camera (unset steps carry prior camera, AUTHORING.md Cameras) or null: {view (gizmo view name, free quaternions refused), cover?:{view (face or face+top edge, @R0/@R180),zoom?,focus?}, zoom, focus:[refs] ([]=all shown), projection?:"orthographic"|"perspective", heads?:{"1"|"class2:1"|"class2:0":{view?,zoom?,focus?,reason}}}. Rested units keep ground up, hand units keep insertion axis level.',
      'set-text (id, title?, heads?, classes?, copies?, body?): set title (first step), heads (later arrivals), classes (other identity classes), copies (remaining-copies step), and body (null clears).',
      'set-label (id, input, label): callout text (1..60 chars or null) for input index, motion, batch:n, or concurrent:n. Empty motion label uses native names/counts.',
      'set-teaching (id, teaching): input teaching order or null: {batches:[[inputIdx,...]], concurrent?:[[batchIdx,...]], magazine?:false, copies?:false (stagger repeats in one train), stops?:true (stop per phase window)}. Copies of one part serialize within a batch/together input, concurrent batches run simultaneously and sweep against each other, cross-config differing stack copies load simultaneously unless split.',
      'set-narration (id, phase?, continues?): set journey phase (Plan|Configure|Download|Prepare|Assemble|Verify) and continues (prior join id, null clears).',
      'set-presentation (presentation, replaceIntent?): guide presentation (null clears): {title?, home?:gizmo view, chapters?:{ch:{camera?,cover?:joinId|{join,scene:"copies"}|list}} (merges per chapter/field, chapters:null clears all), chapterOrder?:[chapters] (respects dependencies), steps?:{joinId:{spacing?:mm|{var},layout?:{offset,rowOffset,columns}}}}. Every move is one 500 ms beat.',
      'batch (ops): atomic batch of presentation ops only at one revision (structural ops refused).',
    ].join(' '),
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: [...PRESENTATION_OPS, 'batch'], description: 'Presentation op or presentation-only batch' },
        dataset,
        expectedRev,
        reason,
        id: { type: 'string', description: 'Join id (for set-camera, set-text, set-label, set-teaching, set-narration)' },
        replaceIntent,
        camera: { description: 'set-camera: {view, cover?, zoom?, focus?, projection?, heads?} or null' },
        title: { type: ['string', 'null'], description: 'set-text: first step title (null clears)' },
        heads: { type: ['array', 'null'], items: { type: 'string' }, description: 'set-text: titles for later arrivals (null clears)' },
        classes: { type: ['array', 'null'], items: { type: 'string' }, description: 'set-text: titles for other identity classes (null clears)' },
        copies: { type: ['string', 'null'], description: 'set-text: remaining-copies step title (null clears)' },
        body: { type: ['string', 'null'], description: 'set-text: step body prose (null clears)' },
        input: { type: ['number', 'string'], description: 'set-label: input index, motion, batch:n, or concurrent:n' },
        label: { type: ['string', 'null'], description: 'set-label: callout text (1..60 chars or null)' },
        teaching: { description: 'set-teaching: {batches, concurrent?, magazine?, copies?, stops?} or null' },
        phase: { type: ['string', 'null'], description: 'set-narration: Plan|Configure|Download|Prepare|Assemble|Verify or null' },
        continues: { type: ['string', 'null'], description: 'set-narration: prior join id or null' },
        presentation: { type: 'object', description: 'set-presentation: {title?, home?, chapters?, chapterOrder?, steps?}' },
        ops: { type: 'array', items: { type: 'object' }, description: 'batch: array of presentation ops only' },
      },
      required: ['op', 'dataset', 'expectedRev', 'reason'],
      oneOf: [
        rule('op', 'set-camera', ['id', 'camera']),
        rule('op', 'set-text', ['id']),
        rule('op', 'set-label', ['id', 'input', 'label']),
        rule('op', 'set-teaching', ['id', 'teaching']),
        rule('op', 'set-narration', ['id']),
        rule('op', 'set-presentation', ['presentation']),
        rule('op', 'batch', ['ops']),
      ],
    },
  },
  {
    name: 'joins_verify',
    description: [
      'Single read-only verification owner (never writes disk). Use joins_camera for framing/shots and joins_build to write the playable sequence.',
      'Modes -> fields:',
      'check (join?, joins?, chapter?, config?, propose?, geometry?, force?, timeoutMs?, arrivalTimeoutMs?): geometry checks per family at checkedAt (OpenCascade bounds + exact B-rep, cached by content, waits for pending background proofs). Seat overlap is info, starting inside a present bore/slot is a start collision reporting depth and needed approach. propose checks hypothetical writes without saving (geometry:false skips sweeps). Progress token streams per-join updates.',
      'invariants (limit?, full?): read-only check of the 6 graph invariants without compiling (v1 graphs refused).',
      'gate (limit?, full?, fullCapMb?): read-only full gate across 6 invariants, in-memory compile, copy guard offences, and compiled guide rules (admitted:true when clean, full:true writes full lists under MONOLITH_EPHEMERAL_DIR).',
      'report (config?): standing problems, warnings, and uncovered parts per family and sample.',
      'compile (report?, rev?, arrivals?): read-only dry-run compile lint (TIGHTEN_ORDER/FASTENER_APPROACH_UNEVEN/SCREW_APPROACH_LONG/FLOATING_STACK/PLAYED_PASS_THROUGH/REST_NOT_LARGEST) or historical rev check (refuses write:true).',
    ].join(' '),
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: [...VERIFY_MODES], description: 'Verification mode' },
        dataset,
        config,
        join: { type: 'string', description: 'check: single join id' },
        joins: { type: 'array', items: { type: 'string' }, description: 'check: join ids to sweep' },
        chapter: { type: 'string', description: 'check: chapter joins in walk order (instead of joins)' },
        propose: { type: 'array', items: { type: 'object' }, description: 'check: hypothetical write requests (add/edit/delete/move/set-position/batch), joins defaults to touched' },
        geometry: { type: 'boolean', description: 'check: false skips sweeps when testing propose' },
        force: { type: 'boolean', description: 'check: re-measure asked sweeps ignoring cache (failed sweeps keep prior cache)' },
        timeoutMs: { type: 'number', description: 'check: total deadline ms (default 600000)' },
        arrivalTimeoutMs: { type: 'number', description: 'check: per-sweep deadline ms (default 600000)' },
        limit: { type: 'number', description: 'invariants/gate: max items per list' },
        full: { type: 'boolean', description: 'invariants/gate: write full lists under MONOLITH_EPHEMERAL_DIR (delete after reading)' },
        fullCapMb: { type: 'number', description: 'gate: max MB cap for full output' },
        report: { type: 'string', enum: ['full', 'summary'], description: 'compile: summary (default) or full' },
        rev: { type: 'number', description: 'compile: past revision to read/regenerate (retired rev refused)' },
        arrivals: { type: 'boolean', description: 'compile: false skips PLAYED_PASS_THROUGH and REST_NOT_LARGEST' },
      },
      required: ['mode', 'dataset'],
      oneOf: [
        rule('mode', 'check', []),
        rule('mode', 'invariants', []),
        rule('mode', 'gate', []),
        rule('mode', 'report', []),
        rule('mode', 'compile', []),
      ],
    },
  },
  {
    name: 'joins_camera',
    description: 'Single read-only camera owner for one join, join ids, or a chapter across 4 modes: data (default, 4:3 visibility/cut measures, provenance, Tier 1 to Tier 2 ranked views, and verdict), shots (4:3 1200x900 START and END role-tinted diagnostic PNGs in auto-pruned 6h temp dir plus verdict), appearance (4:3 untinted real-material START and END PNGs), and motion (single-join 4:3 start, mid-beat, and end PNGs in OS temp deleted after use once embedded).',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        dataset,
        mode: { type: 'string', enum: ['data', 'shots', 'appearance', 'motion'], description: 'data (default), shots, appearance, or motion' },
        id: { type: 'string', description: 'Join id' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Join ids' },
        chapter: { type: 'string', description: 'Chapter in walk order' },
        config: { ...config, description: 'Configs or "all". ' + config.description },
        shots: { type: 'boolean', description: 'false skips PNGs in shots/appearance mode' },
        tint: { type: 'boolean', description: 'false for real materials in shots/motion mode' },
        appearance: { type: 'boolean', description: 'true for untinted real materials' },
        cover: { type: 'boolean', description: 'true renders chapter cover in motion mode' },
      },
      required: ['dataset'],
    },
  },
  {
    name: 'joins_build',
    description: `Compile the join graph directly to ${SEQUENCE_DOCUMENT} for immediate Builder playback (auto-adopts on first build, never blocked by findings or gate regressions, returns findings, gate, invariant, and size summaries). Pass storeOnly:true to write only the store copy (joins/<dataset>/sequence.json) without updating the served file. Private, Members, and Live site publishing stay in site profiles.`,
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        dataset,
        expectedRev: { type: 'number', description: 'Graph revision to build (required for default build, ignored when storeOnly:true)' },
        sizes: { type: 'boolean', description: 'Default build: build size_playback.json too (default true, false removes any stale size_playback.json). With storeOnly:true: defaults false and does not remove an existing size_playback.json' },
        storeOnly: { type: 'boolean', description: 'Write only the store copy (joins/<dataset>/sequence.json) without updating the served sequence' },
        arrivals: { type: 'boolean', description: 'With storeOnly:true, false skips PLAYED_PASS_THROUGH and REST_NOT_LARGEST' },
      },
      required: ['dataset'],
      oneOf: [
        { properties: { storeOnly: { const: false } }, required: ['expectedRev'] },
        { properties: { storeOnly: { const: true } }, required: ['storeOnly'] },
      ],
    },
  },
];

const GUIDE = path.resolve(import.meta.dirname, '..', 'docs', 'AUTHORING.md');
const GUIDE_RESOURCE = { uri: 'joins://guide', name: 'AUTHORING.md', title: 'Authoring guide', description: 'Read this before authoring any project: the guide joins_guide serves.', mimeType: 'text/markdown' };
function instructions(): string {
  const text = fs.readFileSync(GUIDE, 'utf8');
  const opening = text.slice(0, text.search(/^## /m)).replace(/^# .*\n/, '').trim();
  return `${opening}\n\nBefore authoring, call joins_guide for the whole guide, and joins_guide with the dataset for that project's preferences.`;
}
function knowledge(dataset: string): Json {
  const folder = path.join(stateLayout(path.resolve(import.meta.dirname, '..')).root, 'knowledge', dataset);
  const files = fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).length : 0;
  return { folder, files };
}
function preferences(dataset: string): Json {
  const graph = readGraph(dataset);
  const presentation = graph.presentation;
  const protectedCameras = [
    ...Object.entries(presentation.chapters ?? {}).map(([chapter, c]) => ({ chapter, camera: c.camera })),
    ...Object.entries(presentation.steps ?? {}).map(([step, c]) => ({ step, camera: c.camera })),
  ].filter(c => c.camera?.protected !== undefined).map(({ camera, ...at }) => ({ ...at, ...camera }));
  return {
    dataset, rev: graph.rev, knowledge: knowledge(dataset), acceptances: graph.acceptances ?? [], covers: graph.covers ?? 'every configuration',
    sharedValues: Object.fromEntries(Object.entries(graph.vars ?? {}).map(([name, v]) => [name, { value: v.value, why: v.why }])), protectedCameras,
  };
}

const READ_MODE_SET = new Set<string>(READ_MODES);
const GEOMETRY_OP_SET = new Set<string>(GEOMETRY_OPS);
const EDIT_OP_SET = new Set<string>(EDIT_OPS);
const PRESENTATION_OP_SET = new Set<string>(PRESENTATION_OPS);
const VERIFY_MODE_SET = new Set<string>(VERIFY_MODES);

const annotations = (tool: ToolSpec): Json => ({
  readOnlyHint: tool.readOnly,
  destructiveHint: tool.destructive,
  idempotentHint: true,
  openWorldHint: false,
});

const MODERN_VERSIONS = ['2026-07-28'];
const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const VERSIONS = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];
const VERSION = 'io.modelcontextprotocol/protocolVersion', CLIENT_CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities';
const SERVER_INFO = { name: 'monolith-joins', version: '1' };
const CAPABILITIES = { tools: {}, resources: {} };

type Id = string | number;
function send(message: Json): void {
  process.stdout.write(JSON.stringify(message) + '\n');
}
function fail(id: Id | undefined, code: number, message: string, data?: unknown): void {
  send({ jsonrpc: '2.0', ...(id === undefined ? {} : { id }), error: { code, message, ...(data === undefined ? {} : { data }) } });
}
const LIGHTWEIGHT_METHODS = new Set([
  'initialize',
  'ping',
  'server/discover',
  'tools/list',
  'resources/list',
  'resources/templates/list',
  'resources/read',
]);
const TRACE_FILE = process.env['JOINS_MCP_TRACE_FILE'] ?? '';
if (TRACE_FILE) fs.writeFileSync(TRACE_FILE, '', { flag: 'a' });
const pending = new Set<Id>(), cancelled = new Set<Id>();
interface QueuedRequest { id: Id; method: string; params: Json }
const workQueue: QueuedRequest[] = [];
const inflight = new Set<Promise<void>>();
function track(promise: Promise<void>): void {
  inflight.add(promise);
  void promise.finally(() => { inflight.delete(promise); });
}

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

function badAction(op: string, message: string, alternatives: readonly string[]): { ok: false; op: string; refused: true; problems: { code: string; message: string; alternatives: string[] }[] } {
  return { ok: false, op, refused: true, problems: [{ code: 'BAD_SHAPE', message, alternatives: [...alternatives] }] };
}

function resolveDispatch(name: string, request: Json): { req: Json & { op: string }; camera?: true } | { error: Json } {
  const { mode, op, storeOnly, ...rest } = request;
  if (name === 'joins_read') {
    const picked = typeof mode === 'string' ? mode : '';
    if (!READ_MODE_SET.has(picked)) return { error: badAction('read', `joins_read requires mode in: ${READ_MODES.join(', ')}`, READ_MODES) };
    return { req: { ...rest, op: picked } };
  }
  if (name === 'joins_geometry') {
    const picked = typeof op === 'string' ? op : '';
    if (!GEOMETRY_OP_SET.has(picked)) return { error: badAction('geometry', `joins_geometry requires op in: ${GEOMETRY_OPS.join(', ')} (or queries[])`, GEOMETRY_OPS) };
    return { req: { ...rest, op: picked } };
  }
  if (name === 'joins_edit') {
    const picked = typeof op === 'string' ? op : '';
    if (!EDIT_OP_SET.has(picked)) return { error: badAction('edit', `joins_edit requires op in: ${EDIT_OPS.join(', ')}`, EDIT_OPS) };
    return { req: { ...rest, op: picked } };
  }
  if (name === 'joins_presentation') {
    const picked = typeof op === 'string' ? op : '';
    if (picked === 'batch') {
      const subOps = request['ops'];
      if (!Array.isArray(subOps) || !subOps.length) return { error: badAction('presentation', 'joins_presentation batch requires non-empty ops[]', PRESENTATION_OPS) };
      for (const item of subOps) {
        const subOp = item && typeof item === 'object' ? String((item as Json)['op'] ?? '') : '';
        if (!PRESENTATION_OP_SET.has(subOp)) return { error: badAction('presentation', `joins_presentation batch only accepts presentation ops (${PRESENTATION_OPS.join(', ')}), got ${subOp || 'missing op'}. Use joins_edit for structural writes.`, PRESENTATION_OPS) };
      }
      return { req: { ...rest, op: 'batch' } };
    }
    if (!PRESENTATION_OP_SET.has(picked)) return { error: badAction('presentation', `joins_presentation requires op in: ${PRESENTATION_OPS.join(', ')}, batch`, [...PRESENTATION_OPS, 'batch']) };
    return { req: { ...rest, op: picked } };
  }
  if (name === 'joins_verify') {
    const picked = typeof mode === 'string' ? mode : '';
    if (!VERIFY_MODE_SET.has(picked)) return { error: badAction('verify', `joins_verify requires mode in: ${VERIFY_MODES.join(', ')}`, VERIFY_MODES) };
    if (picked === 'compile' && rest['write'] === true) {
      return { error: badAction('verify', 'joins_verify is read-only. Use joins_build with storeOnly: true to write the store sequence.', ['joins_build']) };
    }
    return { req: { ...rest, op: picked, ...(picked === 'compile' ? { write: false } : {}) } };
  }
  if (name === 'joins_camera') return { req: { ...request, op: 'camera' }, camera: true };
  if (name === 'joins_build') {
    if (storeOnly === true) return { req: { ...rest, op: 'compile', write: true } };
    return { req: { ...rest, op: 'build' } };
  }
  return { error: badAction(name, `unknown tool ${name}`, TOOLS.map(t => t.name)) };
}

async function onRequest(id: Id, method: string, params: Json): Promise<void> {
  if (method === 'initialize') {
    const asked = params['protocolVersion'];
    send({ jsonrpc: '2.0', id, result: { protocolVersion: typeof asked === 'string' && LEGACY_VERSIONS.includes(asked) ? asked : LEGACY_VERSIONS[0], capabilities: CAPABILITIES, serverInfo: SERVER_INFO, instructions: instructions() } });
    return;
  }
  const meta = params['_meta'] && typeof params['_meta'] === 'object' ? params['_meta'] as Json : {};
  const named = VERSION in meta || CLIENT_CAPABILITIES in meta, version = meta[VERSION], capabilities = meta[CLIENT_CAPABILITIES];
  if (named || method === 'server/discover') {
    if (typeof version !== 'string' || !capabilities || typeof capabilities !== 'object') { fail(id, -32602, `Invalid params: _meta names ${VERSION} and ${CLIENT_CAPABILITIES}`); return; }
    if (!VERSIONS.includes(version)) { fail(id, -32022, 'Unsupported protocol version', { supported: VERSIONS, requested: version }); return; }
  }
  const modern = method === 'server/discover' || (named && MODERN_VERSIONS.includes(String(version)));
  const reply = (result: Json, cacheable = false): void => {
    if (!cancelled.has(id)) send({ jsonrpc: '2.0', id, result: modern ? { resultType: 'complete', ...result, ...(cacheable ? { ttlMs: 0, cacheScope: 'private' } : {}), _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO } } : result });
  };
  if (method === 'server/discover') { reply({ supportedVersions: VERSIONS, capabilities: CAPABILITIES, instructions: instructions() }, true); return; }
  if (method === 'ping' && !modern) { reply({}); return; }
  if (method === 'tools/list') {
    reply({ tools: TOOLS.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: annotations(t) })) }, true);
    return;
  }
  if (method === 'resources/list') { reply({ resources: [GUIDE_RESOURCE] }, true); return; }
  if (method === 'resources/templates/list') { reply({ resourceTemplates: [] }, true); return; }
  if (method === 'resources/read') {
    if (params['uri'] !== GUIDE_RESOURCE.uri) { fail(id, modern ? -32602 : -32002, 'Resource not found', { uri: params['uri'] }); return; }
    reply({ contents: [{ uri: GUIDE_RESOURCE.uri, mimeType: GUIDE_RESOURCE.mimeType, text: fs.readFileSync(GUIDE, 'utf8') }] }, true);
    return;
  }
  if (method === 'tools/call') {
    const name = params['name'], args = params['arguments'] ?? {};
    if (typeof name !== 'string' || !args || typeof args !== 'object' || Array.isArray(args)) { fail(id, -32602, 'Invalid params for tools/call: name is a string and arguments an object'); return; }
    const tool = TOOLS.find(t => t.name === name);
    if (!tool) { fail(id, -32602, `unknown tool ${name}`); return; }
    if (TRACE_FILE) fs.appendFileSync(TRACE_FILE, `${name}\n`);
    const request = args as Json;
    if (name === 'joins_guide') {
      const guide = fs.readFileSync(GUIDE, 'utf8'), project = request['dataset'];
      try {
        const text = typeof project === 'string' ? `${guide}\n## Preferences of ${project}\n\n${JSON.stringify(preferences(project), null, 1)}\n` : guide;
        reply({ content: [{ type: 'text', text }] });
      } catch (error) {
        reply({ content: [{ type: 'text', text: `no preferences for ${String(project)}: ${(error as Error).message}` }], isError: true });
      }
      return;
    }
    const hooks = progressHooks(id, meta['progressToken']);
    if (name === 'joins_geometry' && request['queries'] !== undefined) {
      if (request['op'] !== undefined) {
        reply({ content: [{ type: 'text', text: JSON.stringify(badAction('geometry', 'joins_geometry takes either op or queries[], not both', GEOMETRY_OPS)) }], isError: true });
        return;
      }
      if (!Array.isArray(request['queries']) || !request['queries'].length) {
        reply({ content: [{ type: 'text', text: JSON.stringify(badAction('geometry', 'joins_geometry queries[] must be a non-empty array', GEOMETRY_OPS)) }], isError: true });
        return;
      }
      const queries = request['queries'] as unknown[];
      const validated: (Json & { op: string })[] = [];
      const shared: Json = {
        ...(request['config'] !== undefined ? { config: request['config'] } : {}),
        ...(request['at'] !== undefined ? { at: request['at'] } : {}),
      };
      for (const raw of queries) {
        const q = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Json : null;
        const picked = q && typeof q['op'] === 'string' ? q['op'] : '';
        if (!q || !GEOMETRY_OP_SET.has(picked)) {
          const err = badAction('geometry', `each query in joins_geometry queries[] requires op in: ${GEOMETRY_OPS.join(', ')}`, GEOMETRY_OPS);
          reply({ content: [{ type: 'text', text: JSON.stringify(err) }], isError: true });
          return;
        }
        if (q['dataset'] !== undefined && q['dataset'] !== request['dataset']) {
          const err = badAction('geometry', 'queries[] items cannot override the top-level dataset', GEOMETRY_OPS);
          reply({ content: [{ type: 'text', text: JSON.stringify(err) }], isError: true });
          return;
        }
        validated.push({ ...shared, ...q, dataset: request['dataset'], op: picked });
      }
      const results: Json[] = [];
      const images: Json[] = [];
      for (const q of validated) {
        if (cancelled.has(id)) return;
        const ans = await handle(q, hooks);
        const image = ans['image'] && typeof ans['image'] === 'object' ? ans['image'] as Json : null;
        if (image) {
          const imageIndex = images.length;
          images.push({ type: 'image', data: image['data'], mimeType: image['mimeType'] });
          results.push({ ...ans, image: { legend: image['legend'], scaleMmPerPixel: image['scaleMmPerPixel'], imageIndex, note: `PNG at image content block #${imageIndex}` } });
        } else {
          results.push(ans);
        }
      }
      const ok = results.every(r => r['ok'] === true);
      reply({ content: [{ type: 'text', text: JSON.stringify({ ok, op: 'geometry', results }) }, ...images], isError: !ok });
      return;
    }
    const routed = resolveDispatch(name, request);
    if ('error' in routed) {
      reply({ content: [{ type: 'text', text: JSON.stringify(routed.error) }], isError: true });
      return;
    }
    const answer = await handle(routed.req, hooks);
    const image = answer['image'] && typeof answer['image'] === 'object' ? answer['image'] as Json : null;
    const text = image ? JSON.stringify({ ...answer, image: { legend: image['legend'], scaleMmPerPixel: image['scaleMmPerPixel'], note: 'the PNG is the next content block' } }) : JSON.stringify(answer);
    try {
      reply({ content: [{ type: 'text', text }, ...(image ? [{ type: 'image', data: image['data'], mimeType: image['mimeType'] }] : []), ...(routed.camera && Array.isArray(answer['frames']) ? (answer['frames'] as Json[]).map(frame => ({ type: 'image', data: fs.readFileSync(String(frame['png'])).toString('base64'), mimeType: 'image/png' })) : [])], isError: !answer.ok });
    } finally {
      if (routed.camera) discardRenderOutput(String(answer['directory'] ?? ''));
    }
    return;
  }
  fail(id, -32601, `unknown method ${method}`);
}

function flushStdout(): Promise<void> {
  return new Promise(resolve => {
    if (process.stdout.writableEnded || process.stdout.destroyed) { resolve(); return; }
    const done = (): void => { process.stdout.off('error', done); resolve(); };
    process.stdout.once('error', done);
    process.stdout.write('', done);
  });
}

const cliArgs = takeProjectsOption(process.argv.slice(2));
if (cliArgs.includes('--help') || cliArgs.includes('-h')) {
  process.stdout.write('usage: node scripts/joins_mcp.ts [--projects <folder>...]\n');
  await flushStdout();
  process.exit(0);
}
const lines = readline.createInterface({ input: process.stdin });
let drainPromise: Promise<void> | null = null;
function scheduleDrain(): void {
  if (drainPromise) return;
  drainPromise = new Promise<void>(resolve => {
    setImmediate(() => {
      void (async () => {
        try {
          while (workQueue.length) {
            const next = workQueue.shift();
            if (!next) break;
            if (cancelled.has(next.id)) {
              pending.delete(next.id);
              cancelled.delete(next.id);
              continue;
            }
            try {
              await onRequest(next.id, next.method, next.params);
            } catch (error: unknown) {
              if (!cancelled.has(next.id)) fail(next.id, -32603, String(error));
            } finally {
              pending.delete(next.id);
              cancelled.delete(next.id);
            }
          }
        } finally {
          drainPromise = null;
          if (workQueue.length) scheduleDrain();
          resolve();
        }
      })();
    });
  });
  track(drainPromise);
}
lines.on('line', line => {
  if (!line.trim()) return;
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { fail(undefined, -32700, 'Parse error: Invalid JSON'); return; }
  const message = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Json : {};
  const id = message['id'], method = message['method'], params = message['params'] ?? {};
  const readable = typeof id === 'string' || typeof id === 'number' ? id : undefined;
  if (method === undefined && id !== undefined && ('result' in message || 'error' in message)) return;
  if (message['jsonrpc'] !== '2.0' || typeof method !== 'string' || (id !== undefined && readable === undefined)) { fail(readable, -32600, 'Invalid request: one JSON-RPC 2.0 request object per line, with a method and a string or number id'); return; }
  if (readable === undefined) {
    const cancels = (params as Json)['requestId'];
    if (method === 'notifications/cancelled' && (typeof cancels === 'string' || typeof cancels === 'number') && pending.has(cancels)) {
      const queuedAt = workQueue.findIndex(entry => entry.id === cancels);
      if (queuedAt >= 0) {
        workQueue.splice(queuedAt, 1);
        pending.delete(cancels);
      } else {
        cancelled.add(cancels);
      }
    }
    return;
  }
  if (!params || typeof params !== 'object' || Array.isArray(params)) { fail(readable, -32602, 'Invalid params: params is an object'); return; }
  pending.add(readable);
  if (LIGHTWEIGHT_METHODS.has(method)) {
    track(new Promise<void>(resolve => {
      setImmediate(() => {
        void (cancelled.has(readable) ? Promise.resolve() : onRequest(readable, method, params as Json))
          .catch((error: unknown) => { if (!cancelled.has(readable)) fail(readable, -32603, String(error)); })
          .finally(() => { pending.delete(readable); cancelled.delete(readable); resolve(); });
      });
    }));
    return;
  }
  workQueue.push({ id: readable, method, params: params as Json });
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
  process.on(signal, () => { killSession(); killReads(); void closeRender().finally(() => process.exit(130)); });
}
