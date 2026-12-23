// The public Builder project document.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as project from '../../pipeline/builder_project_projection.ts';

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
