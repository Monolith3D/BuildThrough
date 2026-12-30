// The "Before you build" document: validation, and which items a build sees. Every project's shipped
// primer.json is checked against its own decision matrix, so a field or code the matrix lost fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { at } from './checked.ts';
import type { BuildMatrix } from './build-lanes.ts';

const { primerGlance, primerProblems, primerSections, primerParagraphs } = await import('./primer.ts');
const { downloadPageProblems } = await import('./download-page.ts');
type PrimerDocument = import('./primer.ts').PrimerDocument;

const matrix = { axes: [
  { id: 'drive', values: [{ code: '2' }, { code: '4' }] },
  { id: 'type', values: [{ code: 'FB' }, { code: 'FA' }] },
] };
const doc = (): PrimerDocument => ({
  version: 1, title: 'Before you build', lead: 'Read first.',
  glance: [{ label: 'Fits', value: 'Two frames' }, { label: 'Screws', value: '10 mm', scope: 'Two-motor', when: { drive: ['2'] } }, { label: 'Screws', value: '12 mm', scope: 'Four-motor', when: { drive: ['4'] } }],
  sections: [
    { id: 'choose', title: 'Choose', note: 'One line.', items: [
      { id: 'drive', tag: 'Decide', title: 'Two-motor or four-motor', short: 'Either.', body: 'One.\n\nTwo.', links: [{ label: 'Choose', to: 'config' }] },
      { id: 'frame', tag: 'Check', title: 'Frame', short: 'Four-motor only.', body: '', scope: 'Four-motor only', when: { drive: ['4'] } },
    ] },
    { id: 'know', title: 'Know', items: [
      { id: 'clips', tag: 'Know', title: 'Clips', short: 'Frame B only.', scope: 'frameB', when: { type: ['FB'] },
        links: [{ label: 'Open the stage', to: 'stage', stage: 'stage_a' }, { label: 'FAQ', href: 'https://example.com/faq' }] },
    ] },
  ],
  help: [{ label: 'Chat', note: 'Questions', href: 'https://example.com/chat' }],
});

test('a well-formed document passes, with or without the matrix', () => {
  assert.deepEqual(primerProblems(doc(), matrix), []);
  assert.deepEqual(downloadPageProblems({ format: 'builder-download-page-v1', project: 'p', label: 'P', primer: doc(), links: [{ label: 'Files', href: 'https://example.com' }] }, 'p'), [], 'nor does the page of a project without a model');
  const bare: PrimerDocument = { version: 1, title: 'T', lead: 'L', sections: [{ id: 's', title: 'S', items: [{ id: 'i', tag: 'Buy', title: 'I', short: 'x' }] }] };
  assert.deepEqual(primerProblems(bare), [], 'glance, help, note, body, links, scope and when are optional');
});

test('what a document gets wrong is named, and fails it', () => {
  const item = (d: PrimerDocument, s: number, i: number) => at(at(d.sections, s).items, i);
  const link = (d: PrimerDocument, s: number, i: number, l: number) => at(item(d, s, i).links || [], l);
  const cases: [string, (d: PrimerDocument) => void, RegExp][] = [
    ['unknown document key', d => { Object.assign(d, { extra: 1 }); }, /document: unknown key "extra"/],
    ['unknown item key', d => { Object.assign(item(d, 0, 0), { colour: 'red' }); }, /item drive: unknown key "colour"/],
    ['tag outside the set', d => { Object.assign(item(d, 0, 0), { tag: 'Note' }); }, /tag "Note" is not one of/],
    ['repeated item id across sections', d => { item(d, 1, 0).id = 'drive'; }, /item drive: id repeated/],
    ['repeated section id', d => { at(d.sections, 1).id = 'choose'; }, /section choose: id repeated/],
    ['field the matrix lacks', d => { item(d, 0, 1).when = { colour: ['4'] }; }, /when\.colour is not a decision-matrix field/],
    ['code the axis lacks', d => { item(d, 0, 1).when = { drive: ['6'] }; }, /when\.drive has no option "6"/],
    ['short row for a field the matrix lacks', d => { at(d.glance || [], 1).when = { colour: ['4'] }; }, /glance 2: when\.colour is not a decision-matrix field/],
    ['short row for no build at all', d => { at(d.glance || [], 1).when = {}; }, /glance 2: "when" must map fields to codes/],
    ['unknown key of a short row', d => { Object.assign(at(d.glance || [], 0), { unit: 'mm' }); }, /glance 1: unknown key "unit"/],
    ['link with both to and href', d => { link(d, 0, 0, 0).href = 'https://x.y'; }, /exactly one of "to" and "href"/],
    ['stage link without a stage', d => { delete link(d, 1, 0, 0).stage; }, /"stage" goes with to "stage"/],
    ['unknown link target', d => { Object.assign(link(d, 0, 0, 0), { to: 'guide' }); }, /"to" must be one of/],
    ['help without an address', d => { at(d.help || [], 0).href = 'not-an-address'; }, /help 1: "href" must be an http\(s\) address/],
    ['link target given as a list', d => { Object.assign(link(d, 0, 0, 0), { to: ['config'] }); }, /link 1: "to" must be one of/],
    ['link address given as a list', d => { Object.assign(link(d, 1, 0, 1), { href: ['https://example.com'] }); }, /link 2: "href" must be an http\(s\) address/],
    ['help address given as a list', d => { Object.assign(at(d.help || [], 0), { href: ['https://example.com'] }); }, /help 1: "href" must be an http\(s\) address/],
    ['wrong version', d => { Object.assign(d, { version: 2 }); }, /version must be 1/],
  ];
  for (const [name, change, reason] of cases) {
    const broken = doc();
    change(broken);
    const problems = primerProblems(broken, matrix);
    assert.ok(problems.some(p => reason.test(p)), name + ': ' + problems.join('; '));
  }
});

test('a configured build sees only what applies, and a section left empty goes', () => {
  const all = primerSections(doc(), null);
  assert.deepEqual(all.map(s => s.items.map(i => i.id)), [['drive', 'frame'], ['clips']], 'no build chosen: everything');
  const twoMotor = primerSections(doc(), { drive: '2', type: 'FA' });
  assert.deepEqual(twoMotor.map(s => s.items.map(i => i.id)), [['drive']], 'the four-motor item and the frameB-only section are left out');
  const fourMotor = primerSections(doc(), { drive: '4', type: 'FB' });
  assert.deepEqual(fourMotor.map(s => s.items.map(i => i.id)), [['drive', 'frame'], ['clips']]);
  assert.deepEqual([null, { drive: '2' }, { drive: '4' }].map(config => primerGlance(doc(), config).map(row => row.value)), [['Two frames', '10 mm', '12 mm'], ['Two frames', '10 mm'], ['Two frames', '12 mm']], 'the short rows as well');
  assert.deepEqual(primerParagraphs('One.\n\n  Two.\n \nThree.'), ['One.', 'Two.', 'Three.']);
  assert.deepEqual(primerParagraphs(''), []);
});

test('every shipped primer is valid against its project decision matrix', () => {
  const root = new URL('../variants/projects/', import.meta.url);
  if (!existsSync(root)) return;
  for (const project of readdirSync(root)) {
    const file = new URL(project + '/primer.json', root);
    if (!existsSync(file)) continue;
    const matrixFile = new URL(project + '/decision_matrix.json', root);
    const projectMatrix = existsSync(matrixFile) ? JSON.parse(readFileSync(matrixFile, 'utf8')) as BuildMatrix : null;
    assert.deepEqual(primerProblems(JSON.parse(readFileSync(file, 'utf8')) as unknown, projectMatrix), [], project + '/primer.json');
  }
});
