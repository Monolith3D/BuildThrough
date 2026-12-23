// The finish of a part: which entry of the material library it wears, and what it looks like then.
// Run: node --test core/materials.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { MeshStandardMaterial } from 'three';
import { model } from './model.support.ts';
import { loadedProject } from './state-doubles.support.ts';

const { setPartners } = await import('./build-projects.ts');
const { at, must } = await import('./checked.ts');
const { materialSigFromName } = await import('./material-identity.ts');
const { dress } = await import('./materials.ts');
const { setAuthored } = await import('./state-authored.ts');
const { MODEL_STATE, setModel } = await import('./state-model.ts');
const { setSettings } = await import('./state-settings.ts');

const finish = (name: string, more: import('three').MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ name, color: new THREE.Color(0.5, 0.25, 0.75), metalness: 0.1, roughness: 0.9, ...more });
/** The library: every entry has a roughness of its own, so a part tells which one it wears. */
const library = (...ids: string[]) => { setSettings('MATERIAL_REFERENCE_DOC', { version: 2, mats: Object.fromEntries(ids.map((id, i) => [id, { color: [0.1, 0.2, 0.3], metal: 1, rough: (i + 1) / 10 }])) }); };
const slots = (part: string, chosen: Record<string, string>) => ({ geometryAppearances: { [part]: { slots: chosen } } }) as unknown as Parameters<typeof setAuthored<'AUTHORED'>>[1];
const start = () => { setModel('MATERIAL_BINDINGS', {}); setAuthored('AUTHORED', slots('none', {})); setSettings('MATERIAL_REFERENCE_DOC', null); setPartners([]); };

test('every way to write a name gives the same id', () => {
  assert.deepEqual(['Steel_-_Satin', 'Steel - Satin', ' Steel  -Satin ', ''].map(materialSigFromName), ['n:steel-satin', 'n:steel-satin', 'n:steel-satin', '']);
});

test('a part wears the entry its own document chose, else the one it was imported with, else the one of its project, else its name', () => {
  const { a } = model({ a: [0, 0, 0] });
  must(MODEL_STATE.registry.get('a'), 'a').geomId = 'plate';
  const worn = (imported?: string): number => { a.material = finish('Steel_-_Satin'); if (imported) a.material.userData['materialId'] = imported; dress([a]); return Math.round((a.material as MeshStandardMaterial).roughness * 10); };
  start();
  library('n:steel-satin', 'n:showroom-steel', 'n:imported', 'n:chosen');
  assert.equal(worn(), 1);
  setModel('MATERIAL_BINDINGS', { 'n:steel-satin': 'n:showroom-steel' });
  assert.equal(worn(), 2);
  assert.equal(worn('n:imported'), 3);
  assert.equal(worn('Not an id'), 2);
  setAuthored('AUTHORED', slots('plate', { 'n:steel-satin': 'n:chosen' }));
  assert.equal(worn('n:imported'), 4);
  start();
});

test('a part with two finishes wears two entries', () => {
  const { a } = model({ a: [0, 0, 0] }), both = [finish('Aluminum - Satin'), finish('Paint - Metallic (Black)')];
  start();
  library('n:paint-metallic-black', 'n:aluminum-satin');
  a.material = both;
  dress([a]);
  assert.deepEqual(both.map(({ roughness }) => roughness), [0.2, 0.1]);
  start();
});

test('a project beside the open one keeps the finishes it chose itself', () => {
  const { a, b } = model({ a: [0, 0, 0], b: [20, 0, 0] }), cell = new THREE.Group();
  start();
  library('n:steel-satin', 'n:black-anodized');
  for (const mesh of [a, b]) { mesh.material = finish('Steel Satin'); mesh.userData['partKey'] = 'part'; }
  setPartners([loadedProject('partner', { registry: new Map([['part', { meshes: [b], name: 'Mount', comp: 'Mount' }]]), cell, ...slots('mount', { 'n:steel-satin': 'n:black-anodized' }) })]);
  cell.add(b);
  dress([a, b]);
  assert.deepEqual([a, b].map(({ material }) => (material as MeshStandardMaterial).roughness), [0.1, 0.2]);
  start();
});

test('what the library does not know stays as it was made, however often it is dressed', () => {
  const { a } = model({ a: [0, 0, 0] }), smoky = finish('Acrylic (Smoky transparent)', { opacity: 0.25, transparent: true }), odd = finish('Odd');
  start();
  a.material = [odd, smoky];
  const look = () => { dress([a]); return [odd, smoky].map(m => [...m.color.toArray(), m.metalness, m.roughness, m.opacity, m.transparent]); }, first = look();
  assert.deepEqual(first[0], [0.5, 0.25, 0.75, 0.1, 0.9, 1, false]);
  assert.deepEqual(at(first, 1).slice(3), [0.1, 0.9, 0.25, true]);
  assert.deepEqual(look(), first);
  library('n:odd');
  assert.deepEqual(at(look(), 0), [0.1, 0.2, 0.3, 1, 0.1, 1, false]);
  start();
  assert.deepEqual(look(), first, 'and it is back when the entry is gone');
});

test('a material is only built again when it turns see-through or solid', () => {
  const { a } = model({ a: [0, 0, 0] }), door = finish('Door'), was = door.version;
  start();
  a.material = door;
  dress([a]);
  assert.equal(door.version, was);
  setSettings('MATERIAL_REFERENCE_DOC', { version: 2, mats: { 'n:door': { opacity: 0.3 } } });
  dress([a]);
  dress([a]);
  assert.equal(door.version, was + 1);
  start();
});
