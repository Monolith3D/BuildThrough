// A Builder context reads a data-only Builder root that holds no code. Clone
// mode is retired, so the test binds the root through the module configuration.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { BuilderContext } from '../../server/builder_contexts.ts';
import { defaultDatasetRow, registryConfig } from '../../pipeline/dataset_registry.ts';
import { resolvePath } from '../../server/files.ts';
import { parse } from '../../server/storage_json.ts';
import { historyConfig, revisionContext } from '../../server/studio_revision_history.ts';
import { must } from '../../server/checked.ts';

type Dict = Record<string, unknown>;
interface SeqBody extends Dict { authority: Dict; steps: { desc: unknown }[] }
interface SeqDoc extends Dict { _rev: number; seq: SeqBody }
interface Fixture extends Dict { manifest: unknown; sequence: unknown; builds: { manifest: unknown; matrix: unknown; sequence: { seq: Dict } } }
interface Registry extends Dict { datasets: Record<string, Dict> }
const ROOT = resolvePath(path.join(import.meta.dirname, '..', '..'));
const DATASET = 'sample-project';
const ACTOR = 'calibration-student';
const FIXTURE = parse(fs.readFileSync(path.join(ROOT, 'core', 'cart-carry.fixture.json'), 'utf8')) as Fixture;
const savedRegistry = { ...registryConfig };
const savedHistory = historyConfig.HISTORY_DIR;

interface Project { root: string; path: string; manifest: string; document: SeqDoc; request: Dict; source: Buffer }

function makeProject(migrated: boolean): Project {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-data-root-')));
  const row = { ...defaultDatasetRow(DATASET), matrix: null };
  fs.mkdirSync(path.join(root, 'core'));
  fs.writeFileSync(path.join(root, 'core', 'datasets.registry.json'), JSON.stringify({ schemaVersion: 3, datasets: { [DATASET]: row } }, null, 2) + '\n');
  const folder = path.join(root, 'variants', 'projects', DATASET);
  fs.mkdirSync(folder, { recursive: true });
  const manifest = path.join(folder, 'manifest.json');
  fs.writeFileSync(manifest, JSON.stringify(FIXTURE.manifest));
  fs.writeFileSync(path.join(folder, 'shared.glb'), 'not read for copy edits');
  const document = JSON.parse(JSON.stringify(FIXTURE.sequence)) as SeqDoc;
  document.dataset = DATASET;
  if (migrated) document.seq.authority.migratedFrom = 'authored-v1';
  const sequence = path.join(root, 'variants', '_sequence', DATASET + '.json');
  fs.mkdirSync(path.dirname(sequence), { recursive: true });
  fs.writeFileSync(sequence, JSON.stringify(document));
  registryConfig.BUILDER_ROOT = root;
  registryConfig.REGISTRY_PATH = path.join(root, 'core', 'datasets.registry.json');
  historyConfig.HISTORY_DIR = path.join(root, 'variants', '_history');
  const request = { version: 2, op: 'stage-timeline-edit', dataset: DATASET, expectedRevision: document._rev,
    step: { key: 's1' }, edits: [{ kind: 'set-step-copy', desc: 'Detached clone copy edit' }] };
  return { root, path: sequence, manifest, document, request, source: fs.readFileSync(sequence) };
}

const projects: string[] = [];

beforeEach(() => { projects.length = 0; });

afterEach(() => {
  Object.assign(registryConfig, savedRegistry);
  historyConfig.HISTORY_DIR = savedHistory;
  for (const root of projects) fs.rmSync(root, { recursive: true, force: true });
});

/** Run the check for a native and a migrated project, as a contributor. */
async function eachProject(action: (project: Project) => Promise<void> | void): Promise<void> {
  for (const migrated of [false, true]) {
    const project = makeProject(migrated);
    projects.push(project.root);
    await revisionContext({ actorId: ACTOR, role: 'contributor', dataset: DATASET, docKind: 'sequence' }, () => action(project));
  }
}

const readJson = (target: string): Dict => JSON.parse(fs.readFileSync(target, 'utf8')) as Dict;

test('a configured carrier uses the data root decision tree and manifest', () => eachProject(async project => {
  const registryPath = path.join(project.root, 'core', 'datasets.registry.json');
  const rows = readJson(registryPath) as Registry;
  const matrix = path.join(path.dirname(project.manifest), 'decision_matrix.json');
  must(rows.datasets[DATASET], 'the dataset row').matrix = path.relative(project.root, matrix).split(path.sep).join('/');
  fs.writeFileSync(registryPath, JSON.stringify(rows));
  fs.writeFileSync(project.manifest, JSON.stringify(FIXTURE.builds.manifest));
  fs.writeFileSync(matrix, JSON.stringify(FIXTURE.builds.matrix));
  const sequence = FIXTURE.builds.sequence.seq;
  // A fresh Builder context bound to the data root, as the Python test ran a
  // fresh Node process with STUDIO_DATA_ROOT.
  type CartModule = { setCartStationsDataRoot: (root: string) => void; installCartStationsForDataset: (dataset: string) => boolean };
  type Carts = { cartCarriedAtomsAt: (seq: unknown, cartId: string, stepKey: string) => string[] };
  const context = new BuilderContext({ name: 'data-root-carts', loadLocation: undefined, callLocation: undefined, entries: ['scripts/cart_stations_node.ts', 'core/carts.js'] });
  await context.load();
  const builderAtoms = (): string[] => context.call(() => {
    const stations = context.module<CartModule>('scripts/cart_stations_node.ts');
    stations.setCartStationsDataRoot(project.root);
    stations.installCartStationsForDataset(DATASET);
    return [...context.module<Carts>('core/carts.js').cartCarriedAtomsAt(JSON.parse(JSON.stringify(sequence)), 'c_side', 's3')];
  });
  assert.deepEqual(builderAtoms(), ['a_fl']);
  fs.writeFileSync(matrix, fs.readFileSync(matrix, 'utf8').replace('"FI":"need"', '"FL":"need"'));
  assert.deepEqual(builderAtoms(), ['a_fl', 'a_fi', 'a_shared']);
  context.close();
}));
