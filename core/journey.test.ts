// Shared journey spine guard for authoring and the Builder.

import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search:'', pathname:'/builder.html' }) as unknown as Location;
globalThis.localStorage = ({
  getItem(){ return null; },
  setItem(){},
  removeItem(){}
}) as unknown as Storage;

const { journeyHTML } = await import('./primitives.js');

test('the journey renders six stages around the active one', () => {
  const html = journeyHTML('Prepare');
  assert.equal((html.match(/class="jstep/g)||[]).length, 6, 'journey renders exactly six stages');
  assert.ok(/class="jstep done"[\s\S]*Plan/.test(html), 'Plan renders as complete before Prepare');
  assert.ok(/class="jstep done"[\s\S]*Download/.test(html), 'Download renders as complete before Prepare');
  assert.ok(/class="jstep active"[\s\S]*Prepare/.test(html), 'Prepare renders as active');
  assert.ok(/class="jstep"[\s\S]*Assemble/.test(html), 'Assemble remains upcoming after Prepare');
  assert.ok(/class="jstep"[\s\S]*Verify/.test(html), 'Verify remains upcoming after Prepare');
});

test('a project journey renders only its own phases', () => {
  const projectHtml = journeyHTML('Assemble', ['Configure', 'Download', 'Assemble']);
  assert.equal((projectHtml.match(/class="jstep/g)||[]).length, 3, 'project journey renders only phases used by that project');
  assert.ok(!projectHtml.includes('Plan') && !projectHtml.includes('Verify'), 'unused project phases are not presented as authored phases');
  assert.ok(/class="jstep active"[\s\S]*Assemble/.test(projectHtml), 'project journey keeps its actual phase active');
});

export {};
