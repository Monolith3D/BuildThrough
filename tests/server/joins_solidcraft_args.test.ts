// Our SolidCraft session is headless: it never opens the app window on the desktop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mcpArgs } from '../../server/joins/solidcraft.ts';

test('the SolidCraft session starts headless with its allowed paths', () => {
  assert.deepEqual(mcpArgs(['/a', '/b c']), ['mcp', '--headless', '--allow-path', '/a', '--allow-path', '/b c']);
  assert.deepEqual(mcpArgs([]), ['mcp', '--headless']);
});
