import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', hash: '', pathname: '/builder.html' }) as unknown as Location;

const { CONFIGURATION_STATE, setConfiguration } = await import('./state-configuration.js');
const { MATRIX_STATE, setMatrix } = await import('./state-matrix.js');
const { applyCfgCode, currentBuildId, pickCfgValue } = await import('./config-resolve.js');
const { PROJECT_STATE, setProject } = await import('./state-project.js');

const cfg = () => ({ ...CONFIGURATION_STATE.treeCfg });

test('inclusion fields cannot be picked through Configure, while saved links carrying inclusion letters still open', () => {
  const original = MATRIX_STATE.MAT;
  const originalConfig = { ...CONFIGURATION_STATE.treeCfg };
  try {
    setMatrix('MAT', {
      version: 1,
      tabs: [{ id: 'base', label: 'Base', include: 'with_base' }, { id: 'mod', label: 'Mod' }],
      axes: [
        { id: 'with_base', label: 'Base', tab: 'base', values: [{ code: 'Y', default: true }, { code: 'N' }] },
        { id: 'drive', label: 'Drive', tab: 'base', values: [{ code: '2', label: '2WD' }, { code: 'A', label: 'AWD', default: true }] },
        { id: 'with_mod', label: 'Mod', tab: 'mod', values: [{ code: 'Y', default: true }, { code: 'N' }] },
        { id: 'style', label: 'Style', tab: 'mod', values: [{ code: 'S', label: 'Standard', default: true }, { code: 'H', label: 'Handled' }] },
      ],
      codeOrder: ['drive', 'style', 'with_base', 'with_mod'],
      sections: [{ id: 'OPT', label: 'Options' }],
      rows: [],
    });
    setConfiguration('treeCfg', { with_base: 'Y', drive: 'A', with_mod: 'Y', style: 'S' });
    pickCfgValue('with_mod', 'N');
    assert.equal(CONFIGURATION_STATE.treeCfg.with_mod, 'Y', 'Configure cannot turn an included project off');
    pickCfgValue('with_base', 'N');
    assert.equal(CONFIGURATION_STATE.treeCfg.with_base, 'Y', 'Configure cannot turn a base project off');
    assert.equal(applyCfgCode('2-H-Y-N'), true, 'a saved link carrying inclusion letters still opens');
    assert.deepEqual(cfg(), { with_base: 'Y', drive: '2', with_mod: 'N', style: 'H' });
    assert.equal(applyCfgCode('A-H-Y-Y'), true, 'and opens with the included mod when the link spells Y');
    assert.deepEqual(cfg(), { with_base: 'Y', drive: 'A', with_mod: 'Y', style: 'H' });
  } finally {
    setMatrix('MAT', original);
    setConfiguration('treeCfg', originalConfig);
  }
});

test('a project with no options keys its saved state by project, while its address code is ALL', () => {
  const original = MATRIX_STATE.MAT, originalKey = PROJECT_STATE.dsKey;
  try {
    setMatrix('MAT', { version: 1, axes: [], sections: [], rows: [] });
    setConfiguration('treeCfg', {});
    assert.equal(applyCfgCode('ALL'), true, 'the one-build link opens');
    for (const dataset of ['first-single', 'second-single']) {
      setProject('dsKey', dataset);
      assert.equal(currentBuildId(), dataset, 'thumbnails and download state stay with ' + dataset);
    }
  } finally {
    setMatrix('MAT', original);
    setProject('dsKey', originalKey);
  }
});
