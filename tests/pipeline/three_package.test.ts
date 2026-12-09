// Three.js is the npm package at one pinned version, and every consumer loads
// that package: the pages through the vendor/three/ URL folder, Node natively,
// the source fingerprint by stable names, and each module context as its own
// instance.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import * as THREE from 'three';
import { THREE_PACKAGE_DIR, THREE_SERVED, THREE_URL_PREFIX, threePackageFile } from '../../pipeline/three_package.ts';
import { REQUIRED_IMPORTMAP, importmapImports } from '../../pipeline/builder_deploy_policy.ts';
import { appModuleUrl } from '../../server/builder_contexts.ts';
import { must } from '../../server/checked.ts';
import { sha256File } from '../../pipeline/builder_bundle_files.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');
interface PackageManifest { version?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
const manifestOf = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as PackageManifest;

test('one pinned three, described by the matching types', () => {
  const manifest = manifestOf(path.join(ROOT, 'package.json'));
  const pinned = must(manifest.dependencies?.three, 'the three dependency');
  assert.match(pinned, /^\d+\.\d+\.\d+$/, 'three is pinned to one exact version');
  assert.equal(manifestOf(path.join(THREE_PACKAGE_DIR, 'package.json')).version, pinned, 'the installed package is the pinned one');
  assert.equal(THREE.REVISION, pinned.split('.')[1], 'Node resolves `three` to that package');
  const types = must(manifest.devDependencies?.['@types/three'], 'the @types/three dev dependency');
  assert.equal(types.split('.').slice(0, 2).join('.'), pinned.split('.').slice(0, 2).join('.'), '@types/three describes the same release');
});

test('the Builder page loads Three.js from the vendor/three/ folder', () => {
  for (const page of ['builder/builder.html']) {
    assert.deepEqual(importmapImports(fs.readFileSync(path.join(ROOT, page), 'utf8')), REQUIRED_IMPORTMAP, page);
  }
  for (const value of Object.values(REQUIRED_IMPORTMAP)) assert.ok(value.startsWith('./' + THREE_URL_PREFIX), value);
});

test('the served names map onto the installed package, and nothing else', () => {
  for (const [name, file] of Object.entries(THREE_SERVED)) {
    assert.ok(file.startsWith(THREE_PACKAGE_DIR), name);
    assert.ok(fs.existsSync(file), name);
  }
  assert.equal(threePackageFile('vendor/three/three.module.js'), path.join(THREE_PACKAGE_DIR, 'build', 'three.module.js'));
  assert.equal(threePackageFile('vendor/three/three.core.js'), path.join(THREE_PACKAGE_DIR, 'build', 'three.core.js'));
  assert.equal(threePackageFile('vendor/three/addons/loaders/GLTFLoader.js'),
    path.join(THREE_PACKAGE_DIR, 'examples', 'jsm', 'loaders', 'GLTFLoader.js'));
  assert.equal(threePackageFile('vendor/three/LICENSE.txt'), path.join(THREE_PACKAGE_DIR, 'LICENSE'));
  for (const name of ['vendor/three/package.json', 'vendor/three/build/three.cjs', 'vendor/three/addons/../../package.json',
    'vendor/three/addons/./x.js', 'vendor/three/addons//x.js', 'vendor/three/addons/', 'vendor/three', 'three.module.js']) {
    assert.equal(threePackageFile(name), null, name);
  }
});

test('each module context loads its own Three.js, core included', async () => {
  const entry = path.join(THREE_PACKAGE_DIR, 'build', 'three.module.js');
  const first = await import(appModuleUrl(entry, 'three-package-probe-a')) as typeof THREE;
  const second = await import(appModuleUrl(entry, 'three-package-probe-b')) as typeof THREE;
  assert.equal(first.REVISION, THREE.REVISION);
  assert.notEqual(first.Object3D, second.Object3D, 'three.core.js, which three.module.js imports, is loaded per context');
  assert.notEqual(first.Object3D, THREE.Object3D);
});

test('threePackageFile resolves every Three.js file the runtime loads and the licence it serves', () => {
  for (const name of ['three.module.js', 'three.core.js', 'addons/controls/OrbitControls.js', 'addons/loaders/GLTFLoader.js',
    'addons/loaders/RGBELoader.js', 'addons/utils/BufferGeometryUtils.js', 'LICENSE.txt']) {
    const served = THREE_URL_PREFIX + name;
    const resolved = must(threePackageFile(served), served);
    assert.ok(resolved.startsWith(THREE_PACKAGE_DIR), served);
    assert.match(sha256File(resolved), /^[0-9a-f]{64}$/, served);
  }
});
