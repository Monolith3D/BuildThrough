import { flagHTML } from '../core/flags.js';
import { ST } from '../core/state.js';
import { PLAYER_STATE } from '../core/state-player.js';
import { CONFIGURATION_STATE } from '../core/state-configuration.js';
import { SURFACES_STATE, setSurfaces } from '../core/state-surfaces.js';
import { BUILDER_DOCS_STATE } from '../core/state-builder-docs.js';
import { MATRIX_STATE } from '../core/state-matrix.js';
import { GUIDE_STATE, pages } from '../core/state-guide.js';
import { MODEL_STATE } from '../core/state-model.js';
import { PROJECT_STATE } from '../core/state-project.js';
import { at, must } from '../core/checked.js';
import { bomItemInSource, bomNativeIssue, configuredBom, generatedPackageFiles, hasShopLinks, type BomDocument } from '../core/bom.js';
import { currentBuildId } from '../core/config-resolve.js';
import { configChoiceRows, meaningfulConfigValue } from '../core/config-summary.js';
import { copyText } from '../core/builder-copy.js';
import { copiesStandFor } from '../core/copies.js';
import { confirmDialog } from '../core/chrome.js';
import { actionDetailsEl, clearEl, ENTRY_MARKS_HTML, type EntryMark, escHTML, PARTS_PAGE, partCollapse, partSectionEl, phaseLabel, PHASES, renderBuildChoiceStripRows, journeySteps, setJourney as showJourney, setPageIntro, textBlockEl, tileEl, wireActionTile as wireTile, type PhaseName } from '../core/primitives.js';
import { hasQuestionnaire } from '../core/questionnaire.js';
import { pagePhase, persistReconcile, progForBuild, resumeFrom } from '../core/store.js';
import { comesPreassembled, currentStageReleaseView, partnerStageReleaseView } from '../core/stage-release.js';
import { LOCKED_LABEL, NO_GUIDE_NOTE, WITHHELD_PATH_INTRO, WITHHELD_PATH_BOM_INTRO, WITHHELD_PATH_NO_DOWNLOAD_INTRO, WITHHELD_PATH_NOTE, WITHHELD_PATH_TITLE } from '../core/deploy-flags.js';
import { projectSurfacePhase } from '../core/phase-surfaces.js';
import { cfgCode, esc } from '../core/util.js';
import { dimensionApplies, effectiveDimensionValues, matrixDimensions } from '../core/dimensions.js';
import { matrixTabs, type MatrixDimension } from '../core/build-lanes.js';
import { projectCrumbs, selectorBuildParts, type BuildPart } from '../core/project-selector.js';
import { currentBuild, hasOwnGuide, type BuildProject } from '../core/build-projects.js';
import { memberConfig } from '../core/pairs.js';
import { guideOfPartner } from '../core/open-guide.js';
import { narrates } from '../core/smart-descriptor.js';
import { builderRouteUrl, guideProject, readBuilderRoute, uniqueStageSlugs } from '../core/builder-route.js';
import type { BuildGuide, BuildPage } from '../core/guide.js';
import type { BomCategory, ReaderContext, StageRun } from './reader-surfaces.js';

export const CONFIGURE_START_NOTE = 'Pick the options that fit your build';
interface BuildChoiceRow {
  id?: string | number | null | undefined;
  label?: string | number | null | undefined;
  shortLabel?: string | number | null | undefined;
  value?: string | number | boolean | null | undefined;
  shortValue?: string | number | boolean | null | undefined;
  mobileValue?: string | number | boolean | null | undefined;
  titleLabel?: string | number | null | undefined;
  titleValue?: string | number | boolean | null | undefined
}
interface DeliverablesStats {
  files?: number;
  lines?: number;
  kits?: number;
  kitRows?: number;
  shops?: boolean
}
interface GuideSection { part: BuildPart | null; project: string; partner: PartnerGuide | null; runs: StageRun[]; state: 'unwritten' | 'withheld' | 'open'; soon: boolean }
interface PartnerGuide { project: string; own: BuildProject; open: BuildGuide; runs: StageRun[]; hidden: ReadonlySet<string>; comingSoon: boolean }
interface StageTileContext {
  thumbs: Record<string, string>;
  progress: { groups: Record<string, { r: number }> };
  index: number;
  reachable: boolean;
  waits?: boolean;
  drawing?: boolean;
  partner?: PartnerGuide
}
interface StageAhead { project: string; g: string; name: string; phase: string }

export function openAtStart(sections: readonly Pick<GuideSection, 'part' | 'state'>[], address: URL | Location, next?: string): string | undefined {
  const asked = [guideProject(address), next];
  const written = sections.filter(({ part, state }) => part && state !== 'unwritten');
  return (asked.map(project => written.find(({ part }) => part?.project === project)).find(Boolean) ?? written[0])?.part?.label;
}

export function buildChoiceCellHTML(row: BuildChoiceRow | null | undefined): string {
  const title = escHTML(row?.titleLabel || row?.label || row?.shortLabel) + ': ' + escHTML(row?.titleValue || row?.value || row?.shortValue);
  return '<span class="build-choice-cell" data-axis="' + escHTML(row?.id) + '" title="' + title + '" aria-label="' + title + '"><b>' + escHTML(row?.shortLabel || row?.label) + '</b><span data-mobile-value="' + escHTML(row?.mobileValue || row?.shortValue || row?.value) + '">' + escHTML(row?.shortValue || row?.value) + '</span></span>';
}

export function buildChoiceRows(configRows: readonly BuildChoiceRow[] | null | undefined, _cfg: Readonly<Record<string, unknown>> = {}, size: Readonly<Record<string, number>> | null = null, dimensions: readonly MatrixDimension[] | null | undefined = null): BuildChoiceRow[] {
  const rows: BuildChoiceRow[] = (configRows || []).filter(r => r && meaningfulConfigValue(r.value)).map(r => ({
    id: String(r.id || r.label || ''), label: r.label || r.id || 'Option', shortLabel: r.shortLabel || r.label || r.id || 'Option',
    value: r.value, shortValue: r.shortValue || r.value, mobileValue: r.mobileValue || r.shortValue || r.value, titleLabel: r.titleLabel, titleValue: r.titleValue,
  }));
  const dims = (dimensions || []).filter(d => d?.id).map(d => {
    const held = size ? Number(size[d.id]) : NaN;
    const value = Number.isFinite(held) ? held : Number(d.default) || 0;
    const text = value + (d.unit ? ' ' + d.unit : '');
    const label = d.label || d.id;
    return { id: d.id, label, shortLabel: label, value: text, shortValue: text, mobileValue: String(value), titleValue: text };
  });
  return rows.concat(dims);
}

export function selectOverviewChoiceRows(rows: readonly BuildChoiceRow[] | null | undefined, preferredIds: readonly (string | number)[] = [], limit = 8): BuildChoiceRow[] {
  const available = (rows || []).filter((r): r is BuildChoiceRow => !!r);
  const byId = new Map(available.map(r => [String(r.id || ''), r]));
  const seen = new Set<BuildChoiceRow>(), selected: BuildChoiceRow[] = [];
  const take = (r: BuildChoiceRow | undefined) => {
    if (r && !seen.has(r)) {
      seen.add(r);
      selected.push(r);
    }
  };
  preferredIds.forEach(id => take(byId.get(String(id))));
  available.forEach(take);
  return selected.slice(0, Math.max(0, limit));
}

export function deliverablesMeta({ files = 0, kits = 0, lines = 0, kitRows = kits, shops = false }: DeliverablesStats = {}): string {
  const count = (n: number, what: string) => n + ' ' + what + (n === 1 ? '' : 's');
  return [files ? count(files, 'file') : '', count(Math.max(0, lines - kitRows), 'distinct item'), kits ? count(kits, 'kit') : '', shops ? 'shop links' : ''].filter(Boolean).join(' \u00b7 ');
}

const tcopy = (id: string, key: 'title' | 'note', fb: string) => copyText('builder.tile.' + id, key, fb);
const appliedDimensions = () => matrixDimensions(MATRIX_STATE.MAT).filter(dim => dimensionApplies(dim, CONFIGURATION_STATE.treeCfg));
const buildParts = (): BuildPart[] | null => selectorBuildParts(String(PROJECT_STATE.projKey || ''), CONFIGURATION_STATE.treeCfg || {});
const orderedParts = (): BuildPart[] | null => {
  const order = matrixTabs(MATRIX_STATE.MAT).map(({ id }) => id), parts = buildParts();
  return parts && [...parts].sort((a, b) => order.indexOf(a.project) - order.indexOf(b.project));
};
const buildProjects = (): string => MATRIX_STATE.MAT?.combination?.members.map(member => member.id).join('+') || PROJECT_STATE.projKey || '';
const flagTile = (tile: HTMLElement, project: string, stageId: string, stage: string, status: string, steps = 0): HTMLElement => {
  tile.querySelector('.body')?.insertAdjacentHTML('beforeend', flagHTML({ surface: 'stage', spot: 'stage:' + project + '/' + stageId, label: stage, about: { project, stageId, stage, status, quantity: steps } }, { room: '.body' }));
  return tile;
};
const soonTileEl = (withNote = true, project = String(PROJECT_STATE.projKey || '')): HTMLElement => flagTile(wireTile(tileEl({ cls: 'soontile', coverCls: 'stagecover', name: esc(tcopy('withheld-path', 'title', WITHHELD_PATH_TITLE)), meta: withNote ? esc(tcopy('withheld-path', 'note', WITHHELD_PATH_NOTE)) : '', pv: LOCKED_LABEL }), () => {}, true), project, 'none', tcopy('withheld-path', 'title', WITHHELD_PATH_TITLE), 'missing');

interface ChoiceIndex { first: Map<string, BuildChoiceRow>; shared?: Map<BuildChoiceRow, Set<string>> }
interface ChoiceBlock { label: string; rows: BuildChoiceRow[]; shared?: boolean }

export function projectChoiceRows(project = '', index?: ChoiceIndex): BuildChoiceRow[] {
  const c = MATRIX_STATE.MAT?.combination, member = c?.members.find(({ id }) => id === project), matrix = member?.matrix ?? MATRIX_STATE.MAT;
  const cfg = c && member ? memberConfig(c, member, CONFIGURATION_STATE.treeCfg ?? {}) : { ...CONFIGURATION_STATE.treeCfg };
  const own = appliedDimensions().filter(dim => !member || matrixDimensions(member.matrix).some(one => one.id === dim.id && dimensionApplies(one, cfg)));
  const size = effectiveDimensionValues(MATRIX_STATE.MAT, CONFIGURATION_STATE.cfgSize, CONFIGURATION_STATE.treeCfg);
  const rows = buildChoiceRows(configChoiceRows(matrix, cfg), cfg, size, own).flatMap(row => {
    if (!index) return row;
    const id = String(row.id), label = String(row.label).toLowerCase(), value = String(row.value), dimension = own.some(dim => dim.id === id);
    const by = dimension ? [project] : c && member ? MATRIX_STATE.MAT?.axes.find(axis => axis.id === c.field(project + '.' + id))?.inherited : undefined;
    const code = (owner: string) => [owner, label, cfg[id]].join('\n');
    const answer = (owner: string) => dimension ? '\n' + id : [owner, label, value.toLowerCase()].join('|');
    const first = by && [...by.map(code), ...(index.shared ? by : ['']).map(answer)].map(key => index.first.get(key)).find(Boolean);
    index.first.set(answer(index.shared ? project : ''), first ?? row);
    if (!dimension) index.first.set(code(project), first ?? row);
    if (!first) return row;
    if (!index.shared) return [];
    const names = index.shared.get(first) ?? new Set([String(first.value)]);
    if (![...names].some(name => name.toLowerCase() === value.toLowerCase())) names.add(value);
    index.shared.set(first, names);
    return first;
  });
  if (!index?.shared && own.length === 2) combineSize(rows, own);
  return selectOverviewChoiceRows(rows, ['size'], rows.length);
}

function combineSize(rows: BuildChoiceRow[], dims: MatrixDimension[]) {
  const unit = dims[0]?.unit || '', cells = dims.map(dim => rows.find(row => row.id === dim.id)).filter(cell => !!cell);
  if (cells.length < 2 || cells.length !== dims.length || dims.some(d => (d.unit || '') !== unit)) return;
  const lengths = cells.map(cell => String(cell.mobileValue)), value = lengths.join(' × ') + (unit ? ' ' + unit : '');
  for (const cell of cells) rows.splice(rows.indexOf(cell), 1);
  rows.unshift({ id: 'size', label: 'Build size', shortLabel: 'Size', value, shortValue: value, mobileValue: lengths.join('×'), titleValue: value });
}

export function choiceBlocks(compact = false): ChoiceBlock[] {
  const common = new Map<BuildChoiceRow, Set<string>>(), index: ChoiceIndex = { first: new Map(), ...compact && { shared: common } };
  const groups: ChoiceBlock[] = (orderedParts() ?? [null]).map(part => ({ label: part?.label ?? '', rows: projectChoiceRows(part?.project, index) }));
  if (compact) {
    const rows = [...new Set(groups.flatMap(group => group.rows.filter(row => common.has(row))))];
    const dimensions = appliedDimensions(), dimsOf = (choices: BuildChoiceRow[]) => dimensions.filter(d => choices.some(row => row === index.first.get('\n' + d.id)));
    for (const group of groups) {
      const own = dimsOf(group.rows);
      group.rows = group.rows.filter(row => !common.has(row));
      if (own.length === 2) combineSize(group.rows, own);
    }
    for (const [row, names] of common) {
      const [name, ...aliases] = [...names].sort((a, b) => b.length - a.length);
      if (aliases.length) row.value = name + ' (' + aliases.join(', ') + ')';
    }
    const dims = dimsOf(rows), [x, y, z] = ['X', 'Y', 'Z'].map(axis => dims.find(d => d.label === 'Build ' + axis));
    combineSize(rows, x && y ? (z ? [x, y, z] : [x, y]) : dims.length === 2 ? dims : []);
    groups.unshift({ label: 'Shared', shared: true, rows });
  }
  return groups.filter(group => group.rows.length);
}

function renderSourcePicker(body: HTMLElement, combined: boolean): void {
  body.querySelector('.source-picker')?.remove();
  if (!combined) return;
  const groups = choiceBlocks(true), size = groups.flatMap(g => g.rows).find(r => r.id === 'size' && r.label === 'Build size')?.value;
  const picker = Object.assign(document.createElement('div'), { className: 'source-picker' });
  picker.innerHTML = '<div><label><svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3 7h3m6 0h9M3 17h9m6 0h3"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/></svg>'
    + '<select aria-label="Configuration"><option hidden value="">Configuration</option>'
    + groups.map(({ label, shared }, i) => '<option value="' + i + '"' + (shared ? ' class="shared"' : '') + '>' + escHTML(label) + '</option>').join('')
    + '</select><small>' + escHTML(size || '') + '</small></label><button type="button" aria-label="Close" hidden>×</button></div><dl aria-live="polite"></dl>';
  const select = must(picker.querySelector('select'), 'project selector'), close = must(picker.querySelector('button'), 'close'), values = must(picker.querySelector('dl'), 'choices');
  const update = () => {
    close.hidden = !select.value;
    const rows = groups[select.selectedIndex - 1]?.rows ?? [];
    values.innerHTML = rows.map(r => '<div><dt>' + escHTML(r.label) + '</dt><dd>' + escHTML(r.value) + '</dd></div>').join('');
  };
  select.onchange = update;
  close.onclick = () => { select.value = ''; update(); select.focus({ preventScroll: true }); };
  picker.onkeydown = e => {
    if (e.key !== 'Escape') return;
    if (CSS.supports('selector(:open)') && select.matches(':open')) e.stopPropagation();
    else if (!close.hidden) { e.stopPropagation(); close.click(); }
  };
  body.prepend(picker);
}

function renderChoiceStripHost(host: HTMLElement, ready: boolean, sectioned: boolean, source: HTMLElement | null): void {
  const parts = buildParts(), groups = !ready || (parts && sectioned) ? [] : choiceBlocks();
  if (source) renderSourcePicker(source, !!parts && parts.length > 1 && !!groups.length && !!MATRIX_STATE.MAT?.combination);
  host.classList.toggle('parted', !!parts && groups.length > 0);
  host.hidden = !groups.length;
  host.onclick = null;
  host.onkeydown = null;
  ['tabindex', 'title'].forEach(a => host.removeAttribute(a));
  if (!groups.length) {
    clearEl(host);
    host.removeAttribute('role');
    host.removeAttribute('aria-label');
    return;
  }
  host.setAttribute('role', 'group');
  host.setAttribute('aria-label', 'Selected build options');
  if (!parts) {
    renderBuildChoiceStripRows(host, groups[0]?.rows ?? [], buildChoiceCellHTML);
    return;
  }
  clearEl(host);
  for (const group of groups) {
    const strip = Object.assign(document.createElement('div'), { className: 'build-choice-strip' });
    host.append(Object.assign(document.createElement('div'), { className: 'build-choice-part', textContent: group.label }), strip);
    renderBuildChoiceStripRows(strip, group.rows, buildChoiceCellHTML);
  }
}

const coverHTML = (cover: string): string => '<span class="stage-thumb" style="background-image:url(' + cover + ')"></span>';
export function showCover(host: ParentNode, stage: string, cover: string, guide?: string): void {
  const tile = [...host.querySelectorAll<HTMLElement>('.stagetile')].find(({ dataset }) => dataset.grp === stage && dataset.guide === guide);
  tile?.classList.remove('drawing');
  if (cover && !tile?.querySelector('.stage-thumb')) tile?.querySelector('.stagecover')?.insertAdjacentHTML('afterbegin', coverHTML(cover));
}

export function runsOf(shown: readonly BuildPage[], hidden: ReadonlySet<string>): StageRun[] {
  const runs = new Map<string, StageRun>();
  for (const { index, stage: { id, label: g }, follows } of shown) {
    if (hidden.has(id)) continue;
    let run = runs.get(id);
    if (!run) runs.set(id, run = { id, g, start: index, end: index, steps: [], members: [] });
    run.end = index;
    run.members.push(index);
    if (!follows) run.steps.push(index);
  }
  return [...runs.values()];
}

function partnerGuide(project: string): PartnerGuide | null {
  const build = currentBuild(), own = build.projects.find(({ id }) => id === project), open = own && guideOfPartner(build, own);
  if (!own || !open) return null;
  const { hidden, comingSoon } = partnerStageReleaseView(project, open);
  return { project, own, open, hidden, comingSoon, runs: runsOf(open.pages, hidden) };
}
function partnerStageUrl({ project, runs }: PartnerGuide, run: StageRun): string {
  const route = readBuilderRoute(location);
  return builderRouteUrl({ ...route, code: cfgCode() || route.code, view: 'preview', stage: uniqueStageSlugs(runs.map(({ g }) => g)).get(run.g) || run.id, step: 0 }, { href: location.href, preserveBuilder: true, guide: project });
}

export function createStagesScreen(R: ReaderContext) {
  const { options, $, enterSurface, exitSurface, escapeKey, loadMatrix, enterConfig, playGroup, getThumbs, getStageThumb, coversBeside,
    setDocTitle, syncBuildUrl, projectLabel, onBuilderEscape, packageWithheld, offeredFileParts, offeredWholeBuild, guidedSetup, deliverables,
    pathWithheld, labels, setCrumbs, hasResolvedBuild, hasProjectConfig, currentProjectSurfaceIds,
    stageRuns, histPush, gotoProjects, applyView } = R;

  const collapsedParts = partCollapse();
  let treeFailure: { dataset: typeof PROJECT_STATE.DS; reason: string } | null = null;
  const renderBuildChoiceStrip = (hostId = 'buildChoiceStrip', sectioned = false): void => {
    const host = $(hostId);
    if (host) renderChoiceStripHost(host, CONFIGURATION_STATE.configured || hasResolvedBuild(), sectioned, hostId === 'delivChoiceStrip' ? $('delivBody') : null);
  };
  const exitBuilder = (): void => { exitSurface('builder'); };
  const buildMembers = (): number[] => stageRuns().flatMap(run => run.members);
  const currentTreeFailure = (): string => {
    if (treeFailure && treeFailure.dataset !== PROJECT_STATE.DS) treeFailure = null;
    return treeFailure ? treeFailure.reason : '';
  };

  let tileWaits = false;
  function ensureDeliverablesTileData(): void {
    if (BUILDER_DOCS_STATE._deliv || tileWaits) return;
    tileWaits = true;
    void R.loadDeliverables().then(() => {
      tileWaits = false;
      if (SURFACES_STATE.builderOn) buildBuildTiles();
    });
  }

  function deliverablesTileState(): { meta: string } | null {
    const tile = (meta: string) => ({ meta });
    if (packageWithheld()) return tile('');
    if (!BUILDER_DOCS_STATE._deliv) return tileWaits ? tile('Loading the files and the bill of materials…') : null;
    if (BUILDER_DOCS_STATE._deliv.sourceFailed) return tile(Object.keys(BUILDER_DOCS_STATE._deliv.failures || {}).includes('bom') ? 'The bill of materials did not load. Open to try again' : 'Part of the download did not load. Open to try again');
    const cats = configuredBom() as BomCategory[];
    if (bomNativeIssue()) return tile('The bill of materials has a problem. Open to see it');
    const files = offeredFileParts().length + generatedPackageFiles().length + Number(offeredWholeBuild());
    const { lines, kitRows, kits } = R.bomCounts(cats);
    return tile(deliverablesMeta({ files, lines, kits, kitRows, shops: hasShopLinks(cats) }));
  }

  function enterBuilder(): void {
    R.bindResilienceActions();
    R.forgetFailedLoad();
    setSurfaces('builderOn', true);
    setSurfaces('guideOn', false);
    buildBuildTiles();
    if (options.showBuilderCrumbs ? options.showBuilderCrumbs() : true)
      setCrumbs('buildHd', [{ label: 'All projects', onClick: gotoProjects, to: 'projects' }, ...projectCrumbs(PROJECT_STATE.projKey, projectLabel())]);
    enterSurface('builder', escapeKey(() => onBuilderEscape(R.api)));
    syncBuildUrl();
    setDocTitle();
  }

  const shownBy = new WeakMap<readonly BuildPage[], Map<number, Set<string>>>();
  function showsIn(shown: readonly BuildPage[], { start, end }: { start: number; end: number }): Set<string> {
    let runs = shownBy.get(shown);
    if (!runs) shownBy.set(shown, runs = new Map<number, Set<string>>());
    let keys = runs.get(start);
    if (!keys) {
      runs.set(start, keys = new Set<string>());
      for (const page of shown.slice(start, end + 1)) for (const key of [...page.shows, ...copiesStandFor(page)]) keys.add(key);
    }
    return keys;
  }
  function stageFacts(run: StageRun, partner?: PartnerGuide): string | null {
    const { start: i } = run, shown = partner?.open.pages ?? pages(), registry = partner?.own.registry ?? MODEL_STATE.registry, bom = (partner ? deliverables() && partner.own.bom : BUILDER_DOCS_STATE._deliv?.bom) as BomDocument | undefined, bomed = !!(bom as { occurrences?: unknown } | undefined)?.occurrences;
    if (!partner && PROJECT_STATE.DS?.derivedPaths?.bom && !bom) return null;
    const before = (partner?.runs ?? stageRuns()).filter(r => r.end < i).map(r => showsIn(shown, r));
    const { descriptors } = (partner?.own.smartObjects ?? {}) as { descriptors?: Parameters<typeof narrates>[1] };
    const units = new Map<string, number>(), guide = partner?.open ?? GUIDE_STATE.OPEN;
    for (const key of showsIn(shown, run)) {
      const entry = registry.get(key) ?? partner?.open.guide.drawn.flatMap(thing => thing.key === key ? [{ narrationOnly: narrates(thing, descriptors), occId: '' }] : [])[0], bought = entry?.occId ? bomItemInSource(entry.occId, bom) : null;
      if (!entry || entry.narrationOnly || before.some(keys => keys.has(key)) || (bomed && entry.occId && !bought)) continue;
      units.set(bought?.unit ?? key, guide?.quantity(key) ?? 1);
    }
    const parts = [...units.values()].reduce((sum, n) => sum + n, 0);
    return parts ? parts + ' part' + (parts === 1 ? '' : 's') : null;
  }

  function stageTileEl(run: StageRun, ctx: StageTileContext): { tile: HTMLElement; isDone: boolean } {
    const { g, start: i, end, steps } = run;
    const n = steps.length;
    const th = ctx.thumbs[g];
    const { partner } = ctx, open = GUIDE_STATE.OPEN;
    const pending = !partner && PROJECT_STATE.DS?.derivedPaths?.bom && !BUILDER_DOCS_STATE._deliv;
    const node = ctx.progress.groups[g], r = node ? Math.min(node.r, n - 1) : -1;
    const isDone = !!(node && n > 0 && r >= n - 1);
    const isPartial = !!(node && !isDone && r >= 0);
    const seqLocked = !ctx.reachable && !node;
    const isReady = !isDone && !isPartial && !seqLocked && !ctx.waits;
    const pct = n > 0 ? Math.round(100 * (isDone ? n : Math.max(0, r + 1)) / n) : 0;
    const { config } = (partner?.open ?? open)?.build ?? {}, preassembled = !!config && comesPreassembled(partner?.project ?? String(PROJECT_STATE.projKey || ''), run.id, config);
    const pv = seqLocked ? 'Locked' : isDone ? labels.replay : isPartial ? labels.resume + ' <span class="pvcount">' + (r + 1) + ' / ' + n + '</span>' : labels.play;
    const tile = tileEl({
      cls: ['stagetile', isReady && 'ready', isDone && 'done', isPartial && 'inprogress', seqLocked && 'seqlocked', ctx.drawing && !th && 'drawing'].filter(Boolean).join(' '),
      coverCls: 'stagecover', coverStyle: '--stage-progress:' + pct + '%;--stage-segment:' + (100 / Math.max(1, n)).toFixed(4) + '%',
      coverInner: (th ? coverHTML(th) : '') + '<span class="bar"></span>',
      ix: String(ctx.index), name: esc(g), chip: isDone ? labels.done : (seqLocked ? 'Locked · ' : '') + (preassembled ? labels.preassembled : n + ' step' + (n === 1 ? '' : 's')),
      facts: stageFacts(run, partner), pv, data: { grp: g, start: i, end, ...(partner ? { guide: partner.project } : {}) },
    });
    if (pending) void R.loadDeliverables().then(loaded => {
      if (!loaded || !tile.isConnected || GUIDE_STATE.OPEN !== open) return;
      const facts = stageFacts(run);
      if (facts) tile.querySelector('.pv')?.before(textBlockEl('facts', facts));
    });
    const project = partner?.project ?? String(PROJECT_STATE.projKey || '');
    flagTile(tile, project, run.id, g, seqLocked ? 'locked' : 'open', n);
    wireTile(tile, () => {
      void (async () => {
        if (seqLocked && await confirmDialog({ title: labels.jumpTitle, message: labels.jumpMessage(g), confirmText: labels.jumpConfirm }) !== 'confirm') return;
        if (partner) { location.assign(partnerStageUrl(partner, run)); return; }
        playGroup(g, i, end, resumeFrom(g, i, end, steps) ?? i, steps);
        histPush('preview', { stage: run.id });
      })();
    });
    return { tile, isDone };
  }

  const questionsListed = (): boolean => guidedSetup() && hasProjectConfig() && !!MATRIX_STATE.MAT && hasQuestionnaire() && !R.introductionGuides() && !!projectSurfacePhase('builder.guide');
  function guideSections(): GuideSection[] {
    const parts = orderedParts() ?? [];
    return (parts.length ? parts : [null]).map(part => {
      const project = part?.project ?? String(PROJECT_STATE.projKey || ''), beside = !!part && !part.guide, partner = beside ? partnerGuide(project) : null;
      const written = (beside ? currentBuild().projects.find(({ id }) => id === project)?.guide : GUIDE_STATE.GUIDE)?.pages.length;
      const withheld = beside ? !hasOwnGuide(project) : pathWithheld(), runs = beside ? partner?.runs ?? [] : stageRuns(), soon = beside ? !!partner?.comingSoon : currentStageReleaseView(project).comingSoon;
      return { part, project, partner, runs, soon, state: !written ? 'unwritten' : withheld ? 'withheld' : part && !runs.length && !soon ? 'unwritten' : 'open' };
    });
  }
  function downloadState(): 'open' | 'failed' | 'locked' | '' {
    const listed = !!PROJECT_STATE.DS?.derived?.bom, { _deliv: docs, _delivFailures: before } = BUILDER_DOCS_STATE, failed = docs ? docs.sourceFailed : !!before?.bom;
    if (!deliverables()) return hasProjectConfig() || listed ? 'locked' : '';
    if (failed) return 'failed';
    const offered = currentProjectSurfaceIds().has('builder.download');
    if (docs && bomNativeIssue()) return 'failed';
    return offered || (listed && !docs) ? 'open' : '';
  }
  function onlyWayOn(): 'config' | 'deliv' | null {
    const choices = hasProjectConfig();
    if ((choices && !MATRIX_STATE.MAT) || R.introductionAvailable() || R.primerAvailable() || questionsListed()) return null;
    if (choices && !CONFIGURATION_STATE.configured) return 'config';
    if ((choices && !hasResolvedBuild()) || !['open', 'failed'].includes(downloadState())) return null;
    return guideSections().some(({ state, runs }) => state === 'withheld' || (state === 'open' && runs.length > 0)) ? null : 'deliv';
  }
  const phasesOf = ({ runs, partner }: GuideSection): PhaseName[] => runs.map(run => pagePhase(at(partner?.open.pages ?? pages(), run.start)));
  function journeyPhases(): PhaseName[] {
    const planned = R.introductionAvailable() || R.primerAvailable() || questionsListed();
    const open = guideSections().filter(({ state }) => state === 'open'), staged = new Set(open.flatMap(phasesOf));
    if (staged.size && open.some(({ soon }) => soon)) staged.add('Assemble');
    return PHASES.filter(phase => phase === 'Plan' ? planned : phase === 'Configure' ? hasProjectConfig() : phase === 'Download' ? !!downloadState() : staged.has(phase));
  }
  function standsAt(): { phase: string; page: string; next: StageAhead | undefined; passed: PhaseName[] } {
    const done: PhaseName[] = [], at = (phase: string, page: string, next?: StageAhead) => ({ phase, page, next, passed: done });
    if (hasProjectConfig() && !CONFIGURATION_STATE.configured) return at(projectSurfacePhase('builder.configure'), 'configure');
    done.push('Plan', 'Configure');
    const tiles = projectSurfacePhase('builder.stage-tiles');
    if ((hasProjectConfig() && !hasResolvedBuild()) || (!GUIDE_STATE.GUIDE && !buildParts())) return at(tiles, 'assemble');
    const sections = guideSections().filter(({ state }) => state !== 'unwritten'), all = sections.every(({ state, soon }) => state === 'open' && !soon);
    const stages = sections.filter(({ state }) => state === 'open').flatMap(section => {
      const { part, project, partner, runs } = section, { groups } = progForBuild({ project, open: partner?.open ?? GUIDE_STATE.OPEN }), phases = phasesOf(section);
      return runs.map((run, i) => ({ project, g: run.g, name: (part && sections.length > 1 ? part.label + ': ' : '') + `${i + 1} ${run.g}`, phase: phases[i] ?? '', left: run.steps.length - 1 - (groups[run.g]?.r ?? -1), played: !!groups[run.g] }));
    });
    for (const phase of PHASES) if ((all || phase !== tiles) && stages.some(stage => stage.phase === phase) && stages.every(stage => stage.phase !== phase || stage.left <= 0)) done.push(phase);
    const next = stages.find(({ left }) => left > 0);
    if (!stages.length && ['open', 'failed'].includes(downloadState())) return at(projectSurfacePhase('builder.download'), 'withheld-path');
    if (stages.length && !next && all) return at('', 'played');
    return next ? at(next.phase, stages.some(({ played }) => played) ? 'next-stage' : 'first-stage', next) : at(tiles, 'assemble');
  }
  const setJourney = (active: string): void => { showJourney(active, journeyPhases(), standsAt().passed); };
  function openProject(): void {
    R.takeOnlyBuild();
    const way = onlyWayOn();
    if (way) applyView(way);
    else if (!SURFACES_STATE.builderOn) enterBuilder();
  }
  function redrawProject(): void {
    openProject();
    if (SURFACES_STATE.builderOn) buildBuildTiles(); else R.histReplace(R.curView());
  }

  const stageMembersBefore = (group: string): number[] => {
    const runs = stageRuns();
    const idx = runs.findIndex(r => r.g === group);
    return idx < 0 ? [] : runs.slice(0, idx).flatMap(r => r.members);
  };
  function currentStageNumber(): number {
    if (!SURFACES_STATE.builderPreview) return 0;
    return stageRuns().findIndex(run => run.g === PLAYER_STATE.builderPlayGroup) + 1;
  }

  function nextStageTile(): { tile: HTMLElement; name: string; number: number } | null {
    if (!SURFACES_STATE.builderPreview || pathWithheld()) return null;
    const runs = stageRuns();
    const at = runs.findIndex(run => run.g === PLAYER_STATE.builderPlayGroup);
    const run = at >= 0 ? runs[at + 1] : null;
    if (!run) return null;
    const pr = progForBuild() as { groups: Record<string, { r: number }> };
    const reachable = runs.slice(0, at).every(e => {
      const node = pr.groups[e.g];
      const total = e.steps.length;
      return !!(node && total > 0 && Math.min(node.r, total - 1) >= total - 1);
    });
    const thumbs: Record<string, string> = { ...(ST._thumbCache?.thumbs || {}) };
    if (!thumbs[run.g]) {
      const th = getStageThumb(run.g);
      if (th) thumbs[run.g] = th;
    }
    return { tile: stageTileEl(run, { thumbs, progress: pr, index: at + 2, reachable }).tile, name: run.g, number: at + 2 };
  }

  function ensureTreeForTiles(): void {
    if (MATRIX_STATE.MAT || ST._guideLoadPending || currentTreeFailure()) return;
    const dataset = PROJECT_STATE.DS;
    ST._guideLoadPending = true;
    loadMatrix().then(() => {
      ST._guideLoadPending = false;
      if (PROJECT_STATE.DS === dataset && SURFACES_STATE.builderOn) redrawProject();
    }, (error: unknown) => {
      ST._guideLoadPending = false;
      if (PROJECT_STATE.DS !== dataset) return;
      console.error('[tiles] the decision tree could not load', error);
      treeFailure = { dataset, reason: error instanceof Error && error.message ? error.message : String(error || 'unknown error') };
      if (SURFACES_STATE.builderOn) buildBuildTiles();
    });
  }

  function buildBuildTiles(): void {
    const host = $('buildTiles');
    if (!host) return;
    clearEl(host);
    const hasConfig = hasProjectConfig();
    if (hasConfig && !MATRIX_STATE.MAT) ensureTreeForTiles();
    const treeReason = hasConfig && !MATRIX_STATE.MAT ? currentTreeFailure() : '';
    if (treeReason) {
      host.appendChild(actionDetailsEl({
        className: 'deliv-failure tree-failure', title: 'Build options unavailable', message: treeReason, actionLabel: 'Retry', actionAttrs: { 'data-tree-retry': true }, onAction: () => {
          treeFailure = null;
          buildBuildTiles();
        }
      }));
      return;
    }
    const hasGuide = questionsListed(), download = downloadState();
    const unconfig = hasConfig && !CONFIGURATION_STATE.configured;
    document.body.classList.toggle('preconfig', unconfig);
    const { phase, page, next, passed } = standsAt();
    const says = (of: string, fallback = ''): void => { setPageIntro('buildHd', phaseLabel(phase || projectSurfacePhase('builder.stage-tiles')), copyText('builder.page.' + of, 'intro', fallback).replace('{next}', next?.name ?? '')); };
    says(page, page === 'withheld-path' ? WITHHELD_PATH_INTRO : unconfig && hasGuide ? 'Use guided setup to choose the options that fit your project, or open Configure to choose directly.' : '');
    setJourney(phase);
    const { GUIDE: guide } = GUIDE_STATE;
    const unwritten = !!guide && !guide.pages.length;
    const parts = buildParts();
    const withheld = !parts && (!hasConfig || CONFIGURATION_STATE.configured) && (unwritten || pathWithheld());
    const staged = !withheld && !(hasConfig && (!CONFIGURATION_STATE.configured || !hasResolvedBuild())) && (!!guide || !!parts);
    renderBuildChoiceStrip('buildChoiceStrip', staged);
    const entry = document.createElement('div');
    entry.className = 'buildentry';
    const appendEntryTile = (cls: string, name: string, meta: string, pv: string, onOpen: () => void, { facts = null, locked = false, lead = false, mark }: { facts?: string | null; locked?: boolean; lead?: boolean; mark?: EntryMark } = {}): void => {
      const el = wireTile(tileEl({ cls, name: esc(name), meta: esc(meta), facts: facts ? esc(facts) : null, pv, mark: mark ? ENTRY_MARKS_HTML[mark] : '' }), onOpen, locked);
      if (lead) el.classList.add('entry-lead');
      entry.appendChild(el);
    };
    if (R.introductionAvailable()) appendEntryTile('guidetile introtile', tcopy('introduction', 'title', 'Introduction'), tcopy('introduction', 'note', 'What it is, and which build fits'), 'Read', () => {
      R.enterIntroduction();
      histPush('intro');
    });
    const primer = BUILDER_DOCS_STATE.PRIMER;
    if (primer && R.primerAvailable()) appendEntryTile('guidetile primertile', primer.title, 'What to decide, buy and check first', 'Read', () => {
      applyView('primer');
      histPush('primer');
    }, { mark: 'primer' });
    if (hasGuide) {
      const gs = R.guideTileState();
      appendEntryTile('guidetile', tcopy('guide', 'title', 'Guided setup'), gs ? gs.meta : tcopy('guide', 'note', 'No answers assumed'), gs ? gs.pv : 'Start', () => {
        R.enterGuide();
        histPush('guide');
      }, { facts: gs?.facts || null });
    }
    if (hasConfig) appendEntryTile('cfgtile', tcopy('configure', 'title', 'Configure your build'), tcopy('configure', 'note', CONFIGURATION_STATE.configured && MATRIX_STATE.MAT ? 'Review selected options' : CONFIGURE_START_NOTE), CONFIGURATION_STATE.configured ? 'Reconfigure' : labels.configureStart, () => {
      enterConfig();
      histPush('config');
    }, { lead: unconfig, mark: 'configure' });
    let entryPlaced = false;
    if (entry.children.length) {
      host.appendChild(entry);
      entryPlaced = true;
    }
    const appendDeliverablesTile = (): void => {
      const delivOffered = deliverables();
      if (delivOffered) ensureDeliverablesTileData();
      const ds = delivOffered ? deliverablesTileState() : null;
      appendEntryTile('delivtile', tcopy('prepare', 'title', PARTS_PAGE), ds ? ds.meta : tcopy('prepare', 'note', 'Files, BOM & your config'), delivOffered ? labels.deliverablesOpen : LOCKED_LABEL, () => {
        R.enterDeliverables();
        histPush('deliv');
      }, { locked: !delivOffered, mark: 'parts' });
      if (!entryPlaced) {
        host.appendChild(entry);
        entryPlaced = true;
      }
    };
    if (withheld) {
      const downloadShown = download === 'open' || download === 'failed';
      if ((!hasConfig || hasResolvedBuild()) && downloadShown) appendDeliverablesTile();
      if (!downloadShown) says('withheld-path-no-download', WITHHELD_PATH_NO_DOWNLOAD_INTRO);
      else if (packageWithheld()) says('withheld-path-bom', WITHHELD_PATH_BOM_INTRO);
      else says('withheld-path', WITHHELD_PATH_INTRO);
      host.appendChild(soonTileEl(!unwritten));
      return;
    }
    if (!staged) return;
    if (download) appendDeliverablesTile();
    const thumbs = !pages().length || pathWithheld() ? {} : getThumbs((stage, cover) => { showCover(host, stage, cover); });
    persistReconcile();
    const sections = guideSections(), steps = journeySteps(phase, journeyPhases(), passed);
    const noteEl = (text: string): HTMLElement => Object.assign(document.createElement('p'), { className: 'build-part-note', textContent: text });
    collapsedParts.scope(buildProjects() + '|' + String(currentBuildId() || ''), openAtStart(sections, location, next?.project));
    for (const section of sections) {
      const { part, project, partner, runs, state, soon } = section, phases = phasesOf(section);
      const rows = part ? projectChoiceRows(part.project) : [];
      const body = part ? partSectionEl(host, part.label, collapsedParts, rows.length ? strip => renderBuildChoiceStripRows(strip, rows, buildChoiceCellHTML) : undefined) : host;
      if (part && state === 'unwritten') {
        body.appendChild(noteEl(NO_GUIDE_NOTE));
        continue;
      }
      if (state === 'withheld') {
        body.appendChild(soonTileEl(true, project));
        continue;
      }
      const { groups } = progForBuild({ project, open: partner?.open ?? GUIDE_STATE.OPEN });
      const covers = partner ? coversBeside(project, partner.open, (stage, cover) => { showCover(host, stage, cover, project); }) : thumbs;
      let reachable = true;
      runs.forEach((run, index) => {
        const own = phases[index] ?? '';
        if (own !== phases[index - 1] && new Set(phases).size > 1) body.appendChild(Object.assign(document.createElement('h3'), { className: 'build-phase', innerHTML: steps.get(own) ?? '' }));
        const built = stageTileEl(run, { drawing: true, waits: !!next && (next.project !== project || next.g !== run.g), thumbs: covers, progress: { groups }, index: index + 1, reachable, ...(partner ? { partner } : {}) });
        reachable &&= built.isDone;
        body.appendChild(built.tile);
      });
      if (soon) body.appendChild(soonTileEl(true, project));
    }
  }

  const pub = { enterBuilder, openProject, redrawProject, exitBuilder, stageMembersBefore, stageRuns, buildMembers, currentStageNumber, nextStageTile, buildBuildTiles };
  Object.assign(R, pub, { renderBuildChoiceStrip, onlyWayOn, setJourney });
  return pub;
}
