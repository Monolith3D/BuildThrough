type Json = Record<string, unknown>;
export interface OpSpec {
  summary: string;
  type?: string;
  needs?: readonly string[];
  word?: string;
  words?: string;
  seconds?: number;
  example: Json;
}

export const WRITE_OPS: ReadonlySet<string> = new Set(['add', 'edit', 'delete', 'move', 'set-position', 'set-var', 'set-acceptance', 'set-text', 'set-camera', 'set-teaching', 'set-label', 'set-narration', 'set-presentation', 'batch']);
export const LOOKUP_OPS: ReadonlySet<string> = new Set(['part', 'catalog', 'uses', 'facts', 'inventory', 'motions']);
export const READ_OPS: ReadonlySet<string> = new Set(['distance', 'neighbours', 'obstruction', 'features', 'section', 'free-directions', 'brep', 'rest-faces', 'faces']);
export const OPS = {
  read: ['graph', 'configuration', 'facts', 'catalog', 'brief', 'camera', 'walk', 'report', 'check', 'geometry-status', 'invariants', 'gate', 'uses', 'part', 'inventory', 'motions'],
  write: [...WRITE_OPS, 'build', 'compile', 'renumber', 'seed', 'declare-deflection', 'remove-deflection'],
};

const write = (summary: string, type: string | undefined, needs: readonly string[], example: Json): OpSpec =>
  ({ summary, ...(type ? { type } : {}), needs: ['expectedRev', 'reason', ...needs], example: { expectedRev: 1, reason: 'Clears the frame.', ...example } });
const VIEW = { view: 'FRONT+RIGHT+TOP', zoom: 1.2, reason: 'Shows the panel going in.' };

export const OP_SPECS: Readonly<Record<string, OpSpec>> = {
  graph: { summary: 'The plan: revision, order, stages, problems, acceptances and proof. --full holds every join.', example: {} },
  configuration: { summary: 'Options, sizes and the builds that are checked.', example: {} },
  facts: { summary: 'Declared deflections, their revision, and fastener and connection counts.', example: {} },
  catalog: { summary: 'CAD parts of one build by name. joined: true also counts how many a join takes.', word: 'name', example: { name: '*_back_sheet' } },
  inventory: { summary: 'Parts counted by subassembly and build.', word: 'filter', example: { filter: '*' } },
  part: { summary: 'One part type or occurrence: facts, places and the joins that use it.', word: 'part', needs: ['part'], example: { part: 'FL_250_back_sheet' } },
  uses: { summary: 'What uses a join or a shared value. Pages with limit and cursor.', word: 'join', example: { join: 'rear' } },
  motions: { summary: 'How the parts of joins move, per build.', words: 'ids', example: { ids: ['rear'] } },
  brief: { summary: 'Everything about one join, stored or proposed. geometry: true adds its free directions.', word: 'join', needs: ['join'], example: { join: 'rear' } },
  walk: { summary: 'The compiled steps. config limits it to one build.', example: { config: 'FL' } },
  report: { summary: 'Problems, what is left to migrate, and parts no join takes.', example: {} },
  invariants: { summary: 'The six rules every guide keeps.', example: {} },
  check: { summary: 'Measures the travel of joins. propose tests writes without making them.', words: 'joins', seconds: 1800, example: { joins: ['rear'], timeoutMs: 1000 } },
  gate: { summary: 'Compile, invariants and collisions together.', seconds: 1800, example: {} },
  'geometry-status': { summary: 'Which joins have a current measurement.', example: {} },
  camera: { summary: 'mode data (measures and ranked views), shots (START and END pictures), appearance (real materials) or motion (one join).', type: 'Camera', words: 'ids', seconds: 1800, example: { mode: 'data', ids: ['rear'] } },
  distance: { summary: 'Distance between two parts. exact: true uses the CAD kernel.', needs: ['a', 'b'], example: { a: 'FL_250_back_sheet', b: 'FL_250_seal_tape_back' } },
  neighbours: { summary: 'Parts within a distance, 5 mm unless within says so.', word: 'part', needs: ['part'], example: { part: 'FL_250_back_sheet', within: 2 } },
  obstruction: { summary: 'What a part hits on its way out along dir, path or via.', type: 'How', word: 'part', needs: ['part'], example: { part: 'FL_250_back_sheet', dir: '+y', distance: 30 } },
  features: { summary: 'Holes, bosses and axes of a part.', word: 'part', needs: ['part'], example: { part: 'FL_250_back_sheet' } },
  section: { summary: 'A cut through the build. image: true writes a PNG.', example: { plane: { normal: '+x' }, around: 'FL_250_back_sheet' } },
  brep: { summary: 'Faces and edges of a part, or its contact with other.', word: 'part', needs: ['part'], example: { part: 'FL_250_back_sheet', limit: 5 } },
  'free-directions': { summary: 'Directions parts can leave in.', word: 'part', example: { part: 'FL_250_back_sheet' } },
  'rest-faces': { summary: 'How a part or unit can lie on the bench, the largest stable face first.', word: 'part', needs: ['part'], example: { part: 'FL_250_back_sheet' } },
  faces: { summary: 'Round holes and wall faces for prepare joins, with tap, drill and clearance fits.', word: 'part', needs: ['part'], example: { part: 'FL_250_back_sheet' } },
  add: write('Adds a join.', 'Join', ['join'], { join: { id: 'rear', chapter: 'Panels', base: { result: 'rest' }, inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '+y', distance: 30 } }] } }),
  edit: write('Changes fields of a join. null removes one.', 'Join', ['id', 'set'], { id: 'rear', set: { chapter: 'Rear' } }),
  delete: write('Removes a join nothing uses.', undefined, ['id'], { id: 'rear' }),
  move: write('Puts a join after another one, or after rest.', undefined, ['id', 'after'], { id: 'rear', after: 'rest' }),
  batch: write('Several writes in one, all or nothing. On any write, verdicts: true also compiles: findings new, fixed and carried since the last stored report, which this one replaces, and cameras of the changed steps.', undefined, ['ops'], { ops: [{ op: 'edit', id: 'rear', set: { chapter: 'Rear' } }] }),
  'set-var': write('A shared value. value: null removes it.', 'Var', ['name'], { name: 'lift', type: 'distance', value: 25, why: 'Clears the frame.' }),
  'set-position': write('A named place in the CAD, used as "@name".', 'Selector', ['name', 'selector'], { name: 'back', selector: { name: '*_back_sheet' } }),
  'set-acceptance': write('Contact accepted in the whole project.', 'ProjectAcceptance', ['name', 'acceptance'], { name: 'foam', acceptance: { components: ['*_seal_tape_*'], reason: 'Foam gives way.', by: 'The maintainer', on: '2026-12-30' } }),
  'set-text': write('Titles and body of a step.', 'StepPresentation', ['id'], { id: 'rear', title: 'Fit the back panel' }),
  'set-camera': write('Camera of a step. null goes back to the one before it.', 'Camera', ['id', 'camera'], { id: 'rear', camera: VIEW }),
  'set-teaching': write('How a step shows its pieces.', 'Teaching', ['id', 'teaching'], { id: 'rear', teaching: { copies: false } }),
  'set-label': write('Callout of an input, motion, batch:n or concurrent:n, 60 characters at most.', undefined, ['id', 'input', 'label'], { id: 'rear', input: 0, label: 'Back panel' }),
  'set-narration': write('Phase of a join, and the join it continues.', 'StepPresentation', ['id'], { id: 'rear', phase: 'Assemble' }),
  'set-presentation': write('Title, home view, stage covers, stage order and spacing of the guide.', 'Presentation', ['presentation'], { presentation: { title: 'Enclosure' } }),
  'declare-deflection': { summary: 'A part that gives way when fitted. expectedRev is the revision of facts.', needs: ['expectedRev', 'component', 'deflects', 'into', 'reason'], example: { expectedRev: 0, component: 'latch_pin_x60', deflects: 'flexure', into: ['FL_250_back_sheet', { pattern: '250mm_flap_rail_a_x2', maxMm: 1.6 }], maxMm: 0.9, reason: 'The clip flexes into its receiver.' } },
  'remove-deflection': { summary: 'Takes a declared deflection back. expectedRev is the revision of facts.', needs: ['expectedRev', 'component'], example: { expectedRev: 1, component: 'latch_pin_x60' } },
  renumber: { summary: 'Lifts the plan above the highest revision the project had.', needs: ['expectedRev'], example: { expectedRev: 1 } },
  seed: { summary: 'Reads the revision a served guide file had.', needs: ['file'], example: { file: '/path/to/guide/sequence.json' } },
  build: { summary: 'Writes guide/sequence.json from the plan.', needs: ['expectedRev'], seconds: 1800, example: { expectedRev: 1 } },
  compile: { summary: 'What build would write, with lint. write: true stores the report, never the guide.', seconds: 1800, example: { write: false } },
  ops: { summary: 'This list.', example: {} },
};

export const HOW_EXAMPLES: Readonly<Record<string, Json>> = {
  rock: { kind: 'place', dir: '+y', distance: 30, rock: { axis: '+x', pivot: { part: { name: '*_back_sheet' }, point: [0, 0, 0] }, angle: 8 } },
  via: { kind: 'path', via: [[{ dir: '+y', distance: 60 }, { dir: '+z', distance: 20 }], [{ dir: '+y', distance: 60 }]] },
};
export const TYPE_NOTES: Readonly<Record<string, string>> = {
  Join: [
    'Every join takes parts off the rest of the machine: base {"result": "rest"}, inputs leave outward along how.dir, and the engine plays it backwards.',
    'base is {"part": selector} or {"result": join id or branch name}. A part with several copies makes one instance each.',
    'verb is join unless stated. prepare works faces (bt faces gives the groups), inspect and retighten continue base {"result"}, tool places a stand-in, push drives short inputs home, smart takes {descriptor, initial, chapter}.',
    'Titles, cameras and labels are not fields here: set-text, set-camera, set-label, set-teaching, set-narration.',
  ].join('\n'),
  Input: 'One of part, result or stack (deepest first). threadedInto or threadedOnto turns the whole unit on that thread. held "threaded" drives into the receiver first.',
  How: [
    'dir: "+x" to "-z", [x, y, z], "head", "-head", "axis", "-axis" or "outward". Millimetres, Z up.',
    'On a place or slide of a loose part with a fixed dir, distance may follow a size: {"size": "build_z", "plus": 160, "least": 410} is build_z + 160, never under 410. times multiplies the size.',
    'via holds the points it passes, each measured from the seat, start first and the seat left out. 60 mm out and 20 mm up, then down, then in: [[{"dir": "+y", "distance": 60}, {"dir": "+z", "distance": 20}], [{"dir": "+y", "distance": 60}]] or [[0, 60, 20], [0, 60, 0]].',
    'rock swings the part in. Its pivot is a point of a part in millimetres, or at: [0 to 1, ...] in its extents. thread {pitch, length} only when the name and the CAD do not say.',
  ].join('\n'),
  Selector: [
    'A CAD name with * for any text, "@position", or an object. in names an ancestor, parent the subassembly right above, occ exact occurrences.',
    'side "base:+x", "base:+x-y" or "base:x,y,z" keeps the parts on that side. seatedIn keeps those in a bore of that part, along the longest "x", "y" or "z".',
    'with takes pre-fitted parts along, supplied keeps a bought unit whole.',
  ].join('\n'),
  Camera: [
    'view is a gizmo view such as "FRONT+RIGHT+TOP", or "GROUND(LEFT):FRONT+RIGHT" for a unit on its LEFT face. reason is needed with view or zoom and in each heads entry.',
    'heads {"1": {...}} are the later steps of the join. orientationLink {join, transform: "identity" | "mirror-yz"} takes view and zoom from another join.',
    'What is left out carries on from the step before. projection "orthographic" plays only on its own step, and only with approved {said, on}.',
  ].join('\n'),
  Presentation: 'chapters {stage: {camera, cover}}, chapterOrder [stage names], steps {join: {spacing, layout}}. null removes one.',
};
