// The flag and its panel in a real browser, with a receiver that keeps its records in the page.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright';
import { must } from '../core/checked.ts';
import { browserTests, moduleDocument, pagesOf } from '../tests/browser_page.support.ts';

const BOOT = `
  const [flags, guide, project, tiles] = await Promise.all(['core/flags.js', 'core/state-guide.js', 'core/state-project.js', 'core/primitives.js'].map(url => import(url)));
  guide.setGuide('GUIDE', { rev: 7 }); project.setProject('projKey', 'one');
  const kept = new Map(), changed = [], tell = () => changed.forEach(run => run()), NONE = { status: 'none', reasons: [], noted: false };
  window.sent = []; window.added = [];
  window.forget = quiet => { kept.clear(); if (!quiet) tell(); };
  flags.takeFlagArrival();
  flags.installFlagReceiver({
    words: new Proxy({}, { get: (_, name) => String(name) }), noteMax: 40, reasons: () => [{ id: 'unclear', label: 'Unclear' }],
    record: key => kept.get(key) ?? NONE, press: report => { window.sent.push(report); kept.set(report.key, { ...NONE, status: 'sent' }); tell(); },
    add: (key, more) => { window.added.push(more); kept.set(key, { ...kept.get(key), ...(more.reasons ? { reasons: more.reasons } : { noted: true }) }); tell(); },
    undo: key => { kept.delete(key); tell(); }, onChange: run => { changed.push(run); document.body.dataset.flagsReady = 'yes'; },
  });
  const flag = (subject, room) => flags.flagHTML({ label: subject.spot, ...subject }, { room }), size = project => ({ surface: 'configure_option', spot: 'size', everyBuild: true, about: { project } });
  document.body.insertAdjacentHTML('beforeend', '<div id="step">' + flag({ surface: 'guide_step', spot: 'step' }, '#step') + '</div><div id="a">' + flag(size('one'), '#a') + '</div><div id="b">' + flag(size('two'), '#b') + '</div><details id="kit"><summary>Kit ' + flag({ surface: 'bom_row', spot: 'kit' }, 'details') + '</summary><p>Its parts</p></details>');
  const soon = tiles.tileEl({ cls: 'soontile locked', coverCls: 'stagecover', name: 'A stage with quite a long name that comes soon', meta: 'Not ready yet', pv: 'Locked' });
  soon.id = 'soon'; soon.style.width = '300px';
  soon.querySelector('.body').insertAdjacentHTML('beforeend', flag({ surface: 'stage', spot: 'soon' }, '.body'));
  document.body.append(soon);
  document.body.insertAdjacentHTML('beforeend', '<div class="pkglist"><div class="pkgrow pkgitem"><a href="#">' + 'A long link to a download '.repeat(5) + '</a>' + flag({ surface: 'download_file', spot: 'file' }, '.pkgrow') + '</div></div>');
  const { shareLink } = await import('core/chrome.js');
  window.sharePicker = () => shareLink(false, { view: 'projects' });`;
const at = browserTests(() => ({ '/': moduleDocument('', '', BOOT) }));

type Hooks = Window & { sharePicker: () => string; sent: { place: { address: string; guideProject: string; guideRev: number } }[]; added: object[]; forget: (quiet: boolean) => void };
interface Box { left: number; top: number; right: number; bottom: number }
const open = (run: (page: Page) => Promise<void>) => pagesOf(at)(async page => {
  await page.goto(at.base + '/#one/A-B');
  await page.waitForFunction(() => document.body.dataset.flagsReady && typeof (window as unknown as Hooks).sharePicker === 'function');
  await run(page);
});
const on = (page: Page) => page.locator('.flagbtn.on').count(), panel = (page: Page) => page.locator('.flagpanel');

test('picker flags and shared links keep the picker path and selection', () => open(async page => {
  await page.evaluate(() => {
    document.head.insertAdjacentHTML('afterbegin', '<base href="/" data-project-paths>');
    history.replaceState(null, '', '/builder?pick=one');
  });
  await page.locator('#a .flagbtn').click();
  assert.equal(await page.evaluate(() => (window as unknown as Hooks).sent[0]?.place.address), 'builder?pick=one');
  assert.equal(await page.evaluate(() => (window as unknown as Hooks).sharePicker()), at.base + '/builder?pick=one');
}));

test('one option in two projects is two flags, and only a step names its guide', () => open(async page => {
  for (const room of ['#a', '#step']) await page.locator(room + ' .flagbtn').click();
  assert.equal(await on(page), 2);
  assert.deepEqual(await page.evaluate(() => (window as unknown as Hooks).sent.map(({ place }) => [place.guideProject, place.guideRev])), [['', 0], ['one', 7]]);
}));

test('a long download link wraps beside its flag on a phone', () => open(async page => {
  await page.setViewportSize({ width: 390, height: 844 });
  const link = must(await page.locator('.pkgitem a').boundingBox(), 'download link');
  const flag = must(await page.locator('.pkgitem .flagbtn').boundingBox(), 'download flag');
  assert.ok(link.x + link.width <= flag.x, JSON.stringify({ link, flag }));
}));

test('a panel in a folded list is always brought into view', () => open(async page => {
  await page.locator('#kit .flagbtn').click();
  await page.locator('#kit[open] .flagpanel').waitFor();
  await page.locator('#kit summary').press('Enter');
  await page.locator('#kit:not([open])').waitFor();
  await page.locator('#kit .flagbtn').click();
  await page.locator('#kit[open] .flagpanel').waitFor();
}));

test('the panel on a tile that cannot be opened yet can still be used', () => open(async page => {
  const box = async (inside: string) => { const { x, y, width, height } = must(await page.locator('#soon ' + inside).boundingBox(), inside); return { left: x, top: y, right: x + width, bottom: y + height }; };
  await page.locator('#soon .flagbtn').click();
  const [name, flag, own, foot] = await Promise.all(['.gname', '.flagbtn', '.flagpanel', '.pv'].map(box)) as [Box, Box, Box, Box];
  assert.ok(name.right - 22 <= flag.left && flag.top < name.bottom && flag.bottom <= own.top && own.bottom <= foot.top, JSON.stringify({ name, flag, own, foot }));
  await page.locator('#soon .flagchip').click();
  assert.equal(await page.locator('#soon .flagchip.on').count(), 1);
  await page.locator('#soon .flagundo').click();
  assert.deepEqual([await panel(page).count(), await on(page)], [0, 0]);
}));

test('a link waits for a slow page before it says that the place is gone', () => pagesOf(at)(async page => {
  await page.clock.install();
  await page.goto(at.base + '/?at=soon#one/A-B');
  await page.locator('body[data-flags-ready]').waitFor();
  await page.clock.runFor(60_000);
  assert.equal(await page.locator('.flagarrived').count(), 0);
  await page.evaluate(() => { document.body.classList.add('booted'); });
  await page.clock.runFor(1000);
  assert.equal(await page.locator('#soon .flagarrived').count(), 1);
}));

test('a flag taken back in another tab closes its panel', () => open(async page => {
  await page.locator('#a .flagbtn').click();
  await panel(page).waitFor();
  await page.evaluate(() => { (window as unknown as Hooks).forget(false); });
  assert.deepEqual([await panel(page).count(), await on(page)], [0, 0]);
}));

test('a long note grows over several lines, Shift+Enter starts a new one and Enter sends it whole', () => open(async page => {
  await page.locator('#a .flagbtn').click();
  const note = page.locator('.flagnote'), height = async () => must(await note.boundingBox(), 'note').height;
  const before = await height();
  assert.equal(before, must(await page.locator('.flagsend').boundingBox(), 'send').height);
  await note.fill('first');
  await note.press('Shift+Enter');
  await note.pressSequentially('second');
  assert.ok(await height() > before);
  await note.press('Enter');
  assert.deepEqual(await page.evaluate(() => (window as unknown as Hooks).added), [{ note: 'first\nsecond' }]);
  assert.equal(await note.inputValue(), '');
}));

test('a note over the limit stays whole, says its length and waits until it is shorter', () => open(async page => {
  await page.locator('#a .flagbtn').click();
  const note = page.locator('.flagnote'), count = page.locator('.flagcount'), added = () => page.evaluate(() => (window as unknown as Hooks).added);
  await note.fill('x'.repeat(41));
  assert.deepEqual([(await note.inputValue()).length, await count.textContent(), await page.locator('.flagsend').isDisabled()], [41, '41 / 40', true]);
  await note.press('Enter');
  assert.deepEqual([(await note.inputValue()).length, await added()], [41, []]);
  await note.fill('x'.repeat(40));
  assert.equal(await count.textContent(), '');
  await note.press('Enter');
  assert.deepEqual(await added(), [{ note: 'x'.repeat(40) }]);
}));

test('a note or a reason for a flag that can no longer change is not called added', () => open(async page => {
  for (const act of [() => page.locator('.flagnote').press('Enter'), () => page.locator('.flagchip').click()]) {
    await page.locator('#a .flagbtn').click();
    await page.locator('.flagnote').fill('too late');
    await page.evaluate(() => { (window as unknown as Hooks).forget(true); });
    await act();
    assert.equal(await panel(page).count(), 0);
  }
  assert.deepEqual(await page.evaluate(() => (window as unknown as Hooks).added), []);
}));
