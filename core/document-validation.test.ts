import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from './checked.js';
import type { LookDocument } from './appearance.js';

globalThis.location = (({ search: '', pathname: '/studio.html' } as unknown) as Location);

const { validateLookDocument } = await import('./appearance.js');
const { documentRefusal } = await import('./doc-check.js');

const ok = (condition: unknown, msg: string) => assert.ok(condition, msg);
const eq = (actual: unknown, expected: unknown, msg: string) => assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);
function refuses(problems: string[], needle: string, msg: string) {
  ok(problems.length > 0, msg + ' (refused)');
  ok(problems.some(problem => problem.includes(needle)), msg + ' (names ' + needle + '; got ' + JSON.stringify(problems.slice(0, 3)) + ')');
}

const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const put = (target: object, key: string | number, value: unknown) => { Reflect.set(target, key, value); };
const drop = (target: object, key: string) => { Reflect.deleteProperty(target, key); };

test('6. negative controls: the look', () => {
  const look: LookDocument = {
    version: 2, _rev: 1, exposure: 1, env: 1, lightV: 10, matV: 7,
    mats: { 'n:aluminum-satin': { color: [0.58, 0.58, 0.58], metal: 0.8, rough: 0.25, opacity: 1 } },
    materialNames: { 'n:aluminum-satin': 'Aluminum - Satin' },
    light: { cameraStrength: 5, cameraTemperature: 6000, az: 325, el: 40, shadow: 0.3, blur: 4, bounce: 4 },
  };
  const matsOf = (doc: LookDocument) => must(doc.mats, 'the look materials');
  {
    const broken = copy(look);
    put(must(broken.light, 'the look light'), 'cameraStrength', '5');
    refuses(validateLookDocument(broken), 'light.cameraStrength', 'a light setting written as a string is refused');
  }
  {
    const broken = copy(look);
    const signature = at(Object.keys(matsOf(broken)), 0);
    put(must(matsOf(broken)[signature], 'the first look material'), 'color', [0.1, 0.2]);
    refuses(validateLookDocument(broken), 'color', 'a two-channel material colour is refused');
  }
  {
    const broken = copy(look);
    const signature = at(Object.keys(matsOf(broken)), 0);
    put(must(matsOf(broken)[signature], 'the first look material'), 'rough', '0.6');
    refuses(validateLookDocument(broken), 'rough', 'a roughness written as a string is refused');
  }
  {
    const broken = copy(look);
    broken._rev = -1;
    refuses(validateLookDocument(broken), '_rev', 'a negative revision count is refused');
  }
  {
    const broken = copy(look);
    drop(broken, 'version');
    refuses(validateLookDocument(broken), 'version', 'a look with no version is refused');
  }
  {
    const legacy: import('./appearance.js').LookDocument = { version: 1 };
    eq(validateLookDocument(legacy), [], 'a pre-v2 look still validates');
  }
});

test('7. the refusal itself', () => {
  {
    const many = Array.from({ length: 30 }, (_, index) => 'rows[' + index + '].id: must not be empty');
    const message = documentRefusal('Decision tree', 'variants/projects/x/decision_matrix.json', many).message;
    ok(message.includes('variants/projects/x/decision_matrix.json'), 'a refusal names the file it came from');
    ok(message.includes('30 problems'), 'a refusal says how many problems there are');
    ok(message.includes('(and 18 more)'), 'a refusal quotes a readable number of them and counts the rest');
    ok(documentRefusal('Look', 'a.json', ['version: must be a finite number, not a string']).message.includes('1 problem:'),
      'a single problem is not called "1 problems"');
  }
});
