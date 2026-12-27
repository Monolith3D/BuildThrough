// What the page is made of before anything runs: the island from top to bottom, its two heads, and what stays hidden until the start is over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { islandHeadHTML } from '../core/island-head.js';
import { journeyHTML, tileCaptionHTML } from '../core/primitives.js';
import { browserTests, styledDocument } from '../tests/browser_page.support.ts';
import { builderShellHTML } from './shell.js';

const at = browserTests(), shell = builderShellHTML(), blocks = (html: string) => [...html.matchAll(/ class="([^"]*)"(?: id="([^"]*)")?/g)].map(([, cls = '', id]) => id ?? '.' + String(cls.split(' ')[0]));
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
  const PARTS = 'Parts &amp; files';
  const steps = (...given: Parameters<typeof journeyHTML>) => [...journeyHTML(...given).matchAll(/class="jstep ?(\w*)"[\s\S]*?class="jlbl">([^<]*)/g)].map(([, state, name]) => [name, state].filter(Boolean).join(' '));
  assert.deepEqual(steps('Prepare'), ['Plan done', 'Configure done', PARTS, 'Prepare active', 'Assemble', 'Verify'], 'the parts are open all along and never done');
  assert.deepEqual(steps('Assemble', ['Configure', 'Download', 'Assemble']), ['Configure done', PARTS, 'Assemble active']);
  assert.deepEqual([...journeyHTML('Download', ['Configure', 'Download', 'Assemble']).matchAll(/class="jn">([^<]*)(<svg)?/g)].map(([, text, mark]) => mark ?? text), ['&#10003;', '<svg', '2'], 'so they count as no step');
  assert.deepEqual(steps('Plan', ['Plan', 'Configure', 'Download', 'Assemble'], ['Configure']), ['Plan active', 'Configure done', PARTS, 'Assemble'], 'what is done keeps its check on a page before it');
  assert.deepEqual(steps('Assemble', ['Configure', 'Download'], ['Configure', 'Download']), ['Configure done', PARTS], 'also where the step it is at has no place of its own');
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
