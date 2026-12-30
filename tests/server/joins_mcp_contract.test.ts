import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gizmoView } from '../../core/gizmo-views.ts';
import { emptyGraph, normalizeJoin, normalizeStepPresentation } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import { structure } from '../../server/joins/resolve.ts';
import { OPS, WRITE_OPS } from '../../server/joins/api.ts';
import { READ_OPS } from '../../server/joins/reads.ts';
import { storePlan } from './stored_plan.support.ts';

interface SchemaProp {
  description?: string;
  examples?: unknown[];
  type?: string | string[];
  enum?: (string | null)[];
  const?: unknown;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minLength?: number;
  maxLength?: number;
  required?: string[];
  additionalProperties?: boolean;
  properties?: Record<string, SchemaProp>;
}

interface BranchSchema {
  properties?: Record<string, SchemaProp>;
  required?: string[];
}

interface Tool {
  name: string;
  description?: string;
  inputSchema: {
    properties: Record<string, SchemaProp>;
    required: string[];
    oneOf?: BranchSchema[];
  };
  annotations?: Record<string, unknown>;
}

const DOMAIN_TOOLS = [
  'joins_guide',
  'joins_read',
  'joins_geometry',
  'joins_edit',
  'joins_presentation',
  'joins_verify',
  'joins_camera',
  'joins_build',
] as const;

const READ_ONLY_TOOLS = new Set(['joins_guide', 'joins_read', 'joins_geometry', 'joins_verify', 'joins_camera']);

test('the stdio catalogue exposes the 8 domain tools with top-level guidance safe under oneOf flattening', () => {
  const run = spawnSync(process.execPath, ['scripts/joins_mcp.ts'], {
    cwd: path.resolve(import.meta.dirname, '../..'),
    input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n',
    encoding: 'utf8',
    timeout: 30000,
  });
  assert.equal(run.status, 0, run.stderr);
  const reply = JSON.parse(run.stdout.trim()) as { result: { tools: Tool[] } };
  const tools = new Map(reply.result.tools.map(tool => [tool.name, tool]));
  assert.deepEqual([...tools.keys()], [...DOMAIN_TOOLS], 'MCP server must expose exactly the 8 domain tools');

  const editTool = tools.get('joins_edit');
  const editDesc = editTool?.description ?? '';
  const editProps = editTool?.inputSchema.properties;
  const description = editProps?.['join']?.description ?? '';
  assert.doesNotMatch(description, /\b(?:scene|repeat|each|text|camera|label)\?:/,
    'join schema must not teach retired scene/repetition or inline presentation fields');
  for (const token of [
    /whole instances/i,
    /count/,
    /rests/,
    /prepare/,
    /via\?: \(\[x,y,z\]\|\[\{dir,distance\},\.\.\.\]\)\[\]/,
    /\[\[\{dir:"\+z",distance:20\}\],\[\{dir:"\+x",distance:10\}\]\]/,
    /from:"start"/,
    /coupled/,
    /"entry"/,
    /held:"threaded"/,
    /initialVisible/,
    /REVERSE_AUTHORING_REQUIRED/,
    /never write full from\/to poses/,
    /Stationary mid-unit work.*inspect/i,
    /joins_geometry op:"faces"/,
  ]) {
    assert.match(description, token, `missing join guidance: ${String(token)}`);
  }
  const joinVerbEnum = editProps?.['join']?.properties?.['verb']?.enum ?? [];
  for (const verb of ['join', 'inspect', 'prepare', 'retighten', 'tool', 'push', 'smart']) {
    assert.ok(joinVerbEnum.includes(verb), `join.verb schema missing ${verb}`);
  }
  assert.doesNotMatch(description, /via\?: \[\[x,y,z\]\|\{dir,distance\}\]/,
    'how.via must not advertise flat {dir,distance} waypoints');
  assert.doesNotMatch(description, /without consuming/);

  const selectorDesc = editProps?.['selector']?.description ?? '';
  assert.match(selectorDesc, /FILTER_EMPTY/);
  assert.match(selectorDesc, /seatedIn/);

  assert.match(editDesc, /bare inspect moved after a join/i);
  assert.match(editProps?.['expectedRev']?.description ?? '', /facts.*rev/s);
  assert.match(editDesc, /declare-deflection.*facts.*rev/);
  assert.match(editDesc, /decision_matrix\.json.*background, duplicates, guide: false/);

  const geometryTool = tools.get('joins_geometry');
  const geoDesc = geometryTool?.description ?? '';
  const geoProps = geometryTool?.inputSchema.properties;
  assert.match(geoDesc, /face groups/);
  assert.match(geoDesc, /tap/);
  assert.match(geoDesc, /settledFootprintMm2/);
  assert.match(geoDesc, /REST_NOT_LARGEST/);
  assert.match(geoDesc, /printBuildPlate/);
  assert.match(geoProps?.['path']?.description ?? '', /Outward waypoints/i);
  assert.match(geoProps?.['via']?.description ?? '', /start first/i);
  assert.equal(geoProps?.['within']?.default, 5);
  assert.equal(geoProps?.['within']?.maximum, 200);
  assert.equal(geoProps?.['touch']?.default, 0.02);
  assert.equal(geoProps?.['touch']?.maximum, 5);
  assert.equal(geoProps?.['tolerance']?.default, 0.02);
  assert.equal(geoProps?.['tolerance']?.maximum, 0.5);
  assert.equal(geoProps?.['band']?.default, 0.2);
  assert.equal(geoProps?.['band']?.maximum, 5);
  assert.equal(geoProps?.['minTipDeg']?.default, 10);
  assert.equal(geoProps?.['limit']?.default, 60);

  const presentation = tools.get('joins_presentation');
  const presDesc = presentation?.description ?? '';
  const presProps = presentation?.inputSchema.properties;
  assert.match(presDesc, /free quaternions refused/);
  assert.deepEqual(presProps?.['phase']?.enum, ['Plan', 'Configure', 'Download', 'Prepare', 'Assemble', 'Verify', null]);
  assert.equal(presProps?.['label']?.minLength, undefined, 'an empty label restores the native part name');
  assert.equal(tools.get('joins_verify')?.inputSchema.properties['limit']?.minimum, 0, 'limit 0 asks for counts only');
  assert.equal(presProps?.['label']?.maxLength, 60);
  for (const term of ['batches', 'concurrent', 'magazine', 'copies', 'stops']) {
    assert.ok(term in (presProps?.['teaching']?.properties ?? {}), `joins_presentation teaching schema missing: ${term}`);
  }
  for (const op of ['set-text', 'set-camera', 'set-teaching', 'set-label', 'set-narration', 'set-presentation']) {
    assert.ok(presProps?.['op']?.enum?.includes(op), `missing presentation op: ${op}`);
    assert.ok(description.includes(op), `no route to presentation op ${op}`);
  }
  assert.ok(description.includes('joins_presentation'), 'join description must route presentation edits to joins_presentation');

  for (const field of ['scene', 'repeat', 'each', 'text', 'camera']) {
    const problems: Problem[] = [];
    normalizeJoin({ id: 'old', base: { part: 'Base' }, [field]: {} }, problems);
    assert.ok(problems.some(problem => problem.code === 'BAD_SHAPE' && problem.message.includes(field)), field);
  }

  const examples = editProps?.['join']?.examples ?? [];
  assert.equal(examples.length, 3, 'the preparation examples and a stationary inspect teach a result chain');
  const normalize = (value: unknown) => {
    const problems: Problem[] = [];
    const join = normalizeJoin(value, problems);
    assert.deepEqual(problems, []);
    assert.ok(join);
    return join;
  };
  const prepared = examples.map(normalize);
  const mount = normalize({ id: 'mount', base: { result: 'check' }, inputs: [{ part: 'Cover', how: { kind: 'place', dir: '+z', distance: 20 } }] });
  const graph = { ...emptyGraph('catalogue'), joins: [...prepared, mount] };
  assert.deepEqual(structure(graph).problems, [], 'continue the prepared and inspected result');
  assert.deepEqual(structure(graph).walk, ['tap', 'drill', 'check', 'mount'], 'the inspect sits in the chain where its base puts it');
  for (const skipped of ['tap', 'drill']) {
    const stale = { ...graph, joins: [...prepared, { ...mount, base: { result: skipped } }] };
    assert.ok(structure(stale).problems.some(problem => problem.code === 'RESULT_CONSUMED'),
      'a preparation and an inspect in the chain continue their base even though no parts move');
  }

  for (const field of ['heads', 'classes']) assert.deepEqual(presProps?.[field]?.type, ['array', 'null']);
  assert.deepEqual(presProps?.['copies']?.type, ['string', 'null']);

  const verifyDesc = tools.get('joins_verify')?.description ?? '';
  assert.match(verifyDesc, /FASTENER_APPROACH_UNEVEN/);
  const verifyProps = tools.get('joins_verify')?.inputSchema.properties;
  assert.equal(verifyProps?.['residual'], undefined, 'retired residual migration field must not be exposed');
  assert.equal(verifyProps?.['timeoutMs']?.default, 600000);
  assert.equal(verifyProps?.['report']?.default, 'summary');

  const buildProps = tools.get('joins_build')?.inputSchema.properties;
  assert.match(buildProps?.['expectedRev']?.description ?? '', /ignored when storeOnly:true/);
});

test('the guide and the tools call a stage a stage, and describe what a camera takes', () => {
  const repo = path.resolve(import.meta.dirname, '../..');
  const run = spawnSync(process.execPath, ['scripts/joins_mcp.ts'], { cwd: repo, input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n', encoding: 'utf8', timeout: 30000 });
  assert.equal(run.status, 0, run.stderr);
  const { tools } = (JSON.parse(run.stdout.trim()) as { result: { tools: Tool[] } }).result;
  const descriptions = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(descriptions) : !value || typeof value !== 'object' ? []
    : Object.entries(value).flatMap(([key, inner]) => key === 'description' && typeof inner === 'string' ? [inner] : descriptions(inner));
  const fields = /presentation\.chapters|\bchapters\?|\bchapterOrder\?|\(or chapter, one is required\)|\bchapter,initialVisible\?|chapter is the name of the stage|graph \(rev, walk, chapters,/g;
  for (const text of tools.flatMap(tool => descriptions(tool))) assert.doesNotMatch(text.replace(fields, ''), /chapter/i, text);
  const authoring = fs.readFileSync(path.join(repo, 'docs', 'AUTHORING.md'), 'utf8');
  assert.match(authoring, /names its stage in the field `chapter`/);
  assert.doesNotMatch(authoring.replace(/`chapter`|"chapter":/g, ''), /chapter/i);

  const camera = tools.find(tool => tool.name === 'joins_presentation')?.inputSchema.properties['camera']?.description ?? '';
  for (const field of ['view', 'zoom', 'focus', 'projection', 'cover', 'heads', 'reason', 'protected', 'orientationLink']) assert.ok(camera.includes(field), `set-camera does not name ${field}`);
  const problems: Problem[] = [], linked = normalizeStepPresentation({ camera: { orientationLink: { join: 'lid', transform: 'mirror-yz' }, reason: 'The same work on the other side.' } }, 'lid_right', problems);
  assert.deepEqual(problems, []);
  assert.deepEqual(linked.camera?.orientationLink, { join: 'lid', transform: 'mirror-yz' });
  assert.ok(gizmoView('GROUND(LEFT):FRONT+RIGHT'), 'the example of the guide is a view');
});

test('the MCP serves AUTHORING.md as a tool and resource, its opening as instructions, project preferences, and full CLI parity across the 8 annotated tools', () => {
  const repo = path.resolve(import.meta.dirname, '../..');
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-mcp-guide-'));
  const soft = { name: 'soft contact', components: ['*foam*'], reason: 'Foam gives.', by: 'the person steering', on: '2026-11-14' };
  fs.mkdirSync(path.join(store, 'demo'));
  storePlan(path.join(store, 'demo', 'graph.json'), { ...emptyGraph('demo'), rev: 4, acceptances: [soft], presentation: { steps: { lid: { camera: { view: 'FRONT', protected: 'Approved in review.' } } } } });
  const modern = (version: string) => ({ _meta: { 'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {} } });
  const requests = [{ method: 'initialize', params: {} }, { method: 'tools/list' }, { method: 'tools/call', params: { name: 'joins_guide', arguments: { dataset: 'demo' } } },
    { method: 'initialize', params: { protocolVersion: '2099-01-01' } }, { method: 'resources/list' }, { method: 'resources/read', params: { uri: 'joins://guide' } },
    { method: 'server/discover', params: modern('2026-07-28') }, { method: 'resources/read', params: { uri: 'joins://guide', ...modern('2026-07-28') } }, { method: 'tools/list', params: modern('1900-01-01') }];
  const state = path.join(store, 'state');
  const cancelled = [{ jsonrpc: '2.0', id: 'gone', method: 'tools/list' }, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'gone' } }];
  const input = [...requests.map((r, i) => ({ jsonrpc: '2.0', id: i + 1, ...r })), ...cancelled].map(message => JSON.stringify(message)).join('\n') + '\n';
  const run = spawnSync(process.execPath, ['scripts/joins_mcp.ts'], { cwd: repo, input, encoding: 'utf8', timeout: 30000, env: { ...process.env, JOINS_STORE_DIR: store, MONOLITH_STUDIO_STATE_ROOT: state } });
  fs.rmSync(store, { recursive: true, force: true });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim().split('\n').length, requests.length, 'every request but the cancelled one is answered');
  const [init, list, guide, newer, resources, read, discover, readNow, unsupported] = run.stdout.trim().split('\n').map(line => JSON.parse(line) as { result: Record<string, unknown>; error?: { code: number; data: unknown } });
  const authoring = fs.readFileSync(path.join(repo, 'docs', 'AUTHORING.md'), 'utf8');
  const instructions = String(init?.result['instructions']);
  assert.ok(instructions.startsWith(authoring.split('\n## ')[0]?.replace(/^# .*\n/, '').trim() ?? '-'), 'the instructions are the guide\'s opening');
  assert.match(instructions, /CAD seats a part is the design.*joins_guide/s);
  const text = (guide?.result['content'] as { text: string }[])[0]?.text ?? '';
  assert.ok(text.startsWith(authoring), 'joins_guide serves AUTHORING.md as it is on disk');
  const served = JSON.parse(text.slice(text.indexOf('{', text.indexOf('## Preferences of demo')))) as { acceptances: unknown; protectedCameras: unknown; knowledge: { folder: string; files: number; links: unknown[]; warnings: string[] } };
  assert.equal(served.knowledge.folder, path.join(state, 'knowledge', 'demo'), 'the project\'s knowledge folder is in the state root');
  assert.equal(served.knowledge.files, 0);
  assert.deepEqual(served.knowledge.links, []);
  assert.equal(served.knowledge.warnings.length, 1, 'missing knowledge folder produces a warning');
  assert.match(served.knowledge.warnings[0] ?? '', /No project knowledge files found/);
  assert.deepEqual(served.acceptances, [soft]);
  assert.deepEqual(served.protectedCameras, [{ step: 'lid', protected: 'Approved in review.', view: 'FRONT' }]);

  assert.equal(init?.result['protocolVersion'], '2025-11-25');
  assert.equal(newer?.result['protocolVersion'], '2025-11-25', 'a version the server does not speak is answered with one it does');
  assert.equal(discover?.result['resultType'], 'complete');
  assert.ok((discover?.result['supportedVersions'] as string[]).includes('2026-07-28'));
  assert.equal(discover?.result['instructions'], instructions);
  assert.deepEqual(unsupported?.error?.code, -32022);
  assert.deepEqual(unsupported?.error?.data, { supported: discover?.result['supportedVersions'], requested: '1900-01-01' });
  assert.deepEqual(init?.result['capabilities'], discover?.result['capabilities']);
  assert.deepEqual((resources?.result['resources'] as { uri: string }[]).map(r => r.uri), ['joins://guide']);
  for (const reply of [read, readNow]) assert.deepEqual(reply?.result['contents'], [{ uri: 'joins://guide', mimeType: 'text/markdown', text: authoring }]);

  const tools = new Map((list?.result['tools'] as Tool[]).map(tool => [tool.name, tool]));
  assert.deepEqual([...tools.keys()], [...DOMAIN_TOOLS]);

  for (const tool of tools.values()) {
    const hints = tool.annotations ?? {};
    const isRead = READ_ONLY_TOOLS.has(tool.name);
    assert.deepEqual(Object.keys(hints).sort(), ['destructiveHint', 'idempotentHint', 'openWorldHint', 'readOnlyHint'], tool.name);
    assert.equal(hints['readOnlyHint'], isRead, tool.name);
    assert.equal(hints['destructiveHint'], !isRead, tool.name);
    assert.equal(hints['openWorldHint'], false, tool.name);
  }

  const coveredOps = new Set<string>([
    ...((tools.get('joins_read')?.inputSchema.properties['mode']?.enum ?? []).filter((v): v is string => typeof v === 'string')),
    ...((tools.get('joins_geometry')?.inputSchema.properties['op']?.enum ?? []).filter((v): v is string => typeof v === 'string')),
    ...((tools.get('joins_edit')?.inputSchema.properties['op']?.enum ?? []).filter((v): v is string => typeof v === 'string')),
    ...((tools.get('joins_presentation')?.inputSchema.properties['op']?.enum ?? []).filter((v): v is string => typeof v === 'string')),
    ...((tools.get('joins_verify')?.inputSchema.properties['mode']?.enum ?? []).filter((v): v is string => typeof v === 'string')),
    'camera',
    'build',
  ]);
  const allCliOps = new Set([...OPS.read, ...OPS.write, ...READ_OPS]);
  for (const op of allCliOps) {
    assert.ok(coveredOps.has(op), `CLI op ${op} is missing from the 8 domain MCP tools`);
  }

  const namedInDocs = ['docs/AUTHORING.md'].flatMap(file => [...fs.readFileSync(path.join(repo, file), 'utf8').matchAll(/`([a-z][a-z-]*)`/g)].map(m => m[1] as string)).filter(op => allCliOps.has(op));
  assert.ok(namedInDocs.includes('camera'), namedInDocs.join(', '));
  for (const op of namedInDocs) assert.ok(coveredOps.has(op), `${op} is named in docs but missing from the 8 domain MCP tools`);

  const writeBranches = new Map<string, { tool: Tool; branch: BranchSchema }>();
  for (const toolName of ['joins_edit', 'joins_presentation'] as const) {
    const tool = tools.get(toolName);
    if (!tool) continue;
    for (const b of tool.inputSchema.oneOf ?? []) {
      const op = b.properties?.['op']?.const;
      if (typeof op === 'string') writeBranches.set(op, { tool, branch: b });
    }
  }
  for (const op of WRITE_OPS) {
    const entry = writeBranches.get(op);
    assert.ok(entry, `WRITE_OPS member ${op} missing oneOf branch`);
    const requiresReason = entry.tool.inputSchema.required.includes('reason') || (entry.branch.required ?? []).includes('reason');
    assert.ok(requiresReason && entry.tool.inputSchema.properties['reason']?.type === 'string', `${op} hides its required reason`);
  }

  const cam = tools.get('joins_camera');
  assert.deepEqual(Object.keys(cam?.inputSchema.properties ?? {}).sort(), ['appearance', 'chapter', 'config', 'cover', 'dataset', 'id', 'ids', 'mode', 'shots', 'tint']);
  for (const retired of ['joins_look', 'joins_frame', 'joins_camera_data', 'joins_render', 'joins_adopt', 'joins_write_sequence', 'joins_install_preview', 'joins_add', 'joins_graph', 'joins_check', 'joins_gate', 'joins_set_camera']) {
    assert.equal(tools.has(retired), false, `${retired} should be consolidated into the 8 domain tools`);
  }
});

test('domain tools dispatch cleanly, batch geometry reads, guard presentation batches, and keep joins_verify read-only', async t => {
  const repo = path.resolve(import.meta.dirname, '../..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-mcp-dispatch-'));
  const fakeApi = `
    let calls = 0;
    export async function handle(req) {
      calls++;
      if (req.op === 'section') {
        return { ok: true, op: 'section', received: req, image: { data: String(req.around ?? 'IMG'), mimeType: 'image/png', legend: [], scaleMmPerPixel: 1 } };
      }
      if (req.op === 'neighbours' && req.part === 'MISSING') {
        return { ok: false, op: 'neighbours', refused: true, problems: [{ code: 'UNKNOWN_PART', message: 'missing' }] };
      }
      return { ok: true, op: req.op, received: req, calls };
    }
  `;
  const loader = path.join(temp, 'mcp-dispatch-hook.mjs');
  fs.writeFileSync(loader, `import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      if (specifier === '../server/joins/api.ts') return { url: ${JSON.stringify('data:text/javascript,' + encodeURIComponent(fakeApi))}, shortCircuit: true };
      return next(specifier, context);
    } });`);
  const calls = [
    { id: 1, name: 'joins_read', arguments: { mode: 'graph', dataset: 'demo' } },
    { id: 2, name: 'joins_read', arguments: { mode: 'nope', dataset: 'demo' } },
    { id: 3, name: 'joins_geometry', arguments: { dataset: 'demo', config: 'FI', queries: [{ op: 'distance', a: 'A', b: 'B' }, { op: 'section', around: 'FIRST', image: true }, { op: 'section', around: 'SECOND', image: true }] } },
    { id: 4, name: 'joins_geometry', arguments: { dataset: 'demo', op: 'distance', queries: [{ op: 'distance', a: 'A', b: 'B' }] } },
    { id: 5, name: 'joins_geometry', arguments: { dataset: 'demo', queries: [{ op: 'distance', a: 'A', b: 'B' }, { op: 'neighbours', part: 'MISSING' }] } },
    { id: 6, name: 'joins_geometry', arguments: { dataset: 'demo', queries: [{ op: 'distance', a: 'A', b: 'B' }, { op: 'bogus' }] } },
    { id: 7, name: 'joins_geometry', arguments: { dataset: 'demo', queries: [{ op: 'distance', dataset: 'other', a: 'A', b: 'B' }] } },
    { id: 8, name: 'joins_edit', arguments: { dataset: 'demo', expectedRev: 1, reason: 'missing op' } },
    { id: 9, name: 'joins_edit', arguments: { op: 'bogus', dataset: 'demo', expectedRev: 1, reason: 'bad op' } },
    { id: 10, name: 'joins_presentation', arguments: { op: 'batch', dataset: 'demo', expectedRev: 1, reason: 'polish', ops: [{ op: 'set-camera', id: 's1', camera: { view: 'FRONT' } }] } },
    { id: 11, name: 'joins_presentation', arguments: { op: 'batch', dataset: 'demo', expectedRev: 1, reason: 'bad', ops: [{ op: 'add', join: { id: 'j1' } }] } },
    { id: 12, name: 'joins_verify', arguments: { mode: 'compile', dataset: 'demo', report: 'summary' } },
    { id: 13, name: 'joins_verify', arguments: { mode: 'compile', dataset: 'demo', write: true } },
    { id: 14, name: 'joins_camera', arguments: { dataset: 'demo', mode: 'shots', id: 'j1' } },
    { id: 15, name: 'joins_build', arguments: { dataset: 'demo', expectedRev: 2 } },
    { id: 16, name: 'joins_build', arguments: { dataset: 'demo', storeOnly: true } },
  ];
  const input = calls.map(c => JSON.stringify({ jsonrpc: '2.0', id: c.id, method: 'tools/call', params: { name: c.name, arguments: c.arguments } })).join('\n') + '\n';
  const run = spawnSync(process.execPath, ['--import', loader, 'scripts/joins_mcp.ts'], { cwd: repo, input, encoding: 'utf8', timeout: 30000 });
  t.after(() => { fs.rmSync(temp, { recursive: true, force: true }); });
  assert.equal(run.status, 0, run.stderr);
  const replies = new Map(run.stdout.trim().split('\n').map(line => {
    const parsed = JSON.parse(line) as { id: number; result: { isError?: boolean; content: { type: string; text?: string; data?: string }[] } };
    return [parsed.id, parsed.result] as const;
  }));
  const body = (id: number) => JSON.parse(replies.get(id)?.content[0]?.text ?? '{}') as Record<string, unknown>;

  assert.equal(replies.get(1)?.isError, false);
  assert.equal((body(1)['received'] as Record<string, unknown>)['op'], 'graph');

  assert.equal(replies.get(2)?.isError, true);
  assert.equal(((body(2)['problems'] as { code: string }[])[0])?.code, 'BAD_SHAPE');

  assert.equal(replies.get(3)?.isError, false);
  const geoResults = body(3)['results'] as { op: string; received: Record<string, unknown>; image?: { imageIndex: number } }[];
  assert.equal(geoResults.length, 3);
  assert.equal(geoResults[0]?.received['config'], 'FI');
  assert.equal(geoResults[1]?.image?.imageIndex, 0);
  assert.equal(geoResults[2]?.image?.imageIndex, 1);
  assert.equal(replies.get(3)?.content[1]?.data, 'FIRST');
  assert.equal(replies.get(3)?.content[2]?.data, 'SECOND');

  assert.equal(replies.get(4)?.isError, true);
  assert.match(String(((body(4)['problems'] as { message: string }[])[0])?.message), /not both/);

  assert.equal(replies.get(5)?.isError, true);
  assert.equal(body(5)['ok'], false);
  assert.equal((body(5)['results'] as { ok: boolean }[]).map(r => r.ok).join(','), 'true,false');

  assert.equal(replies.get(6)?.isError, true);
  assert.equal(((body(6)['problems'] as { code: string }[])[0])?.code, 'BAD_SHAPE');

  assert.equal(replies.get(7)?.isError, true);
  assert.match(String(((body(7)['problems'] as { message: string }[])[0])?.message), /override the top-level dataset/);

  assert.equal(replies.get(8)?.isError, true);
  assert.equal(((body(8)['problems'] as { code: string }[])[0])?.code, 'BAD_SHAPE');
  assert.equal(replies.get(9)?.isError, true);
  assert.equal(((body(9)['problems'] as { code: string }[])[0])?.code, 'BAD_SHAPE');

  assert.equal(replies.get(10)?.isError, false);
  assert.equal((body(10)['received'] as Record<string, unknown>)['op'], 'batch');
  assert.equal(body(10)['calls'], 7, 'invalid query batch #6 and #7 must fail before calling handle');

  assert.equal(replies.get(11)?.isError, true);
  assert.match(String(((body(11)['problems'] as { message: string }[])[0])?.message), /only accepts presentation ops/);

  assert.equal(replies.get(12)?.isError, false);
  assert.equal((body(12)['received'] as Record<string, unknown>)['op'], 'compile');
  assert.equal((body(12)['received'] as Record<string, unknown>)['write'], false);

  assert.equal(replies.get(13)?.isError, true);
  assert.match(String(((body(13)['problems'] as { message: string }[])[0])?.message), /read-only/);

  assert.equal(replies.get(14)?.isError, false);
  assert.equal((body(14)['received'] as Record<string, unknown>)['op'], 'camera');
  assert.equal((body(14)['received'] as Record<string, unknown>)['mode'], 'shots');

  assert.equal(replies.get(15)?.isError, false);
  assert.equal((body(15)['received'] as Record<string, unknown>)['op'], 'build');

  assert.equal(replies.get(16)?.isError, false);
  assert.equal((body(16)['received'] as Record<string, unknown>)['op'], 'compile');
  assert.equal((body(16)['received'] as Record<string, unknown>)['write'], true);
});

test('lightweight ping responds while a slow tool call is active, and cancellation skips queued requests before execution', async t => {
  const repo = path.resolve(import.meta.dirname, '../..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-mcp-queue-'));
  const fakeApi = `
    const seen = [];
    export async function handle(req) {
      seen.push(req.dataset);
      if (req.dataset === 'slow') await new Promise(resolve => setTimeout(resolve, 180));
      return { ok: true, dataset: req.dataset, seen: [...seen] };
    }
  `;
  const loader = path.join(temp, 'mcp-queue-hook.mjs');
  fs.writeFileSync(loader, `import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      if (specifier === '../server/joins/api.ts') return { url: ${JSON.stringify('data:text/javascript,' + encodeURIComponent(fakeApi))}, shortCircuit: true };
      return next(specifier, context);
    } });`);
  const child = spawn(process.execPath, ['--import', loader, 'scripts/joins_mcp.ts'], { cwd: repo, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => { child.kill(); fs.rmSync(temp, { recursive: true, force: true }); });
  const exited = once(child, 'exit');
  let output = '', errors = '';
  child.stderr.setEncoding('utf8').on('data', (data: string) => { errors += data; });
  type Reply = { id: number; result?: { content?: { text?: string }[] } };
  const replies = new Promise<Reply[]>((resolve, reject) => {
    child.on('error', reject);
    child.stdout.setEncoding('utf8').on('data', (data: string) => {
      output += data;
      const parsed = output.split('\n').slice(0, -1).map(line => JSON.parse(line) as Reply);
      if (parsed.length >= 3) resolve(parsed);
    });
    child.on('exit', code => { reject(new Error(`MCP exited ${String(code)}: ${errors}`)); });
  });
  const send = (msg: Record<string, unknown>): void => { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n'); };
  send({ id: 1, method: 'tools/call', params: { name: 'joins_verify', arguments: { mode: 'check', dataset: 'slow' } } });
  send({ id: 2, method: 'tools/call', params: { name: 'joins_verify', arguments: { mode: 'check', dataset: 'cancelled-queued' } } });
  send({ id: 3, method: 'tools/call', params: { name: 'joins_verify', arguments: { mode: 'check', dataset: 'ran-after' } } });
  send({ method: 'notifications/cancelled', params: { requestId: 2 } });
  send({ id: 4, method: 'ping' });
  const received = await replies;
  child.stdin.end();
  assert.equal((await exited)[0], 0, errors);
  assert.deepEqual(received.map(r => r.id), [4, 1, 3], 'ping must beat the slow call, and cancelled id 2 must never reply');
  const after = JSON.parse(received[2]?.result?.content?.[0]?.text ?? '{}') as { seen?: string[] };
  assert.deepEqual(after.seen, ['slow', 'ran-after'], 'cancelled queued request must be skipped before execution');
});

test('joins_mcp prints usage on --help and flushes responses larger than 8 KB on piped stdin EOF', async t => {
  const repo = path.resolve(import.meta.dirname, '../..');
  const help = spawnSync(process.execPath, ['scripts/joins_mcp.ts', '--help'], { cwd: repo, encoding: 'utf8', timeout: 10000 });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /usage: node scripts\/joins_mcp\.ts/);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-mcp-drain-'));
  const big = 'x'.repeat(131072);
  const fakeApi = `export async function handle() { return { ok: true, payload: ${JSON.stringify(big)} }; }`;
  const loader = path.join(temp, 'mcp-drain-hook.mjs');
  fs.writeFileSync(loader, `import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      if (specifier === '../server/joins/api.ts') return { url: ${JSON.stringify('data:text/javascript,' + encodeURIComponent(fakeApi))}, shortCircuit: true };
      return next(specifier, context);
    } });`);
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const child = spawn(process.execPath, ['--import', loader, 'scripts/joins_mcp.ts'], { cwd: repo, stdio: ['pipe', 'pipe', 'pipe'] });
  const chunks: Buffer[] = [];
  let errors = '';
  child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
  child.stderr.setEncoding('utf8').on('data', (data: string) => { errors += data; });
  const exited = once(child, 'exit');
  const ended = once(child.stdout, 'end');
  child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'joins_read', arguments: { mode: 'ops', dataset: 'big' } } }) + '\n');
  assert.equal((await exited)[0], 0, errors);
  await ended;
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8').trim()) as { result?: { content?: { text?: string }[] } };
  const body = JSON.parse(parsed.result?.content?.[0]?.text ?? '{}') as { payload?: string };
  assert.equal(body.payload?.length, big.length, 'full 128 KB JSON-RPC payload must arrive intact over a pipe');
});

test('joins_guide counts symlinked notes, resolves aliases and linked views via knowledge index, warns on missing or ambiguous entries, and keeps external notes isolated', t => {
  const repo = path.resolve(import.meta.dirname, '../..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-mcp-knowledge-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = path.join(root, 'store');
  const state = path.join(root, 'state');
  const external = path.join(root, 'external-notes');
  fs.mkdirSync(path.join(store, 'demo'), { recursive: true });
  fs.mkdirSync(external, { recursive: true });
  const memoryNote = path.join(external, 'memory.md');
  const checksNote = path.join(external, 'checks.md');
  fs.writeFileSync(memoryNote, '# Memory\n');
  fs.writeFileSync(checksNote, '# Checks\n');
  storePlan(path.join(store, 'demo', 'graph.json'), {
    ...emptyGraph('demo'),
    rev: 9,
    vars: { lift: { value: 25, type: 'distance', why: 'Clears frame.' } },
  });

  // Private session wires symlinked notes and an index mapping aliases and linked views.
  const kDemo = path.join(state, 'knowledge', 'demo');
  fs.mkdirSync(kDemo, { recursive: true });
  fs.symlinkSync(memoryNote, path.join(kDemo, 'memory.md'));
  fs.symlinkSync(checksNote, path.join(kDemo, 'checks.md'));
  fs.symlinkSync(path.join(external, 'missing.md'), path.join(kDemo, 'broken.md'));
  fs.writeFileSync(path.join(state, 'knowledge', 'index.json'), JSON.stringify({
    aliases: {
      'demo-view': 'demo',
      'Demo Project': 'demo',
      'ambig-alias': 'ambig-alias',
    },
    projects: {
      demo: {
        dataset: 'demo',
        folder: 'demo',
        links: [
          { role: 'memory', path: memoryNote },
          { role: 'checks', path: checksNote },
        ],
      },
      'ambig-alias': {
        warnings: ['Ambiguous project match for ambig-alias: alpha.md, beta.md.'],
      },
      'Ambiguous Display Name': {
        warnings: ['Ambiguous project match for Ambiguous Display Name: alpha.md, beta.md.'],
      },
    },
  }));

  const callGuideRaw = (dataset: string, stateDir: string) => {
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'joins_guide', arguments: { dataset } } }) + '\n';
    const run = spawnSync(process.execPath, ['scripts/joins_mcp.ts'], {
      cwd: repo, input, encoding: 'utf8', timeout: 30000,
      env: { ...process.env, JOINS_STORE_DIR: store, MONOLITH_STUDIO_STATE_ROOT: stateDir },
    });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout.trim()) as { result: { isError?: boolean; content: { text: string }[] } };
  };
  const callGuide = (dataset: string, stateDir: string) => {
    const reply = callGuideRaw(dataset, stateDir);
    assert.equal(reply.result.isError ?? false, false, reply.result.content[0]?.text);
    const text = reply.result.content[0]?.text ?? '';
    return JSON.parse(text.slice(text.indexOf('{', text.indexOf('## Preferences of')))) as {
      dataset: string;
      requestedDataset?: string;
      rev: number;
      sharedValues: Record<string, unknown>;
      knowledge: { folder?: string; files: number; omittedLinks?: number; resolved?: string; links: Array<{ role?: string; name?: string; path: string }>; warnings: string[] };
    };
  };

  // Canonical dataset sees both symlinked notes, returns links, and warns about the broken symlink.
  const canonical = callGuide('demo', state);
  assert.equal(canonical.dataset, 'demo');
  assert.equal(canonical.rev, 9);
  assert.equal(canonical.knowledge.files, 2);
  assert.deepEqual(canonical.knowledge.links, [
    { role: 'memory', path: memoryNote },
    { role: 'checks', path: checksNote },
  ]);
  assert.ok(canonical.knowledge.warnings.some(w => /Broken or unreadable knowledge link: broken\.md/.test(w)));

  // Linked view and display-name alias resolve to the same memory, checks, and graph preferences.
  for (const alias of ['demo-view', 'Demo Project']) {
    const resolved = callGuide(alias, state);
    assert.equal(resolved.dataset, 'demo');
    assert.equal(resolved.requestedDataset, alias);
    assert.equal(resolved.rev, 9);
    assert.deepEqual(resolved.sharedValues, { lift: { value: 25, why: 'Clears frame.' } });
    assert.equal(resolved.knowledge.resolved, 'demo');
    assert.equal(resolved.knowledge.files, 2);
    assert.deepEqual(resolved.knowledge.links, canonical.knowledge.links);
  }

  // Ambiguous entries surface their warning cleanly and never fabricate an unknown folder.
  const ambiguous = callGuide('ambig-alias', state);
  assert.equal(ambiguous.knowledge.files, 0);
  assert.ok(ambiguous.knowledge.warnings.some(w => /Ambiguous project match/.test(w)));
  const ambiguousDisplay = callGuide('Ambiguous Display Name', state);
  assert.equal(ambiguousDisplay.rev, 0);
  assert.equal(ambiguousDisplay.knowledge.folder, undefined);
  assert.ok(ambiguousDisplay.knowledge.warnings.some(w => /Ambiguous project match/.test(w)));

  // Unresolvable non-dataset names are refused both with and without an index.
  const collabState = path.join(root, 'collab-state');
  for (const stateDir of [collabState, state]) {
    for (const bad of ['My Printer', '../../etc']) {
      const refused = callGuideRaw(bad, stateDir);
      assert.equal(refused.result.isError, true, `${bad} must be refused`);
      assert.match(refused.result.content[0]?.text ?? '', /is not a dataset id/);
      assert.doesNotMatch(refused.result.content[0]?.text ?? '', /knowledge\/unknown/);
    }
  }

  // Collaborator session with a clean state root never receives private notes or external links.
  const collab = callGuide('demo', collabState);
  assert.equal(collab.knowledge.files, 0);
  assert.deepEqual(collab.knowledge.links, []);
  assert.ok(collab.knowledge.warnings.some(w => /No project knowledge files found/.test(w)));
  assert.equal(JSON.stringify(collab).includes(external), false);

  // A linked folder with many notes keeps the full file count but caps listed links so the guide is not buried.
  const largeNotes = path.join(root, 'large-notes');
  fs.mkdirSync(largeNotes, { recursive: true });
  for (let i = 0; i < 600; i++) fs.writeFileSync(path.join(largeNotes, `note-${String(i).padStart(4, '0')}.md`), `# Note ${String(i)}\n`);
  const largeState = path.join(root, 'large-state');
  fs.mkdirSync(path.join(largeState, 'knowledge'), { recursive: true });
  fs.symlinkSync(largeNotes, path.join(largeState, 'knowledge', 'demo'));
  const largeRaw = callGuideRaw('demo', largeState);
  assert.equal(largeRaw.result.isError ?? false, false);
  const largeText = largeRaw.result.content[0]?.text ?? '';
  assert.ok(largeText.length < 25000, `joins_guide output must stay bounded, got ${String(largeText.length)} chars`);
  const largeBody = JSON.parse(largeText.slice(largeText.indexOf('{', largeText.indexOf('## Preferences of')))) as {
    knowledge: { files: number; omittedLinks?: number; links: Array<{ name?: string; path: string }>; warnings: string[] };
  };
  assert.equal(largeBody.knowledge.files, 600);
  assert.equal(largeBody.knowledge.links.length, 20);
  assert.equal(largeBody.knowledge.omittedLinks, 580);
  assert.ok(largeBody.knowledge.warnings.some(w => /Showing 20 of 600 discovered knowledge files \(580 omitted\)/.test(w)));

  // Many broken links in a knowledge folder cap individual discovery warnings and keep joins_guide bounded.
  const brokenState = path.join(root, 'broken-state');
  const brokenDemo = path.join(brokenState, 'knowledge', 'demo');
  fs.mkdirSync(brokenDemo, { recursive: true });
  for (let i = 0; i < 600; i++) fs.symlinkSync(path.join(external, `missing-${String(i).padStart(4, '0')}.md`), path.join(brokenDemo, `note-${String(i).padStart(4, '0')}.md`));
  const brokenRaw = callGuideRaw('demo', brokenState);
  assert.equal(brokenRaw.result.isError ?? false, false);
  const brokenText = brokenRaw.result.content[0]?.text ?? '';
  assert.ok(brokenText.length < 25000, `joins_guide output with broken links must stay bounded, got ${String(brokenText.length)} chars`);
  const brokenBody = JSON.parse(brokenText.slice(brokenText.indexOf('{', brokenText.indexOf('## Preferences of')))) as {
    knowledge: { files: number; links: Array<{ name?: string; path: string }>; warnings: string[] };
  };
  assert.equal(brokenBody.knowledge.files, 0);
  assert.equal(brokenBody.knowledge.warnings.filter(w => w.startsWith('Broken or unreadable knowledge link:')).length, 20);
  assert.ok(brokenBody.knowledge.warnings.some(w => /580 more knowledge discovery warnings omitted/.test(w)));
  assert.equal(brokenBody.knowledge.warnings.length, 21);

  // Relative links in index.json resolve against the knowledge root rather than process.cwd(), while absolute links may point outside.
  const relState = path.join(root, 'rel-state');
  const relKnowledge = path.join(relState, 'knowledge');
  fs.mkdirSync(path.join(relKnowledge, 'demo'), { recursive: true });
  const sharedNote = path.join(relKnowledge, 'shared.md');
  const localNote = path.join(relKnowledge, 'demo', 'local.md');
  fs.writeFileSync(sharedNote, '# Shared\n');
  fs.writeFileSync(localNote, '# Local\n');
  fs.writeFileSync(path.join(relKnowledge, 'index.json'), JSON.stringify({
    projects: {
      demo: {
        dataset: 'demo',
        folder: 'demo',
        links: [
          { role: 'shared', path: 'shared.md' },
          { role: 'local', path: 'demo/local.md' },
          { role: 'external', path: memoryNote },
        ],
      },
    },
  }));
  const relResolved = callGuide('demo', relState);
  assert.equal(relResolved.knowledge.files, 1);
  assert.deepEqual(relResolved.knowledge.links, [
    { role: 'shared', path: sharedNote },
    { role: 'local', path: localNote },
    { role: 'external', path: memoryNote },
  ]);
  assert.deepEqual(relResolved.knowledge.warnings, []);
});
