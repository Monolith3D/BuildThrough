// The import stages run the TypeScript pipeline: the STEP intake as its own
// Node process on the OpenCascade kernel, then the identity gate in process.
// A full green import through promotion runs in studio_import_fidelity.test.ts,
// studio_import_promotion_data.test.ts, and studio_import_promotion_geometry.test.ts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { at } from '../../server/checked.ts';
import { resolvePath } from '../../server/files.ts';
import { parse } from '../../server/storage_json.ts';
import { importPipeline, runGate0Stage, runIntakeStage } from '../../pipeline/studio_import.ts';
import { kernelSkip, writeBoxStep } from '../pipeline/step_kernel.support.ts';

const skip = kernelSkip();

type Dict = Record<string, unknown>;
type Identity = { geomHash: string };

test('the STEP intake and the identity gate run on the TypeScript pipeline', { skip }, async () => {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-import-pipeline-')));
  try {
    const step = path.join(root, 'source.step');
    await writeBoxStep(step);
    const work = path.join(root, 'work');
    const printed: string[] = [];
    const summary = await runIntakeStage({ step }, work, line => printed.push(line));
    assert.match(summary, /^master: source\.step\nmode: step\n/);
    assert.match(summary, /\nappearance source: STEP colours$/);
    const meta = parse(fs.readFileSync(path.join(work, 'export_meta.json'), 'utf8')) as Dict;
    assert.equal(meta.mode, 'step');
    assert.equal(meta.source_fidelity_version, importPipeline.sourceFidelity.VERSION);
    const fidelity = parse(fs.readFileSync(path.join(work, importPipeline.sourceFidelity.REPORT_FILE), 'utf8')) as Dict;
    assert.equal(fidelity.ok, true);

    const gate = runGate0Stage(work);
    assert.equal(gate.ok, true, JSON.stringify(gate));
    const identities = parse(fs.readFileSync(path.join(work, 'identities.json'), 'utf8')) as Record<string, Identity>;
    const identity = at(Object.values(identities), 0);
    assert.match(identity.geomHash, /^[0-9a-f]{16}$/);
    const anomalies = parse(fs.readFileSync(path.join(work, 'anomalies.json'), 'utf8')) as Dict;
    assert.equal(anomalies.open_hard, 0);

    const conformance = importPipeline.checkDataset({ label: 'fixture', root: work, manifest: path.join(work, 'manifest.json'), glb: path.join(work, 'shared.glb'), meta: path.join(work, 'export_meta.json'), isReference: false });
    assert.equal(conformance.ok, false, 'no manifest has been built yet');
    assert.ok((conformance.issues as Dict[]).some(issue => issue.code === 'manifest-missing'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a failed intake reports the pipeline error line', { skip }, async () => {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-import-pipeline-')));
  try {
    const step = path.join(root, 'broken.step');
    fs.writeFileSync(step, 'ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n');
    await assert.rejects(runIntakeStage({ step }, path.join(root, 'work'), () => undefined), /OperationError: STEP (read|transfer) failed/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
