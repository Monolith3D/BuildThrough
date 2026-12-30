import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FlagReceiver, FlagSubject } from './flags.ts';

const page = { search: '?at=step%3Aplate&pick=one', hash: '#one/A-B/stage/2', pathname: '/builder.html', href: 'http://site/builder.html?at=step%3Aplate&pick=one#one/A-B/stage/2' };
const written: string[] = [];
globalThis.location = page as unknown as Location;
globalThis.history = { state: null, replaceState: (_: unknown, __: string, url: string | URL) => { written.push(String(url)); } } as unknown as History;
const { flagArrival, flagHTML, flagKey, installFlagReceiver, onFlagArrival, openFlagArrival, takeFlagArrival } = await import('./flags.ts');

const step: FlagSubject = { surface: 'guide_step', spot: 'step:plate', label: 'Place the "plate" <first>' };

test('without a receiver there is no flag', () => {
  assert.equal(flagHTML(step, { room: '.flagline', worded: true }), '');
});

test('a thing keeps one name on one build, and an option keeps it on every build', () => {
  const here = flagKey(step), option: FlagSubject = { ...step, surface: 'configure_option', spot: 'option:|size|50', everyBuild: true }, before = flagKey(option);
  assert.equal(flagKey({ ...step }), here);
  page.hash = '#one/A-C/stage/2';
  assert.notEqual(flagKey(step), here);
  assert.equal(flagKey(option), before);
});

test('with a receiver the flag names its thing and shows that it is set', async () => {
  const words = new Proxy({}, { get: (_, name) => String(name) }) as FlagReceiver['words'];
  const none = () => { /* not asked here */ };
  let set = false;
  globalThis.document = { querySelectorAll: () => [], addEventListener: none, body: { classList: { contains: () => false } }, documentElement: {} } as unknown as Document;
  globalThis.window = globalThis as unknown as Window & typeof globalThis;
  globalThis.addEventListener = none;
  globalThis.MutationObserver = class { observe = none; } as unknown as typeof MutationObserver;
  installFlagReceiver({ words, noteMax: 10, reasons: () => [], record: () => ({ status: set ? 'sent' : 'none', reasons: [], noted: false }), press: none, add: none, undo: none, onChange: none });
  await import('./flag-panel.ts');
  const html = flagHTML(step, { room: '.flagline', worded: true });
  assert.match(html, /aria-label="ask Place the &quot;plate&quot; &lt;first&gt;"/);
  assert.match(html, /<span>ask<\/span>/);
  set = true;
  assert.match(flagHTML(step, { room: '.flagline', worded: true }), /class="flagbtn worded on".*<span>done<\/span>/);
});

test('the flagged thing leaves the address and each surface may say where it is today', () => {
  takeFlagArrival();
  assert.equal(flagArrival(), 'step:plate');
  assert.equal(written.length, 1);
  assert.ok(!written[0]?.includes('at=') && written[0]?.includes('pick=one') && written[0].endsWith('#one/A-B/stage/2'));
  const asked: string[] = [];
  onFlagArrival(spot => { asked.push(spot); });
  onFlagArrival(() => 'step:plate-2');
  assert.equal(openFlagArrival(), 'step:plate-2');
  assert.deepEqual(asked, ['step:plate']);
});
