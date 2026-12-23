// The browser modules as JavaScript (server/browser_modules.ts): one at a time for the local server, all of them,
// type-checked, for a package.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { browserModule, browserSource, compileBrowser } from '../../server/browser_modules.ts';
import { APP_DIR } from '../../server/studio_app.ts';
import { threePackageFile } from '../../pipeline/three_package.ts';
import { must } from '../../server/checked.ts';
import { serveApp } from './http.support.ts';

let project = '';
const write = (rel: string, text: string): string => {
  const file = path.join(project, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
before(() => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-modules-'));
  fs.symlinkSync(path.join(APP_DIR, 'node_modules'), path.join(project, 'node_modules'), 'junction');
  write('package.json', '{"type":"module"}');
  write('tsconfig.json', JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true, lib: ['ES2022'], types: [], rewriteRelativeImportExtensions: true }, include: ['core/**/*.ts'], exclude: ['**/*.test.ts'] }));
  write('core/b.ts', 'export const twice = (value: number): number => value * 2;\n');
  write('core/b.test.ts', 'export {};\n');
});
after(() => { fs.rmSync(project, { recursive: true, force: true }); });

test('a module names its neighbours as JavaScript and leaves every other address alone', () => {
  const file = write('core/a.ts', "import { twice } from './b.ts';\nexport const load = (url: string): Promise<unknown> => import(url);\nexport const ticks = /`/g;\nexport const later = () => import('./b.ts');\nexport const four: number = twice(2);\n");
  const code = browserModule(project, file);
  assert.equal(code, "import { twice } from './b.js';\nexport const load = (url) => import(url);\nexport const ticks = /`/g;\nexport const later = () => import('./b.js');\nexport const four = twice(2);\n");
  assert.equal(compileBrowser(project).get('core/a.js'), code, 'a package holds the same text');
  assert.deepEqual([...compileBrowser(project).keys()].sort(), ['core/a.js', 'core/b.js']);
  assert.ok(!fs.existsSync(path.join(project, 'core', 'a.js')), 'nothing is written beside the sources');
});

test('an edited module is translated again, and a package refuses a type error', () => {
  const file = write('core/a.ts', "import { twice } from './b.ts';\nexport const four: string = twice(2) + 0;\n");
  assert.match(browserModule(project, file), /twice\(2\) \+ 0/);
  assert.throws(() => compileBrowser(project), /TS2322/);
  assert.throws(() => browserModule(project, write('core/a.ts', 'export const = 1;\n')), /TS1134/);
});

test('only a browser source answers for a JavaScript name', () => {
  assert.equal(browserSource(project, 'core/b.js'), path.join(project, 'core/b.ts'));
  for (const name of ['core/b.test.js', 'core/none.js', 'core/b.ts', 'server/b.js', 'package.js']) assert.equal(browserSource(project, name), null, name);
});

test('the local server answers with the module of the package, and says why one does not translate', async () => {
  const served = await serveApp(), broken = path.join(APP_DIR, 'core', `zz-${String(process.pid)}.ts`);
  try {
    for (const rel of ['core/state.js', 'assets/monolith-ui-primitives.js', 'builder/app.js']) {
      const reply = await served.request('GET', '/' + rel);
      assert.equal(reply.status, 200, rel);
      assert.match(String(reply.headers['content-type']), /javascript/);
      const [code] = reply.body.toString('utf8').split('//# sourceMappingURL=data:');
      assert.equal(code, browserModule(APP_DIR, must(browserSource(APP_DIR, rel), rel)), rel);
      const again = await served.request('GET', '/' + rel, { headers: { 'If-Modified-Since': String(reply.headers['last-modified']) } });
      assert.equal(again.status, 304, rel);
    }
    fs.writeFileSync(broken, 'export const = 1;\n');
    const refused = await served.request('GET', `/core/${path.basename(broken, '.ts')}.js`);
    assert.equal(refused.status, 500);
    assert.match(refused.body.toString('utf8'), /TS1134/);
    const vendored = await served.request('GET', '/vendor/three/three.module.js');
    assert.equal(vendored.body.length, fs.statSync(must(threePackageFile('vendor/three/three.module.js'), 'three')).size, 'Three.js is served from the installed package');
    for (const name of ['/vendor/three/package.json', '/server/studio_app.js', '/core/state-doubles.support.js']) assert.equal((await served.request('GET', name)).status, 404, name);
  } finally {
    fs.rmSync(broken, { force: true });
    await served.close();
  }
});
