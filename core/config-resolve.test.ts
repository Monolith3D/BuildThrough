import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', hash: '', pathname: '/builder.html' }) as unknown as Location;

const { CONFIGURATION_STATE, setConfiguration } = await import('./state-configuration.ts');
const { MATRIX_STATE, setMatrix } = await import('./state-matrix.ts');
const { applyCfgCode, currentBuildId, normalizeCfg, pickCfgValue } = await import('./config-resolve.ts');
const { PROJECT_STATE, setProject } = await import('./state-project.ts');

const cfg = () => ({ ...CONFIGURATION_STATE.treeCfg });

test('a project with no options keys its saved state by project, while its address code is ALL', () => {
  const original = MATRIX_STATE.MAT, originalKey = PROJECT_STATE.projKey;
  try {
    setMatrix('MAT', { version: 1, axes: [], sections: [], rows: [] });
    setConfiguration('treeCfg', {});
    assert.equal(applyCfgCode('ALL'), true, 'the one-build link opens');
    for (const dataset of ['first-single', 'second-single']) {
      setProject('projKey', dataset);
      assert.equal(currentBuildId(), dataset, 'thumbnails and download state stay with ' + dataset);
    }
  } finally {
    setMatrix('MAT', original);
    setProject('projKey', originalKey);
  }
});

test('build IDs follow the route during loading and the selected size after loading', () => {
  const matrix = MATRIX_STATE.MAT, project = PROJECT_STATE.projKey, hash = location.hash;
  const { treeCfg, cfgSize } = CONFIGURATION_STATE;
  const height = { id: 'build_z', min: 250, max: 350, step: 50, default: 300 };
  const base = { version: 1, axes: [], sections: [], rows: [] };
  try {
    setProject('projKey', 'adjustable');
    location.hash = '#adjustable/ALL-350';
    setMatrix('MAT', null);
    assert.equal(currentBuildId(), 'ALL-350');
    setMatrix('MAT', { ...base, dimensions: [height] });
    setConfiguration('treeCfg', {});
    for (const size of [250, 300, 350]) {
      setConfiguration('cfgSize', { build_z: size });
      assert.equal(currentBuildId(), 'ALL-' + size);
    }
    setMatrix('MAT', { ...base, dimensions: [{ ...height, min: 300, max: 300 }] });
    assert.equal(currentBuildId(), 'adjustable');
    setMatrix('MAT', { ...base, axes: [{ id: 'mode', values: [{ code: 'A' }] }] });
    setConfiguration('treeCfg', { mode: 'A' });
    assert.equal(currentBuildId(), 'A');
  } finally {
    location.hash = hash;
    setMatrix('MAT', matrix);
    setProject('projKey', project);
    setConfiguration('treeCfg', treeCfg);
    setConfiguration('cfgSize', cfgSize);
  }
});

test('normalizeCfg and pickCfgValue recompute size keys after exclusions and intent restoration change active bounds', () => {
  const original = MATRIX_STATE.MAT;
  const originalConfig = { ...CONFIGURATION_STATE.treeCfg };
  const originalSize = CONFIGURATION_STATE.cfgSize;
  try {
    setMatrix('MAT', {
      version: 1,
      axes: [
        { id: 'family', values: [{ code: 'FL', default: true }, { code: 'FI' }] },
        { id: 'mod', values: [{ code: 'N', default: true }, { code: 'Y' }] },
        { id: 'size', fromDimensions: ['bx'], values: [{ code: '250' }, { code: '300', default: true }, { code: '350' }] },
      ],
      dimensions: [
        { id: 'bx', min: 150, max: 500, step: 10, default: 300, bounds: [{ when: { family: ['FI'] }, min: 250, max: 350, step: 50, snap: true }] },
      ],
      sections: [],
      rows: [
        { id: 'opt_mod_Y', kind: 'option', optAxis: 'mod', optCode: 'Y', cells: { family: { FL: 'out' } } },
      ],
    });
    setConfiguration('cfgSize', { bx: 320 });
    setConfiguration('treeCfg', { family: 'FL', mod: 'Y', size: '320' });
    normalizeCfg('mod');
    assert.deepEqual(cfg(), { family: 'FI', mod: 'Y', size: '300' }, 'normalizeCfg alone recomputes the key after resolution flips family');
    setConfiguration('treeCfg', { family: 'FL', mod: 'N', size: '300' });
    normalizeCfg();
    assert.deepEqual(cfg(), { family: 'FL', mod: 'N', size: '320' });
    pickCfgValue('mod', 'Y');
    assert.deepEqual(cfg(), { family: 'FI', mod: 'Y', size: '300' }, 'size key reflects FI bounds immediately after exclusion flips family');
    pickCfgValue('mod', 'N');
    assert.deepEqual(cfg(), { family: 'FL', mod: 'N', size: '320' }, 'size key reflects FL bounds again after intent restoration flips family back');
  } finally {
    setMatrix('MAT', original);
    setConfiguration('treeCfg', originalConfig);
    setConfiguration('cfgSize', originalSize);
  }
});
