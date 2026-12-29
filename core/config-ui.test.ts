// The options of a build as the reader sets them: which fields are shown, the pages they are on, and the sizes with their buttons.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerCommand } from './app-control.js';
import { buildNow } from './flags.js';
import { must } from './checked.js';
import { installFakeDom, tabStrip } from './config-ui-dom.support.ts';
import { CONFIGURATION_STATE, setConfiguration } from './state-configuration.js';
import { setMatrix } from './state-matrix.js';
import { ST } from './state.js';

globalThis.location = { search: '', pathname: '/builder.html' } as unknown as Location;
const { buildConfigPanel, captureThumbs, configurableAxisStates, renderConfigHead } = await import('./config-ui.js');
const dom = installFakeDom('cfgSel');
type Options = Parameters<typeof buildConfigPanel>[0];

const axis = (id: string, codes: string, more = {}) => ({ id, label: id, values: codes.split(' ').map((code, i) => ({ code, label: code, ...(i === 0 && { default: true }) })), ...more });
/** Shows a tree with these choices. The answer draws it again after a change, as the Builder does. */
function show(tree: { axes: object[]; [more: string]: unknown }, config: Record<string, string>, size: Record<string, number> | null = null, options: Partial<Options> = {}) {
  setMatrix('MAT', { version: 1, sections: [], rows: [], ...tree } as never);
  setConfiguration('cfgTab', {}); setConfiguration('cfgSize', size);
  const draw = () => { buildConfigPanel({ target: 'cfgSel', rerender: draw, preview() { /* no scene */ }, syncUrl() { /* no address */ }, ...options }); dom.flushFrames(); };
  const choose = (more: Record<string, string>) => { setConfiguration('treeCfg', { ...CONFIGURATION_STATE.treeCfg, ...more }); draw(); };
  setConfiguration('treeCfg', {}); choose(config);
  return choose;
}
const cells = () => dom.host.querySelectorAll('.cs'), shown = () => cells().map(cell => cell.dataset.axisId).filter(Boolean);
/** A size field: what its box says, whether it and its two buttons can be used, and the buttons. */
function sized(id: string) {
  const cell = must(cells().find(own => own.dataset.dimId === id), id), well = must(cell.querySelector('.seg'), 'its well'), [down, up] = cell.querySelectorAll('.stab') as unknown as { onclick(): void; disabled: boolean }[], input = must(cell.querySelector('.stepin'), 'its box');
  return { cell, well, up: () => up?.onclick(), says: () => [input.value, !input.disabled, !down?.disabled, !up?.disabled] };
}

test('a field with one value left stays, one with none is closed, and nothing is changed by looking', () => {
  const axes = [axis('finish', 'matte satin gloss'), axis('mount', 'fixed flying'), axis('size', 'small large'), axis('power', 'low high')], before = JSON.stringify(axes);
  assert.deepEqual(configurableAxisStates(axes, new Set(['finish|gloss', 'mount|flying', 'size|small', 'size|large'])).map(state => [state.axis.id, state.on]), [['finish', true], ['mount', true], ['size', false], ['power', true]]);
  assert.deepEqual([configurableAxisStates(null, new Set()), JSON.stringify(axes)], [[], before]);
});
test('a flag names a build only where one is chosen or being chosen', () => {
  show({ axes: [axis('drive', 'two all')], segments: [{ axis: 'drive' }] }, { drive: 'all' });
  const at = (hash: string, configured: boolean) => { location.hash = hash; setConfiguration('configured', configured); return buildNow(); };
  const chosen = at('#desk/configure', false);
  assert.ok(chosen);
  assert.deepEqual([at('#desk', false), at('#desk/primer', false), at('#desk', true), at('#desk/introduction', true)], ['', '', chosen, ''], 'the Introduction shows builds of its own');
  setConfiguration('configured', false);
});
test('a page chosen before the first frame stays chosen, and the tabs are one stop for the keyboard', () => {
  const pages = ['frame', 'doors', 'panels'].map(id => ({ id, label: id })), head = dom.head as unknown as Element, draw = (open: string) => { renderConfigHead(head, pages, open, 'cfgSel', draw); };
  draw('frame');
  tabStrip(dom.tabs).click('doors');
  dom.flushFrames();
  assert.deepEqual([tabStrip(dom.tabs).active, tabStrip(dom.tabs).tabIndexes], ['doors', [-1, 0, -1]]);
  tabStrip(dom.tabs).key('doors', 'End');
  assert.equal(tabStrip(dom.tabs).active, 'panels');
  renderConfigHead(head, [], '', 'cfgSel', draw);
  assert.equal(tabStrip(dom.tabs).list, null);
});
test('each page shows its own fields', () => {
  show({ tabs: [{ id: 'base', label: 'Base' }, { id: 'mod', label: 'Mod' }, { id: 'extra', label: 'Extra' }],
    axes: [axis('drive', 'two all', { tab: 'base' }), axis('mod_handles', 'none handle', { tab: 'mod' }), axis('extra_style', 'flat ribbed', { tab: 'extra' })] },
  { drive: 'all', mod_handles: 'none', extra_style: 'flat' });
  assert.deepEqual(tabStrip(dom.tabs).labels, ['Base', 'Mod', 'Extra']);
  for (const [page, field] of [['base', 'drive'], ['mod', 'mod_handles'], ['extra', 'extra_style']] as const) {
    tabStrip(dom.tabs).click(page); dom.flushFrames();
    assert.deepEqual(shown(), [field]);
  }
});
test('a choice another project rules out is shown, and a press on it says why instead of choosing it', () => {
  show({ axes: [axis('drive', 'two all'), axis('mount', 'plain fancy')], constraints: [{ cells: { drive: { two: 'out' } }, when: { mount: ['plain'] }, reason: 'The belt needs all four motors.' }] }, { drive: 'all', mount: 'plain' });
  const choices = (field: string) => must(cells().find(cell => cell.dataset.axisId === field), field).querySelectorAll('.stab') as unknown as { dataset: { val: string }; onclick(): void; getAttribute(name: string): string | null }[];
  const locked = () => must(choices('drive').find(({ dataset }) => dataset.val === 'two'), 'the locked choice'), boxes = () => dom.host.querySelectorAll('.cfgdetail').map(box => [box.dataset.detailId, box.classList.contains('open'), /all four motors/.test(box.innerHTML)]);
  assert.deepEqual([locked().getAttribute('aria-disabled'), locked().getAttribute('aria-expanded'), boxes().map(([, open, says]) => [open, says])], ['true', 'false', [[false, true]]], 'only what has something to say has a box');
  locked().onclick(); dom.flushFrames();
  assert.deepEqual([CONFIGURATION_STATE.treeCfg['drive'], locked().getAttribute('aria-expanded'), boxes()[0]?.[1]], ['all', 'true', true]);
  must(choices('mount').find(({ dataset }) => dataset.val === 'fancy'), 'the other mount').onclick(); dom.flushFrames();
  locked().onclick(); dom.flushFrames();
  assert.deepEqual([CONFIGURATION_STATE.treeCfg['drive'], locked().getAttribute('aria-disabled')], ['two', null], 'it can be chosen once nothing rules it out');
});
test('a choice settled by a project above is on no page, its reason neither, and a page without any other says so', () => {
  const tabs = ['frame', 'doors', 'mod'].map(id => ({ id, label: id })), notes = () => dom.host.querySelectorAll('.cfgdn').map(note => note.textContent), page = (id: string) => { tabStrip(dom.tabs).click(id); dom.flushFrames(); return [cells().filter(cell => cell.dataset.on === '1').map(cell => cell.dataset.axisId), notes()]; };
  const constraints = [{ cells: { 'doors.platform': { low: 'out' }, 'mod.fit': { small: 'out' } }, when: { platform: ['high'] }, reason: 'Match the frame.' }];
  show({ tabs, combination: { members: [], field: (name: string) => name }, constraints, axes: [axis('platform', 'low high', { tab: 'frame' }), axis('doors.platform', 'low high', { tab: 'doors', inherited: ['frame'] }), axis('hinge', 'left right', { tab: 'doors' }), axis('mod.fit', 'small large', { tab: 'mod', inherited: ['frame'] })] }, { platform: 'high', 'doors.platform': 'high', hinge: 'left', 'mod.fit': 'large' });
  assert.deepEqual(['frame', 'doors', 'mod'].map(page), [[['platform'], []], [['hinge'], []], [[], ['No options left to choose here, because the rest of your build already sets them.']]]);
});
test('a size goes by its own step within the range the other choices leave, and says when no size like it is kept', () => {
  const mode = axis('mode', 'free locked'), locked = { when: { mode: ['locked'] } };
  const choose = show({ axes: [mode, { ...axis('size', '300 250 350'), fromDimensions: ['bx'] }], dimensions: [
    { id: 'bx', label: 'Build X', unit: 'mm', min: 150, max: 500, step: 10, default: 300, bounds: [{ ...locked, min: 250, max: 350, step: 50, snap: true }] },
    { id: 'th', label: 'Top hat', unit: 'mm', min: 0, max: 200, step: 10, default: 0, bounds: [{ ...locked, min: 0, max: 0 }] }] }, { mode: 'free', size: '300' }, { bx: 300, th: 50 });
  const { well, up, says } = sized('bx'), hat = sized('th');
  assert.deepEqual([shown(), says(), hat.says()], [['mode'], ['300', true, true, true], ['50', true, true, true]], 'the choice that only names a size is not drawn');
  assert.deepEqual([well.className, well.children.map(({ className }) => className), well.querySelectorAll('.stab').map(button => button.getAttribute('aria-label')), well.querySelector('.stepin')?.getAttribute('aria-label'), well.querySelector('.segthumb')], ['seg fused stepper', ['stab stepdn', 'stepbox', 'stab stepup'], ['Decrease Build X', 'Increase Build X'], 'Build X', null]);
  captureThumbs();
  assert.deepEqual(Object.keys(ST._btnPrev).map(key => key.split('|').slice(-2)), [['mode', 'free'], ['mode', 'locked']], 'where a choice stood is kept for its next move, a size has no such place');
  up();
  assert.deepEqual([CONFIGURATION_STATE.cfgSize?.bx, !!dom.host.querySelector('[data-size-unstored]')], [310, true]);
  choose({ mode: 'locked' });
  assert.deepEqual([says(), hat.says()], [['300', true, true, true], ['0', false, false, false]]);
  up();
  assert.deepEqual([CONFIGURATION_STATE.cfgSize?.bx, says()], [350, ['350', true, true, false]]);
});
test('a size the other choices switch off keeps its number until it is back', () => {
  const choose = show({ axes: [axis('mode', 'free locked')], dimensions: [{ id: 'gap', label: 'Gap', unit: 'mm', min: 0, max: 300, step: 50, default: 0, when: { mode: ['free'] } }] }, { mode: 'free' }, { gap: 100 }), { cell, says } = sized('gap');
  const seen = ['free', 'locked', 'free'].map(mode => { choose({ mode }); return [cell.dataset.on, ...says().slice(0, 2)]; });
  assert.deepEqual(seen, [['1', '100', true], ['0', '100', false], ['1', '100', true]]);
});
test('the page around it can take a new size over', () => {
  const taken: unknown[] = [];
  registerCommand('test.size', detail => { taken.push(detail); });
  show({ axes: [axis('mode', 'free locked')], dimensions: [{ id: 'lid', label: 'Lid', unit: 'mm', min: 0, max: 300, step: 50, default: 0 }] }, { mode: 'free' }, { lid: 100 }, { sizeCommand: 'test.size' });
  sized('lid').up();
  assert.deepEqual([taken, CONFIGURATION_STATE.cfgSize], [[{ key: 'lid', value: 150 }], { lid: 100 }]);
});
