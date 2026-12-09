// A frame decision tree for the generated frame's tests: every frame question with exactly the codes
// core/frame-config.ts reads, and the rule-outs those tables imply, written in one direction on the field that
// drives each pair (a 2020 vertical takes 2020 horizontals only, no flush door and no full cover, a 4040 vertical
// no 2020 horizontal, and the flush profile is a question only on a flush door). `withHost` adds the questions a
// host gantry build shares with the frame, so a frame context can be resolved for it.
import type { MatrixDocument } from './matrix-document.js';
import { frameSupportsFullCoverage } from './frame-model.js';
import {
  FRAME_BRACKETS_BY_CODE, FRAME_COVERAGE_BY_CODE, FRAME_DOOR_BY_CODE, FRAME_FAMILY_BY_CODE, FRAME_FINISH_BY_CODE, FRAME_GASKET_BY_CODE, FRAME_PANEL_BY_CODE,
  FRAME_SPACING_BY_CODE, FRAME_TIER_BY_PROFILE
} from './frame-config.js';

type Axis = MatrixDocument['axes'][number];
type Row = MatrixDocument['rows'][number];

const axis = (id: string, tab: string, codes: readonly string[], fallback: string, parts?: Record<string, string[]>): Axis => ({
  id, label: id, tab,
  values: codes.map(code => ({ code, label: code, ...(code === fallback ? { default: true } : {}), ...(parts?.[code] ? { codeParts: parts[code] } : {}) })),
});
const option = (id: string, code: string, cells: Record<string, Record<string, string>> = {}): Row =>
  ({ id: `opt_${id}_${code}`.toLowerCase(), name: `option:${id}.${code}`, section: 'OPT', kind: 'option', optAxis: id, optCode: code, cells });
const sized = (id: string, tab: string, min: number, max: number, fallback: number) => ({ id, label: id, tab, unit: 'mm', min, max, step: 50, default: fallback });

const horizontals = [...new Set(Object.values(FRAME_TIER_BY_PROFILE).flatMap(row => Object.keys(row)))];
const profiles = [...new Set(Object.values(FRAME_DOOR_BY_CODE).flatMap(row => Object.keys(row)))];
const out = (codes: readonly string[]): Record<string, string> => Object.fromEntries(codes.map(code => [code, 'out']));

/** The frame questions alone, in the order the build code spells them. */
export function frameTree(): MatrixDocument {
  const axes = [
    axis('family', 'gantry', Object.keys(FRAME_FAMILY_BY_CODE), 'FI'),
    axis('vertical', 'frame', Object.keys(FRAME_TIER_BY_PROFILE), '20'),
    axis('horizontal', 'frame', horizontals, '20'),
    axis('door', 'doors', Object.keys(FRAME_DOOR_BY_CODE), 'E'),
    axis('doorprofile', 'doors', profiles, '15'),
    axis('brackets', 'frame', Object.keys(FRAME_BRACKETS_BY_CODE), 'M'),
    axis('panel', 'panels', Object.keys(FRAME_PANEL_BY_CODE), '3'),
    axis('gasket', 'panels', Object.keys(FRAME_GASKET_BY_CODE), 'N'),
    axis('spacing', 'panels', Object.keys(FRAME_SPACING_BY_CODE), 'S'),
    axis('coverage', 'panels', Object.keys(FRAME_COVERAGE_BY_CODE), 'S'),
  ];
  const rows: Row[] = [];
  for (const [vertical, row] of Object.entries(FRAME_TIER_BY_PROFILE)) {
    const twenty = Object.keys(row).every(horizontal => horizontal === '20');
    rows.push(option('vertical', vertical, {
      horizontal: out(horizontals.filter(horizontal => !(horizontal in row))),
      ...(twenty ? { door: out(['F']) } : {}),
      ...(!Object.values(row).some(tier => frameSupportsFullCoverage(tier)) ? { coverage: out(['F']) } : {}),
    }));
  }
  for (const door of Object.keys(FRAME_DOOR_BY_CODE)) rows.push(option('door', door, door === 'F' ? {} : { doorprofile: out(profiles) }));
  for (const field of axes) if (!['vertical', 'door'].includes(field.id)) for (const value of field.values) rows.push(option(field.id, value.code));
  return {
    version: 1, tabs: [{ id: 'gantry', label: 'Gantry' }, { id: 'frame', label: 'Frame' }, { id: 'panels', label: 'Panels' }, { id: 'doors', label: 'Doors' }],
    axes, codeOrder: axes.map(field => field.id),
    dimensions: [sized('build_x', 'gantry', 150, 600, 250), sized('build_y', 'gantry', 150, 600, 250), sized('build_z', 'frame', 150, 600, 250),
      { ...sized('top_hat_extra', 'frame', 0, 300, 0), when: { family: ['FI'] } }],
    sections: [{ id: 'OPT', label: 'Options' }], rows,
  };
}

/** The frame questions and the ones a host gantry build answers too (its `type` is the frame's family), then the
 *  extrusion finish the printer builds append as their last letter (pipeline/build_printer_projects.ts joinFrame). */
export function withHost(tree: MatrixDocument): MatrixDocument {
  const host = [
    axis('drive', 'gantry', ['2', 'A'], 'A'), axis('material', 'gantry', ['P', 'S', 'M'], 'M'), axis('belt', 'gantry', ['6', '9'], '9'),
    axis('zmat', 'gantry', ['P', 'H', 'M', 'S'], 'P'), axis('ztype', 'gantry', ['S', 'D'], 'S'), axis('shortshaft', 'gantry', ['0', '2', '4'], '0'),
    { ...axis('protrusion', 'gantry', ['AL', 'FR', 'RE', 'NO'], 'NO', { AL: ['FT', 'FT'], FR: ['FT', 'NP'], RE: ['NP', 'FT'], NO: ['NP', 'NP'] }), codeFields: ['frontpr', 'rearpr'] } as Axis,
    axis('xend', 'gantry', ['Y', 'N'], 'N'), axis('yend', 'gantry', ['Y', 'N'], 'N'), axis('finish', 'frame', Object.keys(FRAME_FINISH_BY_CODE), 'B'),
  ];
  const rows = tree.rows.map(row => row.kind === 'option' && row.optAxis === 'family' && row.optCode === 'FI'
    ? { ...row, cells: { ...row.cells, zmat: out(['P', 'H', 'M', 'S']), ztype: out(['S', 'D']) } } : row);
  for (const field of host) for (const value of field.values) rows.push(option(field.id, value.code));
  return { ...tree, axes: [...tree.axes, ...host], codeOrder: [...(tree.codeOrder ?? []), 'drive', 'material', 'belt', 'zmat', 'ztype', 'shortshaft', 'frontpr', 'rearpr', 'xend', 'yend', 'finish'], rows };
}
