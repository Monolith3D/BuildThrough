// The address of a page of the Builder: every form it has is read, and written again to the letter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { builderRouteUrl, currentAddress, formatBuilderHash, guideProject, isConfigCode, keepPlace, lastPlace, parseBuilderHash, parseLegacyQuery, readBuilderRoute, routeConfigCode, routeProjects, stageSlug, uniqueStageSlugs, type BuilderRoute, type SavedRoute } from './builder-route.js';
import { must } from './checked.js';
import { installProjectLinks } from './project-links.js';

const CODE = 'M-FI-2-9-0-P-S-FT-FT-Y-Y', PROJECTS: BuilderRoute = { project: '', code: '', view: 'projects', stage: '', step: 0, page: 0 };
const place = (project: string, more: Partial<BuilderRoute> = {}): BuilderRoute => ({ ...PROJECTS, project, view: 'builder', ...more });
const ADDRESSES: Record<string, BuilderRoute> = {
  '#alpha': place('alpha'),
  [`#alpha/${CODE}`]: place('alpha', { code: CODE }),
  [`#alpha/${CODE}/configure`]: place('alpha', { code: CODE, view: 'config' }),
  [`#alpha/${CODE}/deliverables`]: place('alpha', { code: CODE, view: 'deliv' }),
  [`#alpha/${CODE}/guide`]: place('alpha', { code: CODE, view: 'guide' }),
  [`#alpha/${CODE}/primer`]: place('alpha', { code: CODE, view: 'primer' }),
  [`#alpha/${CODE}/front-idlers`]: place('alpha', { code: CODE, view: 'preview', stage: 'front-idlers' }),
  [`#alpha/${CODE}/front-idlers/3`]: place('alpha', { code: CODE, view: 'preview', stage: 'front-idlers', step: 3 }),
  '#alpha/introduction': place('alpha', { view: 'intro' }),
  '#alpha/introduction/3': place('alpha', { view: 'intro', page: 3 }),
  [`#alpha/introduction/3/${CODE}`]: place('alpha', { code: CODE, view: 'intro', page: 3 }),
  '#alpha/configure': place('alpha', { view: 'config' }), '#alpha/about': place('alpha', { view: 'about' }), '#alpha/primer': place('alpha', { view: 'primer' }), '#alpha/deliverables': place('alpha', { view: 'deliv' }),
  '#beta-module/OPT_001-OPT_001': place('beta-module', { code: 'OPT_001-OPT_001' }),
  '#sheets/F2_250/prepare-the-parts/1': place('sheets', { code: 'F2_250', view: 'preview', stage: 'prepare-the-parts', step: 1 }),
  '#single/ALL/base-plate': place('single', { code: 'ALL', view: 'preview', stage: 'base-plate' }),
  '#single/ALL-250/base-plate/3': place('single', { code: 'ALL-250', view: 'preview', stage: 'base-plate', step: 3 }),
  [`#alpha+stand/${CODE}+A-B`]: place('alpha+stand', { code: CODE + '+A-B' }),
  '#sheets+stand/F2_250+A-B/front-idlers/3': place('sheets+stand', { code: 'F2_250+A-B', view: 'preview', stage: 'front-idlers', step: 3 }),
};

test('every address is read as its page, and written again as it was', () => {
  for (const [hash, route] of Object.entries(ADDRESSES)) {
    assert.deepEqual(parseBuilderHash(hash), route, hash);
    assert.equal(formatBuilderHash(route), hash);
  }
  assert.deepEqual(['', '#', '#/', '#Alpha'].map(parseBuilderHash), [null, null, PROJECTS, PROJECTS]);
  assert.deepEqual(['#alpha/front-idlers', '#alpha/belts'].map(parseBuilderHash), [place('alpha'), place('alpha')], 'a stage without a build is no place');
  assert.deepEqual([formatBuilderHash(PROJECTS), formatBuilderHash({ project: 'alpha', view: 'projects' })], ['', '']);
  assert.deepEqual(['alpha', 'alpha+stand', ''].map(project => routeProjects({ project })), [['alpha'], ['alpha', 'stand'], []]);
});

test('a code is in capitals, so it is never taken for the name of a stage', () => {
  const codes = [CODE, CODE + '+A-B', 'F2_250', 'CODE', 'A', 'F2_250+A-B', 'F2_250+F2_250', '1-2'], others = ['250', '3', 'F2_250+', '+F2_250', 'F2_250-', 'F2-', 'F2_250--1', 'f2_250', 'belts', 'front-idlers', 'Front'];
  assert.deepEqual([...codes, ...others].filter(isConfigCode), codes);
});

test('an address in the old form is read once and becomes one of today', () => {
  const page = (search: string, hash = '') => currentAddress(new URL('https://example.org/builder.html' + search + hash))?.replace('https://example.org', '') ?? null;
  assert.equal(parseLegacyQuery(''), null);
  assert.deepEqual([`c=${CODE}`, `build=${CODE}&view=deliv`, 'stage=front-idlers', 'c=belts'].map(query => parseLegacyQuery('?project=alpha&' + query)), [place('alpha', { code: CODE }), place('alpha', { code: CODE, view: 'deliv' }), place('alpha', { view: 'preview', stage: 'front-idlers' }), place('alpha')]);
  assert.deepEqual([page(`?project=alpha&c=${CODE}`), page('?project=alpha', '#alpha'), page('?builder=1'), page('?project=alpha&view=projects')], [`/builder.html#alpha/${CODE}`, null, null, null]);
  for (const [view, word] of [['config', 'configure'], ['about', 'about'], ['primer', 'primer'], ['deliv', 'deliverables']]) assert.equal(page('?project=alpha&view=' + String(view)), '/builder.html#alpha/' + String(word));
  assert.deepEqual([{ hash: `#alpha/${CODE}` }, { hash: '#single/ALL/base-plate/2' }, { hash: '', search: '?project=sheets&c=F2_250' }].map(address => routeConfigCode(address)), [CODE, 'ALL', 'F2_250']);
  assert.deepEqual(readBuilderRoute({ hash: '', search: '' }), PROJECTS);
});

test('a stage has a short name of its own', () => {
  assert.deepEqual(['Front Idlers', '  '].map(stageSlug), ['front-idlers', 'stage']);
  assert.deepEqual([['Belts', 'Belts', 'Belts'], ['Belts', 'Belts!']].map(labels => [...uniqueStageSlugs(labels)]), [[['Belts', 'belts']], [['Belts', 'belts'], ['Belts!', 'belts-2']]]);
});

test('a bookmark with an older name of a project opens it under its name of today', () => {
  installProjectLinks([{ project: 'a1', slug: 'desk', previousSlugs: ['table', 'bench'] }, { project: 'b2', slug: 'chair' }]);
  try {
    const page = 'https://example.org/builder.html?lang=en';
    for (const name of ['table', 'bench', 'desk', 'a1']) {
      const url = new URL(`${page}#${name}/A-B/top/4`), route = readBuilderRoute(url);
      assert.deepEqual([route.project, formatBuilderHash(route), currentAddress(url), builderRouteUrl({ project: name, view: 'config' }, { href: url.href })], ['a1', '#desk/A-B/top/4', name === 'desk' ? null : page + '#desk/A-B/top/4', page + '#desk/configure']);
    }
    const old = new URL('https://example.org/?project=table&build=A-B&view=deliv&lang=en'), both = readBuilderRoute({ hash: '#table+b2/introduction/2/A+B' });
    assert.deepEqual([readBuilderRoute(old).project, currentAddress(old), currentAddress(new URL('https://example.org/#other'))], ['a1', 'https://example.org/?lang=en#desk/A-B/deliverables', null]);
    assert.deepEqual([both.project, formatBuilderHash(must(both, 'the address'))], ['a1+b2', '#desk+chair/introduction/2/A+B']);
  } finally { installProjectLinks([]); }
});

test('a link may name its projects in any order, each with its own code, and becomes the one address of that build', () => {
  installProjectLinks([{ project: 'a1', slug: 'desk' }, { project: 'b2', slug: 'chair' }]);
  const read = (hash: string): (string | null)[] => { const { project, code } = readBuilderRoute({ hash }), url = currentAddress(new URL('https://example.org/' + hash)); return [project, code, url && new URL(url).hash]; };
  try {
    assert.deepEqual(['#chair+desk/C-D+A-B/top/4', '#chair+desk', '#desk+chair/A-B+C-D/top/4', '#desk+chair'].map(read), [['a1+b2', 'A-B+C-D', '#desk+chair/A-B+C-D/top/4'], ['a1+b2', '', '#desk+chair'], ['a1+b2', 'A-B+C-D', null], ['a1+b2', '', null]]);
  } finally { installProjectLinks([]); }
});

test('a project opens again where its reader left it, a link with a build of its own opens that build', () => {
  const kept = new Map<string, string>(), page = (hash: string) => ({ hash, search: '?builder=1', href: 'https://example.org/builder.html?builder=1' + hash }), back = (hash: string) => lastPlace(page(hash))?.replace('https://example.org/builder.html?builder=1', '') ?? null;
  globalThis.localStorage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } } as unknown as Storage;
  installProjectLinks([{ project: 'a1', slug: 'desk', previousSlugs: ['table'] }, { project: 'b2', slug: 'chair' }]);
  try {
    assert.equal(back('#desk'), null, 'nothing was opened before');
    for (const hash of ['#desk/A-B/top/4', '#desk', '#desk/configure', '#desk/A-C/about', '']) keepPlace(page(hash));
    assert.deepEqual(['#desk', '#table', '#desk/configure', '#desk/A-D', '#desk/deliverables', '#chair', '#desk+chair', ''].map(back), ['#desk/A-B/top/4', '#desk/A-B/top/4', '#desk/A-B/configure', null, null, null, null, null]);
    keepPlace(page('#chair+desk/C-D+A-B/deliverables'));
    assert.deepEqual([back('#desk+chair'), back('#desk+chair/configure'), back('#desk')], ['#desk+chair/A-B+C-D/deliverables', '#desk+chair/A-B+C-D/configure', '#desk/A-B/top/4'], 'a build of two projects has a place of its own');
    keepPlace({ hash: '#desk+chair/A-B+C-D/top/2', search: '?builder=1&guide=b2&lang=en' });
    assert.deepEqual([lastPlace(page('#desk+chair')), back('#desk+chair/configure')], ['https://example.org/builder.html?builder=1&guide=b2#desk+chair/A-B+C-D/top/2', '#desk+chair/A-B+C-D/configure'], 'with the guide that was open, which Configure does not ask for');
    kept.forEach((_, key) => { kept.set(key, '#%%%'); });
    assert.equal(back('#desk'), null, 'a broken record opens the project');
    globalThis.localStorage = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); } } as unknown as Storage;
    keepPlace(page('#desk/A-B'));
    assert.equal(back('#desk'), null, 'and so does a browser that keeps nothing');
  } finally { installProjectLinks([]); }
});

test('a stray percent sign in a link opens the project instead of nothing', () => {
  assert.deepEqual(['#alpha/100%', '#%E0%A4%A', '#alpha%2Babc'].map(hash => parseBuilderHash(hash)?.project), ['alpha', '', 'alpha+abc']);
});

test('the site says where an old build is today, whichever name or form its address has, and the stage and step stay', () => {
  installProjectLinks([{ project: 'a1', slug: 'desk', previousSlugs: ['table'] }]);
  const asked: SavedRoute[] = [], moved = (route: SavedRoute) => { asked.push(route); return route.project === 'a1' && route.code.startsWith('OLD-') ? { project: 'a1+b2', code: 'A-B+C' } : null; };
  const from = (address: string) => currentAddress(new URL('https://example.org/' + address), moved)?.replace('https://example.org/', '') ?? null;
  try {
    assert.deepEqual(['#table/OLD-1/top/4', '?project=a1&c=OLD-1&view=deliv&lang=en', '#desk/A-B/top', '#a1/A-B', ''].map(from), ['#desk+b2/A-B+C/top/4', '?lang=en#desk+b2/A-B+C/deliverables', null, '#desk/A-B', null]);
    assert.deepEqual(asked.map(({ project, code }) => project + '/' + code), ['a1/OLD-1', 'a1/OLD-1', 'a1/A-B', 'a1/A-B'], 'it is asked once for each address, with the id of the project');
  } finally { installProjectLinks([]); }
});

const page = 'https://example.org';
const withPaths = (run: () => void) => () => {
  const original = globalThis.document;
  globalThis.document = { querySelector: (selector: string) => selector === 'base[data-project-paths]' ? {} : null } as unknown as Document;
  try { run(); } finally {
    installProjectLinks([]);
    if (original) globalThis.document = original;
    else Reflect.deleteProperty(globalThis, 'document');
  }
};

test('a static folder ignores project paths and keeps the selected guide in the query', () => {
  const href = page + '/folder/builder.html?guide=stand#sheets+stand/F2_250+A-B';
  assert.deepEqual(readBuilderRoute(new URL(page + '/alpha')), PROJECTS);
  assert.equal(builderRouteUrl({ ...readBuilderRoute(new URL(href)), view: 'config' }, { href }), href + '/configure');
});

test('a path-enabled package upgrades every old address and reopens it without storage', withPaths(() => {
  for (const [hash, route] of Object.entries(ADDRESSES)) {
    const expected = page + '/' + hash.slice(1) + '?lang=en';
    assert.equal(currentAddress(new URL(page + '/builder?builder=1&lang=en' + hash)), expected);
    assert.deepEqual(readBuilderRoute(new URL(expected)), route);
    assert.equal(currentAddress(new URL(expected)), null);
  }
  assert.equal(currentAddress(new URL(page + '/builder.html?project=alpha&build=A-B&view=config')), page + '/alpha/A-B/configure');
  assert.equal(currentAddress(new URL(page + '/builder?pick=alpha,beta')), null);
  installProjectLinks([{ project: 'p001', slug: 'sheets', previousSlugs: ['panels'] }]);
  const old = new URL(page + '/builder?guide=p001#stand+panels/A-B+F2_250/rails/3');
  const address = page + '/sheets+stand/F2_250+A-B/sheets/rails/3';
  assert.equal(currentAddress(old), address);
  const route = readBuilderRoute(new URL(address));
  assert.deepEqual(route, place('p001+stand', { code: 'F2_250+A-B', view: 'preview', stage: 'rails', step: 3 }));
  assert.equal(guideProject(new URL(address)), 'p001');
  assert.equal(builderRouteUrl(route, { href: address, guide: 'stand' }), address.replace('/sheets/', '/stand/'));
  assert.equal(builderRouteUrl({ ...route, view: 'deliv' }, { href: address }), page + '/sheets+stand/F2_250+A-B/sheets/deliverables');
  assert.equal(currentAddress(new URL(page + '/builder.html#p001')), page + '/sheets');
}));

test('empty routes and the project picker share the builder path', withPaths(() => {
  for (const query of ['', '?pick=one%2Ctwo']) {
    const href = page + '/builder' + query;
    assert.deepEqual(readBuilderRoute(new URL(href)), PROJECTS);
    for (const route of [{}, PROJECTS, { ...PROJECTS, project: 'one+two', code: 'A+B' }]) {
      assert.equal(builderRouteUrl(route, { href: page + '/one+two/A+B/one/rails/2' + query }), href);
    }
  }
}));

test('a combined guide survives every view and travel back and forward through those addresses', withPaths(() => {
  installProjectLinks([{ project: 'p001', slug: 'sheets', previousSlugs: ['panels'] }]);
  const build = { project: 'p001+stand', code: 'F2_250+A-B' }, root = page + '/sheets+stand/F2_250+A-B/';
  let href = root + 'panels/rails/3';
  const visits = [
    [{ view: 'config' }, 'sheets/configure'], [{}, '@sheets'], [{ view: 'deliv' }, 'sheets/deliverables'],
    [{ view: 'primer' }, 'sheets/primer'], [{ view: 'about' }, 'sheets/about'], [{ view: 'guide' }, 'sheets/guide'],
    [{ view: 'builder' }, '@sheets'], [{ view: 'preview', stage: 'rails', step: 3 }, 'sheets/rails/3'],
  ] as const;
  const history = visits.map(([view, suffix]) => {
    href = builderRouteUrl({ ...build, ...view }, { href });
    assert.equal(href, root + suffix);
    return { url: new URL(href), route: place(build.project, { ...build, ...view }) };
  });
  for (const { url, route } of [...history.slice().reverse(), ...history]) {
    assert.equal(guideProject(url), 'p001');
    assert.deepEqual(readBuilderRoute(url), route);
    assert.equal(currentAddress(url), null);
    assert.equal(builderRouteUrl(build, { href: url.href }), root + '@sheets');
  }
  for (const route of [place(build.project, { view: 'config' }), place(build.project, { ...build, view: 'intro', page: 2 })]) {
    const url = new URL(builderRouteUrl(route, { href }));
    assert.deepEqual(readBuilderRoute(url), route);
    assert.equal(guideProject(url), 'p001');
  }
}));

test('a stage named after a member is distinct from switching guides', withPaths(() => {
  installProjectLinks([{ project: 'a', slug: 'frame' }, { project: 'b', slug: 'doors', previousSlugs: ['panels'] }]);
  const root = page + '/frame+doors/A-B+C-D', build = place('a+b', { code: 'A-B+C-D' });
  for (const stage of ['doors', 'panels', 'b', 'frame']) for (const step of [0, 3]) {
    const href = root + '/' + stage + (step ? '/3' : ''), url = new URL(href);
    const route = { ...build, view: 'preview', stage, step } as const;
    assert.deepEqual(readBuilderRoute(url), route);
    assert.equal(guideProject(url), '');
    assert.equal(builderRouteUrl(route, { href: root }), href);
    const switched = new URL(builderRouteUrl(route, { href, guide: 'b' }));
    assert.equal(switched.href, root + '/doors/' + stage + (step ? '/3' : ''));
    assert.equal(guideProject(switched), 'b');
    assert.deepEqual(readBuilderRoute(switched), route);
  }
  for (const [route, suffix] of [[build, '/@doors'], [{ ...build, view: 'config' }, '/doors/configure'],
    [{ ...build, view: 'preview', stage: '3' }, '/@doors/3']] as const) {
    const url = new URL(builderRouteUrl(route, { href: root, guide: 'b' }));
    assert.equal(url.href, root + suffix);
    assert.equal(guideProject(url), 'b');
    assert.deepEqual(readBuilderRoute(url), route);
  }
}));
