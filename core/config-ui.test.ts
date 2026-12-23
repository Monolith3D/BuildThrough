import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { at } from './checked.js';
import { builderAppSource } from '../builder/app-source.support.ts';

globalThis.location = ({ search: '', pathname: '/builder.html' }) as unknown as Location;

const { configurableAxes, configurableAxisStates } = await import('./config-ui.js');

const axes = [
  { id: 'finish', values: [{ code: 'matte' }, { code: 'satin' }, { code: 'gloss' }] },
  { id: 'mount', values: [{ code: 'fixed' }, { code: 'flying' }] },
  { id: 'size', values: [{ code: 'small' }, { code: 'large' }] },
  { id: 'power', values: [{ code: 'low' }, { code: 'high' }] },
];
const exclusions = new Set([
  'finish|gloss',
  'mount|flying',
  'size|small',
  'size|large',
]);

test('forced single-choice fields stay visible and inapplicable fields hide', () => {
  assert.deepEqual(
    configurableAxes(axes, exclusions).map(axis => axis.id),
    ['finish', 'mount', 'power'],
    'the configurator keeps forced single-choice fields visible and hides only inapplicable fields',
  );
  assert.deepEqual(
    configurableAxisStates(axes, exclusions).map(state => [state.axis.id, state.on]),
    [['finish', true], ['mount', true], ['size', false], ['power', true]],
    'inactive option rows remain represented so Configure can animate them closed',
  );
  assert.equal(at(axes, 0).values.map(value => value.code).join(','), 'matte,satin,gloss', 'filtering does not mutate matrix fields');
  assert.deepEqual(configurableAxes([...axes, { id: 'with_mod', values: [{ code: 'Y', label: 'Included' }, { code: 'N', label: 'Not included' }] }], exclusions).map(axis => axis.id),
    ['finish', 'mount', 'power'], 'inclusion fields are never configurable axes');
  assert.deepEqual(configurableAxes(null, exclusions), [], 'missing fields produce an empty configuration surface');
});

const source = readFileSync(new URL('./config-ui.ts', import.meta.url), 'utf8');
const { installFakeDom, tabStrip } = await import('./config-ui-dom.support.ts');
const dom = installFakeDom('cfgSel');
const { CONFIGURATION_STATE, setConfiguration } = await import('./state-configuration.js');
const { MATRIX_STATE, setMatrix } = await import('./state-matrix.js');
const { buildConfigPanel, renderConfigHead } = await import('./config-ui.js');

test('a page chosen before the first frame stays chosen, and the tabs keep one keyboard stop', () => {
  const pages = ['frame', 'doors', 'panels'].map(id => ({ id, label: id })), head = dom.head as unknown as Element;
  const draw = (open: string) => { renderConfigHead(head, pages, open, 'cfgSel', draw); };
  draw('frame');
  tabStrip(dom.tabs).click('doors');
  dom.flushFrames();
  assert.deepEqual([tabStrip(dom.tabs).active, tabStrip(dom.tabs).tabIndexes], ['doors', [-1, 0, -1]]);
  tabStrip(dom.tabs).key('doors', 'End');
  assert.equal(tabStrip(dom.tabs).active, 'panels');
  renderConfigHead(head, [], '', 'cfgSel', draw);
  assert.equal(tabStrip(dom.tabs).list, null);
});

test('the wiring the DOM cannot see', () => {
  const builderApp = builderAppSource;
  const styles = readFileSync(new URL('./studio.css', import.meta.url), 'utf8');

  assert.match(source, /seg\.className = 'seg fused stepper';/, 'a stepper wears the same fused well the choice fields wear');
  assert.match(source, /function isStepper\(seg/, 'and the thumb passes know to leave it alone');
  assert.match(source, /if\s*\(isStepper\(seg\)\)\s*return;/g, 'the guard is on the passes that iterate every fused segment');
  assert.equal((source.match(/if\s*\(isStepper\(seg\)\)\s*return;/g) || []).length, 3, 'captureThumbs, positionThumbs and repositionThumbs all skip it');
  assert.match(source, /seg\.appendChild\(down\);\s*seg\.appendChild\(box\);\s*seg\.appendChild\(up\);/, 'minus, box, plus - the tab order is the DOM order');
  assert.match(source, /b\.setAttribute\('aria-label', verb \+ ' ' \+ name\)/, 'each button says which field it moves');
  assert.match(source, /if\s*\(opts\.sizeCommand\)\s*\{\s*runCommand\(opts\.sizeCommand,\s*\{\s*key:\s*id,\s*value\s*\}\);\s*return;\s*\}/, 'a set number goes through the shell\'s own command');
  assert.match(builderApp, /sizeCommand:\s*'builder\.config\.size-set'/, 'the Builder names its command');
  assert.match(builderApp, /size\[key\]\s*=\s*dim\s*\?\s*clampDimension\(dim,\s*value,\s*CONFIGURATION_STATE\.treeCfg\)\s*:\s*Number\(value\)\s*\|\|\s*0;/, 'and clamps a declared key through its declaration');
  assert.match(styles, /\.cfg-selector \.seg\.fused\.stepper \.stab\{/, 'the buttons are styled as part of the fused well');
  assert.match(styles, /\.cfg-selector \.seg\.fused \.stepin\{/, 'the box inside the well has a rule of its own');
  const declared = (name: string) => at(styles.match(new RegExp('\\.cfg-selector \\.seg\\.fused\\.stepper \\.stab' + name + '\\{[^}]*\\}')) || [''], 0);
  assert.match(declared(':hover:not\\(:disabled\\)'), /background:/, 'hover has its own state, and it never lifts a button that cannot move');
  assert.match(declared(':disabled'), /background:/, 'a button that cannot move states its own resting fill');
});

test('Configure never draws an Included or Not included control, even for a mod tab without tab.include', async () => {
  const { tabStrip } = await import('./config-ui-dom.support.ts');
  const priorMatrix = MATRIX_STATE.MAT;
  const priorConfig = { ...CONFIGURATION_STATE.treeCfg };
  const priorTabs = { ...(CONFIGURATION_STATE.cfgTab || {}) };
  try {
    setMatrix('MAT', {
      version: 1,
      tabs: [
        { id: 'base', label: 'Base', include: 'with_base' },
        { id: 'mod', label: 'Mod' },
        { id: 'extra', label: 'Extra' },
      ],
      axes: [
        { id: 'with_base', label: 'Base', tab: 'base', values: [{ code: 'Y', label: 'Included', default: true }, { code: 'N', label: 'Not included' }] },
        { id: 'drive', label: 'Drive', tab: 'base', values: [{ code: '2', label: '2WD' }, { code: 'A', label: 'AWD', default: true }] },
        { id: 'with_mod', label: 'Mod', tab: 'mod', values: [{ code: 'Y', label: 'Included', default: true }, { code: 'N', label: 'Not included' }] },
        { id: 'mod_handles', label: 'Handles', tab: 'mod', values: [{ code: 'N', label: 'No handle', default: true }, { code: 'H', label: 'Handle' }] },
        { id: 'with_extra_mod', label: 'Extra', tab: 'extra', values: [{ code: 'Y', label: 'Included', default: true }, { code: 'N', label: 'Not included' }] },
        { id: 'extra_style', label: 'Style', tab: 'extra', values: [{ code: 'A', label: 'Flat', default: true }, { code: 'B', label: 'Ribbed' }] },
        { id: 'with_orphan', label: 'Orphan', values: [{ code: 'Y', label: 'Included', default: true }, { code: 'N', label: 'Not included' }] },
      ],
      sections: [{ id: 'OPT', label: 'Options' }],
      rows: [],
    });
    const render = () => buildConfigPanel({ target: 'cfgSel', rerender: render, preview: () => {}, syncUrl: () => {} });
    const axisIds = () => dom.host.querySelectorAll('.cs').map(cell => cell.dataset.axisId).filter(Boolean);
    const buttonTexts = () => dom.host.querySelectorAll('.stab').map(button => button.textContent);

    setConfiguration('treeCfg', {
      with_base: 'Y', drive: 'A',
      with_mod: 'Y', mod_handles: 'N',
      with_extra_mod: 'Y', extra_style: 'A',
      with_orphan: 'Y',
    });
    render(); dom.flushFrames();
    assert.deepEqual(tabStrip(dom.tabs).labels, ['Base', 'Mod', 'Extra']);
    for (const tabId of ['base', 'mod', 'extra']) {
      tabStrip(dom.tabs).click(tabId); dom.flushFrames();
      assert.equal(axisIds().some(id => String(id).startsWith('with_')), false, `${tabId} draws no inclusion control`);
      assert.equal(buttonTexts().some(text => /included/i.test(text)), false, `${tabId} draws no Included or Not included button`);
    }
    tabStrip(dom.tabs).click('mod'); dom.flushFrames();
    assert.deepEqual(axisIds(), ['mod_handles'], 'mod tab shows only its real options');
    tabStrip(dom.tabs).click('extra'); dom.flushFrames();
    assert.deepEqual(axisIds(), ['extra_style'], 'extra tab shows only its real options');

    setConfiguration('treeCfg', {
      ...CONFIGURATION_STATE.treeCfg,
      with_mod: 'N',
      with_extra_mod: 'N',
    });
    render(); dom.flushFrames();
    assert.deepEqual(tabStrip(dom.tabs).labels, [], 'excluded mod tabs leave Configure even without tab.include');
    assert.deepEqual(axisIds(), ['drive'], 'only included project options remain');
  } finally {
    setMatrix('MAT', priorMatrix);
    setConfiguration('treeCfg', priorConfig);
    setConfiguration('cfgTab', priorTabs);
  }
});

test('steppers follow updated conditional bounds in place, hide size-keyed pills, and report unstored sizes', () => {
  const priorMatrix = MATRIX_STATE.MAT;
  const priorConfig = { ...CONFIGURATION_STATE.treeCfg };
  const priorSize = CONFIGURATION_STATE.cfgSize ? { ...CONFIGURATION_STATE.cfgSize } : null;
  try {
    setMatrix('MAT', {
      version: 1,
      axes: [
        { id: 'mode', label: 'Mode', values: [{ code: 'free', label: 'Free', default: true }, { code: 'locked', label: 'Locked' }] },
        { id: 'size', label: 'Size', fromDimensions: ['bx'], values: [{ code: '250' }, { code: '300', default: true }, { code: '350' }] },
      ],
      dimensions: [
        { id: 'bx', label: 'Build X', unit: 'mm', min: 150, max: 500, step: 10, default: 300, bounds: [{ when: { mode: ['locked'] }, min: 250, max: 350, step: 50, snap: true }] },
        { id: 'th', label: 'Top hat', unit: 'mm', min: 0, max: 200, step: 10, default: 0, bounds: [{ when: { mode: ['locked'] }, min: 0, max: 0 }] },
      ],
      sections: [],
      rows: [],
    });
    const render = () => buildConfigPanel({ target: 'cfgSel', rerender: render, preview: () => {}, syncUrl: () => {} });
    setConfiguration('treeCfg', { mode: 'free', size: '300' });
    setConfiguration('cfgSize', { bx: 300, th: 50 });
    render(); dom.flushFrames();
    assert.deepEqual(dom.host.querySelectorAll('.cs').map(c => c.dataset.axisId).filter(Boolean), ['mode'], 'size-keyed axis is not drawn as pills');
    const bxCell = dom.host.querySelectorAll('.cs').find(c => c.dataset.dimId === 'bx');
    const thCell = dom.host.querySelectorAll('.cs').find(c => c.dataset.dimId === 'th');
    assert.ok(bxCell && thCell, 'both dimension steppers mount');
    const bxUp = bxCell.querySelectorAll('.stab').find(b => b.classList.contains('stepup')) as unknown as { onclick: () => void; disabled?: boolean };
    const bxIn = bxCell.querySelector('.stepin') as unknown as { value: string; disabled?: boolean };
    const thIn = thCell.querySelector('.stepin') as unknown as { value: string; disabled?: boolean };
    bxUp.onclick();
    assert.equal(CONFIGURATION_STATE.cfgSize?.bx, 310, 'free mode steps by 10');
    assert.ok(dom.host.querySelector('[data-size-unstored]'), 'unstored size notice appears at 310');

    setConfiguration('treeCfg', { mode: 'locked', size: '300' });
    render(); dom.flushFrames();
    assert.equal(bxIn.value, '300', 'switching to locked snaps displayed value to 300');
    assert.equal(thIn.value, '0', 'fixed top hat snaps displayed value to 0');
    assert.equal(thIn.disabled, true, 'fixed dimension disables input');
    bxUp.onclick();
    assert.equal(CONFIGURATION_STATE.cfgSize?.bx, 350, 'reused stepper steps by updated conditional step 50');
    assert.equal(bxUp.disabled, true, 'reused stepper disables + at conditional max 350');
  } finally {
    setMatrix('MAT', priorMatrix);
    setConfiguration('treeCfg', priorConfig);
    setConfiguration('cfgSize', priorSize);
  }
});

test('a dimension row closing on its condition keeps the held value in its box', () => {
  const priorMatrix = MATRIX_STATE.MAT;
  const priorConfig = { ...CONFIGURATION_STATE.treeCfg };
  const priorSize = CONFIGURATION_STATE.cfgSize ? { ...CONFIGURATION_STATE.cfgSize } : null;
  try {
    setMatrix('MAT', {
      version: 1,
      axes: [{ id: 'mode', label: 'Mode', values: [{ code: 'free', label: 'Free', default: true }, { code: 'locked', label: 'Locked' }] }],
      dimensions: [{ id: 'gap', label: 'Gap', unit: 'mm', min: 0, max: 300, step: 50, default: 0, when: { mode: ['free'] } }],
      sections: [],
      rows: [],
    });
    const render = () => buildConfigPanel({ target: 'cfgSel', rerender: render, preview: () => {}, syncUrl: () => {} });
    setConfiguration('treeCfg', { mode: 'free' });
    setConfiguration('cfgSize', { gap: 100 });
    render(); dom.flushFrames();
    const cell = dom.host.querySelectorAll('.cs').find(c => c.dataset.dimId === 'gap');
    assert.ok(cell, 'the dimension stepper mounts');
    const input = cell.querySelector('.stepin') as unknown as { value: string; disabled?: boolean };
    assert.equal(input.value, '100');

    setConfiguration('treeCfg', { mode: 'locked' });
    render(); dom.flushFrames();
    assert.equal(cell.dataset.on, '0', 'the row closes when its condition no longer holds');
    assert.equal(input.disabled, true, 'a closing row takes no input');
    assert.equal(input.value, '100', 'the closing box keeps the held value instead of the default');

    setConfiguration('treeCfg', { mode: 'free' });
    render(); dom.flushFrames();
    assert.equal(cell.dataset.on, '1', 'the row opens again');
    assert.equal(input.disabled, false, 'an open row takes input again');
    assert.equal(input.value, '100', 'the reopened box shows the held value');
  } finally {
    setMatrix('MAT', priorMatrix);
    setConfiguration('treeCfg', priorConfig);
    setConfiguration('cfgSize', priorSize);
  }
});
