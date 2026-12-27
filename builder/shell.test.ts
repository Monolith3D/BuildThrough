// What the page is made of before anything runs: the island from top to bottom, its two heads, and what stays hidden until the start is over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { islandHeadHTML } from '../core/island-head.js';
import { journeyHTML, PARTS_PAGE, phaseLabel, PHASES, tileCaptionHTML } from '../core/primitives.js';
import { browserTests, moduleDocument, styledDocument } from '../tests/browser_page.support.ts';
import { NEUTRAL_THEME } from '../core/theme.js';
import { builderShellHTML } from './shell.js';

const BRANDED = moduleDocument('', '<script type="application/json" id="builder-brand">{"name":"Shop"}</script><main></main>', `
  const { builderCreditHTML } = await import('core/primitives.js');
  document.querySelector('main').innerHTML = builderCreditHTML();
  document.body.dataset.ready = '1';`);
const own = builderShellHTML({ ...NEUTRAL_THEME, name: 'Shop' });
const at = browserTests(() => ({ '/branded': BRANDED, '/framed': '<iframe src="/branded"></iframe>' })), shell = builderShellHTML(), blocks = (html: string) => [...html.matchAll(/ class="([^"]*)"(?: id="([^"]*)")?/g)].map(([, cls = '', id]) => id ?? '.' + String(cls.split(' ')[0]));
const between = (from: string, to: string) => shell.slice(shell.indexOf(from), shell.indexOf(to));

test('the island says where you are, what moves and what to do, then scrolls through what is in and what is next, over the controls', () => {
  assert.deepEqual(blocks(between('<div class="cfgttl island-head" id="pvHead"', '<div class="island-foot">')).filter(id => !/^\.(?:b|kbd|lbl|ic|gl)$/.test(id)).slice(0, 15),
    ['pvHead', 'pvStageNo', 'pvStage', 'pvStep', 'pvTitle', 'pvMiddle', 'pvInstalls', 'pvDesc', 'pvBody', 'pvTracker', 'pvTrackKicker', 'pvTrackList', 'pvNext', 'pvDrawer', '.island-kicker']);
  assert.deepEqual([...between('id="pvBody"', '<div class="island-foot">').matchAll(/class="[^"]*island-mod[^"]*" id="(\w+)"/g)].map(([, id]) => id), ['pvTracker', 'pvNext', 'pvDrawer'], 'every block of the body keeps the same distance');
  assert.match(shell, /<div class="pvtrack island-mod" id="pvTracker"[^>]*><div class="[^"]*" id="pvTrackKicker">Installed so far<\/div><ol class="pvtrack-list" id="pvTrackList" role="list"/);
});

test('the island has every button of the playback, and a download says aloud how far it is', () => {
  assert.deepEqual([...between('id="pvDrawer"', '<div class="island-foot">').matchAll(/<button[^>]* id="(\w+)"/g)].map(([, id]) => id), ['playBtn', 'playAll', 'repeatAll', 'animTgl', 'substepTgl']);
  assert.match(shell, /id="dlProg" role="status" aria-live="polite"/);
});

test('a head leaves out what it has no use for, and nothing stands in its place', () => {
  assert.deepEqual(blocks(islandHeadHTML({ figure: {}, kicker: {}, counter: {}, title: {}, lead: { text: 'More' } })), ['.cfgttl', '.pvStageNo', '.pvStage', '.pvStep', '.pvTitle', '.lead']);
  assert.equal(islandHeadHTML({ title: {} }), '<div class="cfgttl island-head"><div class="pvTitle"></div></div>');
  assert.match(islandHeadHTML({ figure: {}, kicker: {}, title: {} }), /"pvStageNo csl".*"pvStage csl"/, 'both have the look of a field label');
  assert.equal(tileCaptionHTML({ ix: 2, name: 'Frame', chip: '4 steps' }), '<div class="nm"><span class="ix">2</span><span class="gname">Frame</span><span class="chip">4 steps</span></div>');
  assert.equal(tileCaptionHTML({}), '<div class="nm"><span class="gname"></span></div>');
});

test('the steps at the top are the ones a project has, done before the one it is at and open after it', () => {
  const PARTS = 'Source';
  const steps = (...given: Parameters<typeof journeyHTML>) => [...journeyHTML(...given).matchAll(/class="jstep ?(\w*)"[\s\S]*?class="jlbl">([^<]*)/g)].map(([, state, name]) => [name, state].filter(Boolean).join(' '));
  assert.deepEqual(steps('Prepare'), ['Plan done', 'Configure done', PARTS, 'Prepare active', 'Assemble', 'Verify'], 'the parts are open all along and never done');
  assert.deepEqual(steps('Assemble', ['Configure', 'Download', 'Assemble']), ['Configure done', PARTS, 'Assemble active']);
  assert.deepEqual(steps('Plan', ['Plan', 'Configure', 'Download', 'Assemble'], ['Configure']), ['Plan active', 'Configure done', PARTS, 'Assemble'], 'what is done keeps its check on a page before it');
  assert.deepEqual(steps('Assemble', ['Configure', 'Download'], ['Configure', 'Download']), ['Configure done', PARTS], 'also where the step it is at has no place of its own');
});

test('the bar counts every step it shows, one after the other, whichever a build leaves out', () => {
  for (let left = 1; left < 1 << PHASES.length; left++) {
    const phases = PHASES.filter((_, i) => left & 1 << i);
    for (const active of ['', ...phases]) {
      const marks = [...journeyHTML(active, phases, []).matchAll(/class="jn">([^<]*)<\/span>/g)].map(([, mark]) => mark);
      assert.deepEqual(marks, phases.map((_, i) => String(i + 1)), phases.join(' ') + ' at ' + active);
    }
  }
});

test('the bar says what to do, one word for each step and none of them the name of the parts card and page', () => {
  const words = [...journeyHTML('').matchAll(/class="jlbl">([^<]*)/g)].map(([, name]) => name ?? '');
  assert.deepEqual(words, ['Plan', 'Configure', 'Source', 'Prepare', 'Assemble', 'Verify']);
  assert.deepEqual(words.filter(word => !/^[A-Z][a-z]+$/.test(word)), []);
  assert.equal(PARTS_PAGE, 'Parts & files');
  assert.equal(phaseLabel('Download'), PARTS_PAGE);
});

test('a Builder with a name of its own says what it runs on, at the end of the stages, the parts and what to read before', () => {
  const panels = (html: string) => html.split('<div id="').filter(part => part.includes('Powered by <span>BuildThrough</span>')).length;
  const last = (from: string, to: string) => own.slice(own.indexOf(`<div id="${from}"`), own.indexOf(to)).trimEnd().endsWith('</a></div>\n    </div>');
  assert.ok(last('buildPanel', '<div id="guidePanel"'));
  assert.ok(last('delivPanel', '<div id="aboutPanel"'));
  assert.ok(own.trimEnd().endsWith('</a></div>\n    </div>\n  </div>\n</div>'), 'the last panel is what to read before');
  assert.equal(panels(own), 3, 'and on no other page');
  assert.equal(panels(shell), 0, 'BuildThrough under its own name does not repeat it');
});

test('the line links to the project, and a page that frames the Builder keeps its own footer', async () => {
  const page = await at.browser.newPage();
  try {
    await page.goto(at.base + '/branded');
    await page.locator('body[data-ready="1"]').waitFor({ state: 'attached' });
    const link = page.locator('.builder-credit a');
    assert.deepEqual([await link.textContent(), await link.getAttribute('href'), await link.getAttribute('target')], ['Powered by BuildThrough', 'https://github.com/Monolith3D/BuildThrough', '_blank']);
    await page.goto(at.base + '/framed');
    await page.frameLocator('iframe').locator('body[data-ready="1"]').waitFor({ state: 'attached' });
    assert.equal(await page.frameLocator('iframe').locator('.builder-credit').count(), 0);
  } finally { await page.close(); }
});

test('the line stands under the last thing of its page, clear of the edge a phone keeps for itself', async () => {
  const page = await at.browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    const device = await page.context().newCDPSession(page);
    for (const [body, last] of [['builder', '#buildTiles'], ['primer', '#primerBody'], ['deliv', '#delivBody'], ['deliv', '#delivChoiceStrip']] as const) {
      await page.setContent(styledDocument('class="dev-touch"', 'booted ' + body, own));
      await page.evaluate(name => {
        for (const el of document.querySelectorAll<HTMLElement>('#delivBody, #primerBody, #buildTiles')) el.innerHTML = '<div style="height:1200px"></div>';
        const strip = document.getElementById('delivChoiceStrip');
        if (strip && name === '#delivChoiceStrip') Object.assign(strip, { hidden: false, innerHTML: '<div style="height:50px"></div>' });
      }, last);
      for (const bottom of [0, 34]) {
        await device.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, right: 0, left: 0, bottom } });
        assert.deepEqual(await page.evaluate(name => {
          const box = (el: Element | null | undefined) => el?.getBoundingClientRect() ?? new DOMRect(), end = document.querySelector(name), panel = end?.closest('.builder-page') ?? end?.parentElement;
          panel?.scrollTo(0, 1e6);
          const link = box(panel?.querySelector('.builder-credit a'));
          return [link.top - box(name === '#delivChoiceStrip' ? end : end?.lastElementChild).bottom, link.height, innerHeight - link.bottom].map(Math.round);
        }, last), [16, 44, bottom], `${last} with ${String(bottom)} px at the edge`);
      }
    }
  } finally { await page.close(); }
});

test('until the start is over only the place for the model is visible, laid out as it will be', async () => {
  const page = await at.browser.newPage();
  try {
    const seen = async (body: string) => {
      await page.setContent(styledDocument('class="dev-pointer"', 'bootgate preview config ' + body, shell));
      return page.evaluate(() => [...document.querySelectorAll('.stage > *')].filter(el => getComputedStyle(el).visibility === 'visible').map(el => el.id || String(el.classList[0])));
    };
    assert.deepEqual(await seen(''), ['weave', 'weaveGlow', 'c', 'hud']);
    assert.ok((await seen('booted')).includes('pvIsland'));
    await page.setContent(styledDocument('class="dev-pointer"', 'bootgate preview', shell));
    assert.ok((await page.locator('#pvIsland').evaluate(el => el.getBoundingClientRect().width)) > 0);
  } finally { await page.close(); }
});
