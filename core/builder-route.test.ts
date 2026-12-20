// The Builder address. Every form this file's header documents, parsed and spelled back, plus the
// composed form.
//
// THE POINT OF THIS FILE IS BYTE-IDENTITY. The two patterns that read an address were widened to admit
// more than one project; a widened pattern that changed what a single-project address means would
// throw away a reader's configured build on refresh, which is exactly the bug the code comment above
// CODE_RE was written for. So every existing shape is asserted here first.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';
import {
  formatBuilderHash, isConfigCode, legacyAddressToHash, parseBuilderHash, parseLegacyQuery,
  readBuilderRoute, routeConfigCode, routeProjects, stageSlug, uniqueStageSlugs
} from './builder-route.js';

const ALPHA='M-FI-2-9-0-P-S-FT-FT-Y-Y';
const projects: import('./builder-route.js').BuilderRoute={project:'', code:'', view:'projects', stage:'', step:0, page:0};

// ── the documented single-project addresses ──────────────────────────────────
test('the documented single-project addresses', () => {
  assert.equal(parseBuilderHash(''),null,'no hash at all is not an answer; the caller falls through to the query');
  assert.deepEqual(parseBuilderHash('#'),null);
  assert.deepEqual(parseBuilderHash('#/'),projects);
  assert.deepEqual(parseBuilderHash('#alpha'),{project:'alpha', code:'', view:'builder', stage:'', step:0, page:0});
  assert.deepEqual(parseBuilderHash('#alpha/'+ALPHA),{project:'alpha', code:ALPHA, view:'builder', stage:'', step:0, page:0});
  assert.deepEqual(parseBuilderHash('#alpha/'+ALPHA+'/configure'),{project:'alpha', code:ALPHA, view:'config', stage:'', step:0, page:0});
  assert.deepEqual(parseBuilderHash('#alpha/'+ALPHA+'/deliverables'),{project:'alpha', code:ALPHA, view:'deliv', stage:'', step:0, page:0});
  assert.deepEqual(parseBuilderHash('#alpha/'+ALPHA+'/guide'),{project:'alpha', code:ALPHA, view:'guide', stage:'', step:0, page:0});
  assert.deepEqual(parseBuilderHash('#alpha/'+ALPHA+'/front-idlers'),{project:'alpha', code:ALPHA, view:'preview', stage:'front-idlers', step:0, page:0});
  assert.deepEqual(parseBuilderHash('#alpha/'+ALPHA+'/front-idlers/3'),{project:'alpha', code:ALPHA, view:'preview', stage:'front-idlers', step:3, page:0});
  // A lower-case hyphenated segment is a STAGE SLUG, never a code - only the case tells them apart.
  assert.deepEqual(parseBuilderHash('#alpha/front-idlers'),{project:'alpha', code:'', view:'builder', stage:'', step:0, page:0});
  // A code that does not spell in capitals still has to survive a refresh.
  assert.equal(must(parseBuilderHash('#beta-module/OPT_001-OPT_001'),'route').code,'OPT_001-OPT_001');
  // The introduction sits where a code would, so it can never be read as a configured build.
  assert.deepEqual(parseBuilderHash('#alpha/introduction'),{project:'alpha', code:'', view:'intro', stage:'', step:0, page:0});
  assert.deepEqual(parseBuilderHash('#alpha/introduction/3'),{project:'alpha', code:'', view:'intro', stage:'', step:0, page:3});
  assert.deepEqual(parseBuilderHash('#alpha/introduction/3/'+ALPHA),{project:'alpha', code:ALPHA, view:'intro', stage:'', step:0, page:3});
  assert.deepEqual(parseBuilderHash('#Alpha'),projects,'a project id is lower-case');
});

// ── spelled back, byte for byte ──────────────────────────────────────────────
test('spelled back, byte for byte', () => {
  for(const hash of [
    '#alpha',
    '#alpha/'+ALPHA,
    '#alpha/'+ALPHA+'/configure',
    '#alpha/'+ALPHA+'/deliverables',
    '#alpha/'+ALPHA+'/guide',
    '#alpha/'+ALPHA+'/front-idlers',
    '#alpha/'+ALPHA+'/front-idlers/3',
    '#alpha/introduction',
    '#alpha/introduction/3',
    '#alpha/introduction/3/'+ALPHA,
    '#beta-module/OPT_001-OPT_001'
  ]) assert.equal(formatBuilderHash(must(parseBuilderHash(hash),'route')),hash,'address round-trip: '+hash);
  assert.equal(formatBuilderHash(projects),'','an address with no project formats as none');
  assert.equal(formatBuilderHash({project:'alpha',view:'projects'}),'');
});

// ── the composed address ─────────────────────────────────────────────────────
test('the composed address', () => {
  const STAND='A-B';
  assert.deepEqual(parseBuilderHash('#alpha+stand/'+ALPHA+'+'+STAND),
    {project:'alpha+stand', code:ALPHA+'+'+STAND, view:'builder', stage:'', step:0, page:0});
  assert.deepEqual(parseBuilderHash('#alpha+stand/'+ALPHA+'+'+STAND+'/front-idlers/3'),
    {project:'alpha+stand', code:ALPHA+'+'+STAND, view:'preview', stage:'front-idlers', step:3, page:0});
  // The join survives the round trip unescaped: encodeURIComponent would spell it %2B in an address
  // people paste.
  assert.equal(formatBuilderHash(must(parseBuilderHash('#alpha+stand/'+ALPHA+'+'+STAND),'route')),'#alpha+stand/'+ALPHA+'+'+STAND);

  // The route keeps the LITERAL segments, so every caller that reads them is unchanged; the members are
  // asked for by the two callers that know about them.
  assert.deepEqual(routeProjects({project:'alpha'}),['alpha']);
  assert.deepEqual(routeProjects({project:'alpha+stand'}),['alpha','stand']);
  assert.deepEqual(routeProjects({project:''}),[]);

  assert.equal(isConfigCode(ALPHA),true);
  assert.equal(isConfigCode(ALPHA+'+'+STAND),true);
  assert.equal(isConfigCode('front-idlers'),false);
});

// ── single-field codes ───────────────────────────────────────────────────────
// A project with one configuration axis spells one field (a family tree: F2_250). The upper-case alphabet is what
// keeps such a code apart from a lower-case stage slug, so a single field of either kind is judged by case.
test('a single-field configuration code is a code', () => {
  assert.equal(isConfigCode('F2_250'),true);
  assert.equal(isConfigCode('CODE'),true);
  assert.equal(isConfigCode('A'),true);
  assert.equal(isConfigCode('F2_250+A-B'),true,'a single-field member may compose with a multi-field one');
  assert.equal(isConfigCode('F2_250+F2_250'),true);
  assert.equal(isConfigCode('250'),false,'an all-digit single field is a page or step number, not a code');
  assert.equal(isConfigCode('3'),false,'an all-digit single field is a page or step number, not a code');
  assert.equal(isConfigCode('1-2'),true,'a multi-field code keeps the rule it always had');
  assert.equal(isConfigCode('F2_250+'),false,'an empty member is not a code');
  assert.equal(isConfigCode('+F2_250'),false,'an empty member is not a code');
  assert.equal(isConfigCode('F2_250-'),false,'a dangling hyphen is not a code');
  assert.equal(isConfigCode('F2-'),false,'a dangling hyphen is not a code');
  assert.equal(isConfigCode('F2_250--1'),false,'an empty field is not a code');
  assert.equal(isConfigCode('f2_250'),false,'a lower-case single field is a stage shape, not a code');
  assert.equal(isConfigCode('belts'),false,'a lower-case single word is a stage slug');
  assert.equal(isConfigCode('front-idlers'),false);
  assert.equal(isConfigCode('Front'),false);
});

test('a single-field code is read from the address and spelled back', () => {
  assert.deepEqual(parseBuilderHash('#sheets/F2_250'),{project:'sheets', code:'F2_250', view:'builder', stage:'', step:0, page:0});
  assert.deepEqual(parseBuilderHash('#sheets/F2_250/configure'),{project:'sheets', code:'F2_250', view:'config', stage:'', step:0, page:0});
  assert.deepEqual(parseBuilderHash('#sheets/F2_250/prepare-the-printed-parts/1'),{project:'sheets', code:'F2_250', view:'preview', stage:'prepare-the-printed-parts', step:1, page:0});
  assert.deepEqual(parseBuilderHash('#sheets/F2_250/deliverables'),{project:'sheets', code:'F2_250', view:'deliv', stage:'', step:0, page:0});
  assert.equal(formatBuilderHash(must(parseBuilderHash('#sheets/F2_250'),'route')),'#sheets/F2_250');
  assert.equal(formatBuilderHash(must(parseBuilderHash('#sheets/F2_250/prepare-the-printed-parts/1'),'route')),'#sheets/F2_250/prepare-the-printed-parts/1');
  assert.equal(routeConfigCode({hash:'#sheets/F2_250'}),'F2_250');
  assert.equal(routeConfigCode({hash:'',search:'?project=sheets&c=F2_250'}),'F2_250');
});

test('the one build of a project with no options has stage and step links', () => {
  assert.deepEqual(parseBuilderHash('#single/ALL/base-plate/2'),{project:'single', code:'ALL', view:'preview', stage:'base-plate', step:2, page:0});
  assert.deepEqual(parseBuilderHash('#single/ALL/base-plate'),{project:'single', code:'ALL', view:'preview', stage:'base-plate', step:0, page:0});
  for(const hash of ['#single/ALL','#single/ALL/base-plate','#single/ALL/base-plate/2','#single/ALL-250/base-plate/3']) assert.equal(formatBuilderHash(must(parseBuilderHash(hash),'route')),hash,'address round-trip: '+hash);
  assert.equal(formatBuilderHash({project:'single', code:'ALL', view:'preview', stage:'base-plate', step:3}),'#single/ALL/base-plate/3');
  assert.equal(routeConfigCode({hash:'#single/ALL/base-plate/2'}),'ALL');
});

test('a lower-case stage slug after a project is still not a code', () => {
  assert.deepEqual(parseBuilderHash('#sheets/prepare-the-printed-parts'),{project:'sheets', code:'', view:'builder', stage:'', step:0, page:0});
  assert.deepEqual(parseBuilderHash('#sheets/belts'),{project:'sheets', code:'', view:'builder', stage:'', step:0, page:0});
  assert.equal(parseLegacyQuery('?project=sheets&c=belts')?.code,'','a lower-case legacy code is dropped');
});

test('a single-field member composes with another project in one address', () => {
  assert.deepEqual(parseBuilderHash('#sheets+stand/F2_250+A-B'),
    {project:'sheets+stand', code:'F2_250+A-B', view:'builder', stage:'', step:0, page:0});
});

// ── the legacy query, still read once on load ────────────────────────────────
test('the legacy query, still read once on load', () => {
  assert.equal(parseLegacyQuery(''),null);
  assert.deepEqual(parseLegacyQuery('?project=alpha&c='+ALPHA),{project:'alpha', code:ALPHA, view:'builder', stage:'', step:0, page:0});
  assert.deepEqual(parseLegacyQuery('?project=alpha&build='+ALPHA+'&view=deliv'),{project:'alpha', code:ALPHA, view:'deliv', stage:'', step:0, page:0});
  assert.deepEqual(parseLegacyQuery('?project=alpha&stage=front-idlers'),{project:'alpha', code:'', view:'preview', stage:'front-idlers', step:0, page:0});
  assert.equal(legacyAddressToHash({pathname:'/builder.html',search:'?project=alpha&c='+ALPHA,hash:''}),'/builder.html#alpha/'+ALPHA);
  assert.equal(legacyAddressToHash({pathname:'/builder.html',search:'?project=alpha',hash:'#alpha'}),null,'a hash address is already the answer');
  assert.equal(legacyAddressToHash({pathname:'/builder.html',search:'?builder=1',hash:''}),null,'?builder=1 is a mode, not a place');
});

// ── the readers ──────────────────────────────────────────────────────────────
test('the readers', () => {
  assert.equal(routeConfigCode({hash:'#alpha/'+ALPHA}),ALPHA);
  assert.equal(routeConfigCode({hash:'',search:'?project=alpha&c='+ALPHA}),ALPHA);
  assert.deepEqual(readBuilderRoute({hash:'',search:''}),projects);
});

// ── stage slugs ──────────────────────────────────────────────────────────────
test('stage slugs', () => {
  assert.equal(stageSlug('Front Idlers'),'front-idlers');
  assert.equal(stageSlug('  '),'stage');
  assert.deepEqual([...uniqueStageSlugs(['Belts','Belts','Belts']).entries()],[['Belts','belts']]);
  // Two DIFFERENT labels that slug the same way get -2, so a slug resolves back to exactly one stage.
  assert.deepEqual([...uniqueStageSlugs(['Belts','Belts!']).entries()],[['Belts','belts'],['Belts!','belts-2']]);
});

// Configure and About are addressable before a configuration exists, without
// changing how unconfigured stage slugs or configured/composed addresses read.
test('Configure, About, Primer and Deliverables are addressable before and after configuration', () => {
  for(const [word,view] of [['configure','config'],['about','about'],['primer','primer'],['deliverables','deliv']]){
    const hash='#alpha/'+word;
    assert.deepEqual(parseBuilderHash(hash),{project:'alpha',code:'',view,stage:'',step:0,page:0});
    assert.equal(formatBuilderHash(must(parseBuilderHash(hash),'route')),hash);
    assert.equal(legacyAddressToHash({pathname:'/builder.html',search:'?project=alpha&view='+view}),'/builder.html'+hash);
  }
  const configured='#alpha/'+ALPHA+'/primer';
  assert.deepEqual(parseBuilderHash(configured),{project:'alpha',code:ALPHA,view:'primer',stage:'',step:0,page:0});
  assert.equal(formatBuilderHash(must(parseBuilderHash(configured),'route')),configured);
});

test('bookmarks resolve to ids and only current names leave the reader', async () => {
  const { installProjectLinks } = await import('./project-links.js');
  const { canonicalProjectAddress, builderRouteUrl } = await import('./builder-route.js');
  installProjectLinks([{ project: 'a1', slug: 'desk', previousSlugs: ['table', 'bench'] }, { project: 'b2', slug: 'chair' }]);
  try {
    for (const name of ['table', 'bench', 'desk', 'a1']) {
      const url = new URL('https://example.org/builder.html?lang=en#' + name + '/A-B/top/4');
      const route = readBuilderRoute(url);
      assert.equal(route.project, 'a1');
      assert.equal(formatBuilderHash(route), '#desk/A-B/top/4');
      assert.equal(canonicalProjectAddress(url), name === 'desk' ? null : 'https://example.org/builder.html?lang=en#desk/A-B/top/4');
      assert.equal(builderRouteUrl({ project: name, view: 'config' }, { href: url.href }), 'https://example.org/builder.html?lang=en#desk/configure');
    }
    const query = new URL('https://example.org/?project=table&build=A-B&view=deliv&lang=en');
    assert.equal(readBuilderRoute(query).project, 'a1');
    assert.equal(canonicalProjectAddress(query), 'https://example.org/?lang=en#desk/A-B/deliverables');
    assert.equal(canonicalProjectAddress(new URL('https://example.org/#other')), null);
    const joined = readBuilderRoute({ hash: '#table+b2/introduction/2/A+B' });
    assert.equal(joined.project, 'a1+b2');
    assert.equal(formatBuilderHash(joined), '#desk+chair/introduction/2/A+B');
  } finally { installProjectLinks([]); }
});

test('member ids allow up to 16 distinct projects and canonicalMemberIds sorts uniquely', async () => {
  const { MEMBER_LIMIT, canonicalMemberIds, parseMemberIds } = await import('./member-ids.js');
  assert.equal(MEMBER_LIMIT, 16);
  const sixteen = Array.from({ length: 16 }, (_, i) => `p${i + 1}`);
  assert.deepEqual(parseMemberIds(sixteen.join('+')), sixteen);
  assert.equal(parseMemberIds([...sixteen, 'p17'].join('+')), null);
  assert.deepEqual(canonicalMemberIds(['gamma', 'alpha', 'beta', 'alpha']), ['alpha', 'beta', 'gamma']);
});

test('route resolver plugins translate retired addresses while preserving the link corpus byte for byte', async () => {
  const { canonicalProjectAddress } = await import('./builder-route.js');
  const {
    registerRouteResolver,
    resolvePluginPickTokens,
    resolvePluginStorageKey,
    unregisterRouteResolver,
  } = await import('./project-plugins.js');
  const sampleCode = 'K1-M2-P3-120';
  const corpus = [
    '#alpha',
    '#alpha/' + sampleCode,
    '#alpha/' + sampleCode + '/configure',
    '#alpha/' + sampleCode + '/deliverables',
    '#alpha/' + sampleCode + '/guide',
    '#alpha/' + sampleCode + '/assembly-stage/3',
    '#alpha+stand/' + sampleCode + '+A-B',
    '#alpha+stand/' + sampleCode + '+A-B/configure',
    '#alpha+stand/' + sampleCode + '+A-B/deliverables',
    '#alpha/introduction/2/' + sampleCode,
  ];
  registerRouteResolver({
    id: 'test-legacy-links',
    resolveRoute(route) {
      if (route.project === 'retired-combo') {
        return { project: 'alpha+stand', code: route.code ? route.code + '+A-B' : '' };
      }
      return null;
    },
    resolvePickTokens(tokens) {
      return tokens.flatMap(token => token === 'retired-combo' ? ['alpha', 'stand'] : [token]);
    },
    resolveStorageKey(kind, key) {
      return kind === 'progress' && key === 'retired-combo' ? 'alpha+stand' : null;
    },
  });
  try {
    for (const hash of corpus) {
      const route = readBuilderRoute({ hash });
      assert.equal(formatBuilderHash(route), hash, 'unmatched corpus link stays byte-identical: ' + hash);
      assert.equal(canonicalProjectAddress(new URL('https://example.org/builder.html' + hash)), null);
    }
    const migrated = readBuilderRoute({ hash: '#retired-combo/' + sampleCode + '/configure' });
    assert.deepEqual(migrated, {
      project: 'alpha+stand',
      code: sampleCode + '+A-B',
      view: 'config',
      stage: '',
      step: 0,
      page: 0,
    });
    assert.equal(
      canonicalProjectAddress(new URL('https://example.org/builder.html#retired-combo/' + sampleCode + '/configure')),
      'https://example.org/builder.html#alpha+stand/' + sampleCode + '+A-B/configure',
    );
    assert.deepEqual(resolvePluginPickTokens(['retired-combo', 'gamma']), ['alpha', 'stand', 'gamma']);
    assert.equal(resolvePluginStorageKey('progress', 'retired-combo'), 'alpha+stand');
    assert.equal(resolvePluginStorageKey('progress', 'alpha'), 'alpha');
  } finally {
    unregisterRouteResolver('test-legacy-links');
  }
  assert.equal(readBuilderRoute({ hash: '#retired-combo/' + sampleCode }).project, 'retired-combo');
});
