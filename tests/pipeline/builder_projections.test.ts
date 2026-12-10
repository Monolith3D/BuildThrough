// The public Builder project document and the Builder's sequence projection.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as project from '../../pipeline/builder_project_projection.ts';
import * as sequence from '../../pipeline/builder_sequence_projection.ts';
import { at, must } from '../../server/checked.ts';

interface View { r: number[]; f: number; z: number; ground?: { face: string; reason?: string } }
interface SeqStep { id: string; title: string; internalWorkflow?: string; views?: Record<string, View> }
interface StageTimeline {
  id: string;
  segments: { kind: string; stepKey: string }[];
}
interface SequenceDoc {
  version: number; _rev: number; format: string; dataset: string;
  seq: { steps: SeqStep[]; groups: unknown[]; stageTimelines: { stage_a: StageTimeline; stage_b: StageTimeline } };
}

test('the public project document keeps only public fields', () => {
  const authored = {
    _rev: 17,
    steps: { private: { title: 'Not public' } },
    groups: { private: { created: true } },
    inserts: [{ id: 'private' }],
    deletedKeys: { private: true },
    geometryRoles: { geo_a: { screw: true } },
    geometryMeta: { geo_a: { description: 'Fastener' } },
    geometryAppearances: { geo_a: { slots: { 'n:steel': 'n:builder-steel' } } },
    phases: { narration: { Assemble: { intro: 'Build it.' } } },
  };
  const document = project.projectAuthoredDoc(authored, 'sample');
  assert.equal(document.version, project.VERSION);
  assert.equal(document.dataset, 'sample');
  assert.equal(document.sourceRevision, 17);
  assert.equal((document.geometryRoles as { geo_a: { screw: boolean } }).geo_a.screw, true);
  for (const hidden of ['steps', 'groups', 'inserts', 'deletedKeys', 'roleGroup', '_rev']) assert.ok(!(hidden in document));
});

test('only explicit links under the owning project are bundled as project downloads', () => {
  const base = 'variants/projects/sample/';
  const print = base + 'downloads/Clamp.stl';
  const drawing = base + 'downloads/Outline.dxf';
  const authored = { geometryMeta: { geo_a: { links: [
    { url: print }, { url: print }, { url: drawing },
    { url: 'https://example.com/Clamp.stl' },
    { url: 'variants/projects/other/downloads/Other.stl' },
    { url: base + 'downloads/../Other.stl' },
    { url: base + 'downloads/other%2fMarker.step' },
    { url: base + 'downloads/preview.html' },
  ] } } };
  assert.deepEqual(project.projectDownloads(project.projectAuthoredDoc(authored, 'sample'), base), [print, drawing]);
});

test('project JPEGs allow colour profiles and reject metadata in later scans or appended images', () => {
  const start = Buffer.from([255, 0xd8]);
  const scan = Buffer.from([255, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 6, 255, 0, 255, 0xd0, 7]);
  const end = Buffer.from([255, 0xd9]);
  const segment = (marker: number, label: string) => {
    const payload = Buffer.from(label);
    return Buffer.concat([Buffer.from([255, marker, 0, payload.length + 2]), payload]);
  };
  const jpeg = Buffer.concat([start, segment(0xe2, 'ICC_PROFILE\0\x01\x01profile'), scan, scan, end]);
  assert.equal(project.unsafeProjectJpeg(jpeg), false);
  for (const marker of [0xe1, 0xe2, 0xed, 0xfe]) {
    const metadata = segment(marker, 'MPF\0');
    assert.equal(project.unsafeProjectJpeg(Buffer.concat([start, metadata, scan, end])), true);
    assert.equal(project.unsafeProjectJpeg(Buffer.concat([start, scan, metadata, scan, end])), true);
  }
  assert.equal(project.unsafeProjectJpeg(Buffer.concat([jpeg, jpeg])), true);
  assert.equal(project.unsafeProjectJpeg(jpeg.subarray(0, -2)), true);
});

function sequenceDocument(): SequenceDoc {
  return {
    version: 1,
    _rev: 7,
    format: 'monolith-sequence-doc-v1',
    dataset: 'sample',
    seq: {
      steps: [
        { id: 's1', title: 'Seat the bearing', internalWorkflow: 'check the shim order first' },
        { id: 's2', title: 'Close the joint', views: { 0: { r: [0, 0, 0, 1], f: 0, z: 1, ground: { face: 'LEFT', reason: 'the extrusion lies on its side' } }, 1: { r: [0, 0, 0, 1], f: 0, z: 1 } } },
      ],
      groups: [],
      stageTimelines: {
        stage_a: { id: 'stage_a', segments: [{ kind: 'step', stepKey: 's1' }] },
        stage_b: { id: 'stage_b', segments: [] },
      },
    },
  };
}

test('the sequence projection strips only the authoring fields', () => {
  const projected = sequence.projectSequenceDoc(sequenceDocument()) as SequenceDoc;
  assert.ok(!('internalWorkflow' in at(projected.seq.steps, 0)));
  assert.deepEqual(must(at(projected.seq.steps, 1).views, 'the s2 views')[0]?.ground, { face: 'LEFT' }, 'the ground face stays, its reason goes');
  // Everything else is identical: this is a transport saving, never an edit.
  const expected = sequenceDocument();
  delete at(expected.seq.steps, 0).internalWorkflow;
  delete must(must(at(expected.seq.steps, 1).views, 'the s2 views')[0]?.ground, 'the s2 ground').reason;
  assert.deepEqual(projected, expected);
});

test('the sequence projection never touches the authoring record', () => {
  const source = sequenceDocument();
  sequence.projectSequenceDoc(source);
  assert.equal(at(source.seq.steps, 0).internalWorkflow, 'check the shim order first');
  assert.equal(must(at(source.seq.steps, 1).views, 'the s2 views')[0]?.ground?.reason, 'the extrusion lies on its side');
});

test('malformed documents pass through unchanged', () => {
  for (const value of [null, [], 'text', {}, { seq: [] }]) assert.equal(sequence.projectSequenceDoc(value), value);
});
