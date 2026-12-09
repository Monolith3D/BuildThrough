// State ownership: shared owner changes and leases.
// Run: node --test core/state-ownership.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stateOwner } from './state-owner.js';
import { allLeases, generation, leaseOf } from './state-lease.js';
import { SURFACES_STATE, routeLease, setSurfaces, supersedeRoute } from './state-surfaces.js';

test('an owner is a plain object with one write path', () => {
  interface Fields { count: number; label: string | null; dir?: number[] }
  const owner = stateOwner<Fields>();
  assert.equal(Object.getPrototypeOf(owner.state), Object.prototype, 'a plain data object, not a class or a proxy');
  assert.equal(owner.set('count', 3), 3, 'set returns the value, so it stands where an assignment was a value');
  assert.equal(owner.state.count, 3);
  owner.set('dir', [1, 2, 3]);
  assert.equal('dir' in owner.state, true);
  assert.equal(owner.unset('dir'), true, 'unset answers like the delete operator');
  assert.equal('dir' in owner.state, false, 'unset removes the key, as delete ST.field did');
  Reflect.set(owner.state, 'label', 'by name');
  assert.equal(owner.state.label, 'by name', 'tests may still write by name on the plain object');
});

test('a lease is current until newer work takes over', () => {
  const loads = generation();
  const first = loads.begin();
  const joined = loads.lease();
  assert.equal(first.current(), true);
  assert.equal(joined.current(), true, 'lease() joins the current epoch without superseding it');
  const second = loads.begin();
  assert.equal(first.current(), false, 'begin() supersedes every earlier lease');
  assert.equal(joined.current(), false);
  assert.equal(second.current(), true);
  let owned = true;
  const existing = leaseOf(() => owned);
  assert.equal(existing.current(), true);
  owned = false;
  assert.equal(existing.current(), false, 'leaseOf keeps an existing predicate as it is');
  assert.equal(allLeases(second, leaseOf(() => true)).current(), true);
  assert.equal(allLeases(second, existing).current(), false);
});

test('the route lease: a navigation supersedes every deferred surface entry before it', () => {
  setSurfaces('_navTok', 0);
  const first = supersedeRoute();
  assert.equal(SURFACES_STATE._navTok, 1, 'supersedeRoute moves the navigation token on, as ++ST._navTok did');
  const joined = routeLease();
  assert.equal(first.current(), true);
  assert.equal(joined.current(), true, 'routeLease joins the current route without superseding it');
  const second = supersedeRoute();
  assert.equal(first.current(), false, 'a newer navigation supersedes the earlier entry');
  assert.equal(joined.current(), false);
  assert.equal(second.current(), true);
  setSurfaces('_navTok', 0);
  assert.equal(second.current(), false, 'a reset token is a different route too');

});
