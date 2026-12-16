import { projectKeys } from '../core/project-links.js';
import { CONFIGURE_START_NOTE, configureTile } from './configure-tile.js';
import { ST } from '../core/state.js';
import { PLAYER_STATE } from '../core/state-player.js';
import { CONFIGURATION_STATE } from '../core/state-configuration.js';
import { SURFACES_STATE, setSurfaces } from '../core/state-surfaces.js';
import { BUILDER_DOCS_STATE } from '../core/state-builder-docs.js';
import { MATRIX_STATE } from '../core/state-matrix.js';
import { SEQUENCE_STATE } from '../core/state-sequence.js';
import { MODEL_STATE } from '../core/state-model.js';
import { PROJECT_STATE } from '../core/state-project.js';
import { at } from '../core/checked.js';
import { bomItemForOccurrence, bomNativeIssue, configuredBom, generatedPackageFiles } from '../core/bom.js';
import { currentBuildId } from '../core/config-resolve.js';
import { configChoiceRows, meaningfulConfigValue } from '../core/config-summary.js';
import { copyText } from '../core/builder-copy.js';
import { confirmDialog } from '../core/chrome.js';
import { actionDetailsEl, clearEl, escHTML, partCollapse, partSectionEl, renderBuildChoiceStripRows, setPageIntro, tileEl, wireActionTile as wireTile } from '../core/primitives.js';
import { hasQuestionnaire } from '../core/questionnaire.js';
import { inBuild } from '../core/sequence.js';
import { isNarrationDuplicateTarget, timelineVisible } from '../core/stage-timeline.js';
import { persistReconcile, progForBuild, resumeFrom, stagePhase } from '../core/store.js';
import { currentStageReleaseView } from '../core/stage-release.js';
import { LOCKED_LABEL, UNWRITTEN_GUIDE_INTRO, WITHHELD_PATH_INTRO, WITHHELD_PATH_BOM_INTRO, WITHHELD_PATH_NO_DOWNLOAD_INTRO, WITHHELD_PATH_NOTE, WITHHELD_PATH_TITLE } from '../core/deploy-flags.js';
import { projectSurfacePhase } from '../core/phase-surfaces.js';
import { showLoadingOverlay } from '../core/status-chrome.js';
import { hideLoadOverlayAfterSettled } from '../core/boot.js';
import { esc, listPhrase } from '../core/util.js';
import { dimensionApplies, effectiveDimensionValues, matrixDimensions } from '../core/dimensions.js';
import { fieldInBuild, fieldTab, matrixTabs, tabIncludeField, type MatrixDimension } from '../core/build-lanes.js';
import { projectCrumbs, selectorBuildParts, type BuildPart } from '../core/project-selector.js';
import { contributorGuideHash, onContributorArrived } from '../core/contributors.js';
import type { BomCategory, ReaderContext, StageRun } from './reader-surfaces.js';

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
interface BuildChoiceSize { xRail?: number | string | null; yRail?: number | string | null }
interface DeliverablesStats {
  files?: number | string | null;
  lines?: number | string | null;
  kits?: number | string | null;
  kitRows?: number | string | null;
  preflight?: number | string | null
}
interface StageTileContext {
  thumbs: Record<string, string>;
  progress: { groups: Record<string, { r: number }> };
  index: number;
  reachable: boolean
}

export function buildChoiceCellHTML(row: BuildChoiceRow | null | undefined): string {
  const title = escHTML(row?.titleLabel || row?.label || row?.shortLabel) + ': ' + escHTML(row?.titleValue || row?.value || row?.shortValue);
  return '<span class="build-choice-cell" data-axis="' + escHTML(row?.id) + '" title="' + title + '" aria-label="' + title + '"><b>' + escHTML(row?.shortLabel || row?.label) + '</b><span data-mobile-value="' + escHTML(row?.mobileValue || row?.shortValue || row?.value) + '">' + escHTML(row?.shortValue || row?.value) + '</span></span>';
}

export function buildChoiceSizeRow(size: BuildChoiceSize | null | undefined): BuildChoiceRow | null {
  const x = size && Number(size.xRail), y = size && Number(size.yRail);
  if (!x || !y) return null;
  const value = x === y ? x + ' mm' : x + ' x ' + y + ' mm';
  return { id: 'dimensions', label: 'Dimensions', shortLabel: 'Size', value, shortValue: value, mobileValue: x === y ? String(x) : x + 'x' + y, titleValue: value };
}

export function buildChoiceRows(configRows: readonly BuildChoiceRow[] | null | undefined, _cfg: Readonly<Record<string, unknown>> = {}, size: BuildChoiceSize | Readonly<Record<string, number>> | null = null, dimensions: readonly MatrixDimension[] | null | undefined = null): BuildChoiceRow[] {
  const rows: BuildChoiceRow[] = (configRows || []).filter(r => r && meaningfulConfigValue(r.value)).map(r => ({
    id: String(r.id || r.label || ''), label: r.label || r.id || 'Option', shortLabel: r.shortLabel || r.label || r.id || 'Option',
    value: r.value, shortValue: r.shortValue || r.value, mobileValue: r.mobileValue || r.shortValue || r.value, titleLabel: r.titleLabel, titleValue: r.titleValue,
  }));
  const dims = (dimensions || []).filter(d => d?.id).map(d => {
    const held = size ? Number((size as Record<string, number>)[d.id]) : NaN;
    const value = Number.isFinite(held) ? held : Number(d.default) || 0;
    const text = value + (d.unit ? ' ' + d.unit : '');
    const label = d.label || d.id;
    return { id: d.id, label, shortLabel: label, value: text, shortValue: text, mobileValue: String(value), titleValue: text };
  });
  if (dims.length) return rows.concat(dims);
  const sizeRow = buildChoiceSizeRow(size);
  return sizeRow ? [...rows, sizeRow] : rows;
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

export function partChoiceRows<P, R extends BuildChoiceRow>(rows: readonly R[], parts: readonly P[], partOf: (id: string) => P | undefined): { shared: R[]; parts: { part: P; rows: R[] }[] } {
  const kept = rows.filter(r => r.id !== 'parts');
  return { shared: kept.filter(r => !partOf(String(r.id))), parts: parts.map(part => ({ part, rows: kept.filter(r => partOf(String(r.id)) === part) })) };
}

export const choiceStripGroups = <R>(split: { shared: R[]; parts: { part: { label: string }; rows: R[] }[] }, sectioned: boolean): { label: string; rows: R[] }[] | null =>
  sectioned ? null : [{ label: 'Whole build', rows: split.shared }, ...split.parts.map(({ part, rows }) => ({ label: part.label, rows }))].filter(g => g.rows.length > 0);

export function deliverablesMeta(stats: DeliverablesStats = {}): string {
  const files = Number(stats.files) || 0;
  const kits = Number(stats.kits) || 0;
  const lines = Math.max(0, (Number(stats.lines) || 0) - (stats.kitRows == null ? kits : Number(stats.kitRows) || 0));
  return files + ' file' + (files === 1 ? '' : 's') + ' · ' + lines + ' distinct item' + (lines === 1 ? '' : 's') + (kits ? ' · ' + kits + ' kit' + (kits === 1 ? '' : 's') : '');
}
export const deliverablesFacts = (mode: string): string => mode === 'supplemental' ? 'Supplemental BOM' : 'Configured BOM';

const tcopy = (id: string, key: 'title' | 'note', fb: string) => copyText('builder.tile.' + id, key, fb);
const appliedDimensions = () => matrixDimensions(MATRIX_STATE.MAT).filter(dim => dimensionApplies(dim, CONFIGURATION_STATE.treeCfg) && fieldInBuild(MATRIX_STATE.MAT, dim, CONFIGURATION_STATE.treeCfg));
const buildParts = (): BuildPart[] | null => selectorBuildParts(String(PROJECT_STATE.projKey || ''), CONFIGURATION_STATE.treeCfg || {});
const downloadKey = (project = PROJECT_STATE.projKey || '', build = currentBuildId() || ''): string => 'monolith.builder.download-opened:' + project + ':' + build;
const downloadOpened = (): boolean => {
  try {
    const builds = projectKeys(currentBuildId() || '');
    return projectKeys(PROJECT_STATE.projKey || '').some(id => builds.some(build => localStorage.getItem(downloadKey(id, build)) === '1'));
  } catch (_) {
    return false;
  }
};
const markDownloadOpened = (): void => { try { localStorage.setItem(downloadKey(), '1'); } catch (_) {} };
const soonTileEl = (withNote = true): HTMLElement => wireTile(tileEl({ cls: 'soontile', coverCls: 'stagecover', name: esc(tcopy('withheld-path', 'title', WITHHELD_PATH_TITLE)), meta: withNote ? esc(tcopy('withheld-path', 'note', WITHHELD_PATH_NOTE)) : '', pv: LOCKED_LABEL }), () => {}, true);

function compactConfigRows(): BuildChoiceRow[] {
  const dims = appliedDimensions(), cfg = { ...CONFIGURATION_STATE.treeCfg };
  const size = dims.length ? effectiveDimensionValues(MATRIX_STATE.MAT, CONFIGURATION_STATE.cfgSize, CONFIGURATION_STATE.treeCfg) : CONFIGURATION_STATE.cfgSize;
  const rows = buildChoiceRows(configChoiceRows(MATRIX_STATE.MAT, cfg), cfg, size, dims);
  const [a, b] = dims.length === 2 && (dims[0]?.unit || '') === (dims[1]?.unit || '') ? dims.map(dim => rows.find(row => row.id === dim.id)) : [];
  if (a && b) {
    const x = String(a.mobileValue);
    const y = String(b.mobileValue);
    const value = x + ' \u00d7 ' + y + (dims[0]?.unit ? ' ' + dims[0].unit : '');
    rows.splice(rows.indexOf(a), 1);
    rows.splice(rows.indexOf(b), 1);
    rows.unshift({ id: 'size', label: 'Build size', shortLabel: 'Size', value, shortValue: value, mobileValue: x + '\u00d7' + y, titleValue: value });
  }
  const included = matrixTabs(MATRIX_STATE.MAT).filter(tab => {
    const inc = tabIncludeField(MATRIX_STATE.MAT, tab);
    return !!inc && String(cfg[inc] ?? '') !== 'N';
  }).map(tab => tab.label);
  if (included.length) {
    const value = listPhrase(included);
    rows.unshift({ id: 'parts', label: 'Parts', shortLabel: 'Parts', value, shortValue: value, mobileValue: value, titleValue: value });
  }
  return selectOverviewChoiceRows(rows, ['parts', 'size'], rows.length);
}

function partedChoiceRows(rows: BuildChoiceRow[], parts: BuildPart[]) {
  const tabs = matrixTabs(MATRIX_STATE.MAT);
  const dims = matrixDimensions(MATRIX_STATE.MAT);
  const axes = MATRIX_STATE.MAT?.axes || [];
  const tabOf = (id: string): string => {
    const dim = dims.find(i => i.id === (id === 'size' ? appliedDimensions()[0]?.id : id));
    return axes.find(a => a.id === id)?.tab ?? (dim ? fieldTab(MATRIX_STATE.MAT, dim, CONFIGURATION_STATE.treeCfg) : undefined) ?? '';
  };
  return partChoiceRows(rows, parts, id => {
    const inc = tabIncludeField(MATRIX_STATE.MAT, tabs.find(t => t.id === tabOf(id)));
    return inc ? parts.find(p => p.fields.includes(inc)) : undefined;
  });
}

function renderChoiceStripHost(host: HTMLElement, ready: boolean, sectioned: boolean): void {
  const rows = ready ? compactConfigRows() : [];
  const parts = rows.length ? buildParts() : null;
  const split = parts ? partedChoiceRows(rows, parts) : null;
  const groups = split ? choiceStripGroups(split, sectioned) : null;
  const flat = split ? split.shared : rows;
  const shown = groups ? groups.length > 0 : flat.length > 0;
  host.classList.toggle('parted', !!groups);
  host.hidden = !shown;
  host.onclick = null;
  host.onkeydown = null;
  ['tabindex', 'title'].forEach(a => host.removeAttribute(a));
  if (!shown) {
    clearEl(host);
    host.removeAttribute('role');
    host.removeAttribute('aria-label');
    return;
  }
  host.setAttribute('role', 'group');
  host.setAttribute('aria-label', 'Selected build options');
  if (!groups) {
    renderBuildChoiceStripRows(host, flat, buildChoiceCellHTML);
    return;
  }
  clearEl(host);
  for (const group of groups) {
    const strip = Object.assign(document.createElement('div'), { className: 'build-choice-strip' });
    host.append(Object.assign(document.createElement('div'), { className: 'build-choice-part', textContent: group.label }), strip);
    renderBuildChoiceStripRows(strip, group.rows, buildChoiceCellHTML);
  }
}

function startThumbCoverWait(onDone: () => void): Promise<void> | null {
  const cache = ST._thumbCache;
  if (!(CONFIGURATION_STATE.configured && cache?.running && !cache.complete)) return null;
  const startedAt = Date.now();
  showLoadingOverlay();
  const overlay = document.getElementById('loadOverlay');
  const text = overlay?.querySelector<HTMLElement>('.lo-txt');
  const bar = overlay?.querySelector<HTMLElement>('.lo-bar span');
  const total = document.querySelectorAll('#buildTiles .stagetile').length, track = bar?.parentElement;
  const count = (made: number): void => {
    if (!text || !bar) return;
    const said = 'Rendering the stage covers \u00b7 ' + made + ' of ' + total + '\u2026';
    if (text.textContent !== said) text.textContent = said;
    bar.classList.add('counted');
    bar.style.width = Math.max(4, Math.round(100 * made / total)) + '%';
    track?.setAttribute('aria-valuenow', String(made));
  };
  if (total && text && bar) {
    text.setAttribute('aria-live', 'polite');
    track?.setAttribute('role', 'progressbar');
    track?.setAttribute('aria-label', 'Stage covers');
    track?.setAttribute('aria-valuemin', '0');
    track?.setAttribute('aria-valuemax', String(total));
    count(0);
  }
  return new Promise<void>(resolve => {
    const tick = () => {
      const done = ST._thumbCache !== cache || !cache.running || cache.complete || !SURFACES_STATE.builderOn || SURFACES_STATE.configOn || SURFACES_STATE.builderPreview || Date.now() - startedAt > 20000;
      if (total) count(done ? total : Math.min(total, Object.keys(cache.thumbs || {}).length));
      if (!done) {
        setTimeout(tick, 120);
        return;
      }
      onDone();
      void hideLoadOverlayAfterSettled();
      resolve();
    };
    setTimeout(tick, 120);
  });
}

export function createStagesScreen(R: ReaderContext) {
  const { options, $, enterSurface, exitSurface, escapeKey, loadMatrix, enterConfig, playGroup, getThumbs, getStageThumb,
    setDocTitle, syncBuildUrl, projectLabel, onBuilderEscape, packageWithheld, offeredFileParts, guidedSetup, deliverables,
    pathWithheld, labels, setCrumbs, hasResolvedBuild, hasProjectConfig, currentProjectSurfaceIds, setProjectJourney,
    phaseIntro, stageRuns, histPush, gotoProjects, applyView } = R;

  const collapsedParts = partCollapse();
  let thumbCoverWait: Promise<void> | null = null;
  let treeFailure: { dataset: typeof PROJECT_STATE.DS; reason: string } | null = null;
  const renderBuildChoiceStrip = (hostId = 'buildChoiceStrip', sectioned = false): void => {
    const host = $(hostId);
    if (host) renderChoiceStripHost(host, CONFIGURATION_STATE.configured || hasResolvedBuild(), sectioned);
  };
  const thumbsSettled = (): Promise<void> => thumbCoverWait || Promise.resolve();
  const exitBuilder = (): void => { exitSurface('builder'); };
  const buildMembers = (): number[] => stageRuns().flatMap(run => run.members.slice());
  const currentTreeFailure = (): string => {
    if (treeFailure && treeFailure.dataset !== PROJECT_STATE.DS) treeFailure = null;
    return treeFailure ? treeFailure.reason : '';
  };

  function ensureDeliverablesTileData(): void {
    if (BUILDER_DOCS_STATE._deliv || ST._delivTileLoadPending || ST._delivTileLoadFailed) return;
    ST._delivTileLoadPending = true;
    const settle = (failed: boolean) => {
      ST._delivTileLoadPending = false;
      ST._delivTileLoadFailed = failed;
      if (SURFACES_STATE.builderOn) buildBuildTiles();
    };
    R.loadDeliverables().then(() => settle(false)).catch(() => settle(true));
  }

  function deliverablesTileState(): { title: string; meta: string; facts: string | null; pv: string } | null {
    const tile = (meta: string, facts: string | null = null) => ({ title: tcopy('prepare', 'title', 'Download'), meta, facts, pv: labels.deliverablesOpen });
    if (packageWithheld()) return tile('');
    if (!BUILDER_DOCS_STATE._deliv) return ST._delivTileLoadPending ? tile('Loading the files and the bill of materials…') : ST._delivTileLoadFailed ? tile('The download did not load. Open to try again') : null;
    if (BUILDER_DOCS_STATE._deliv.sourceFailed) return tile(Object.keys(BUILDER_DOCS_STATE._deliv.failures || {}).includes('bom') ? 'The bill of materials did not load. Open to try again' : 'Part of the download did not load. Open to try again');
    const cats = configuredBom() as BomCategory[];
    if (bomNativeIssue()) return tile('The bill of materials has a problem. Open to see it');
    const files = offeredFileParts().length + (packageWithheld() ? 0 : generatedPackageFiles().length);
    const { lines, kitRows, kits } = R.bomCounts(cats);
    const pfEntry = BUILDER_DOCS_STATE._deliv.preflight?.[currentBuildId()];
    return tile(deliverablesMeta({ files, lines, kits, kitRows, preflight: Array.isArray(pfEntry?.preflight) ? pfEntry.preflight.length : 0 }), deliverablesFacts(pfEntry?.bom_mode || 'selected_config'));
  }

  function enterBuilder(): void {
    R.bindResilienceActions();
    setSurfaces('builderOn', true);
    setSurfaces('guideOn', false);
    buildBuildTiles();
    if (!thumbCoverWait) thumbCoverWait = startThumbCoverWait(() => { thumbCoverWait = null; });
    if (options.showBuilderCrumbs ? options.showBuilderCrumbs() : true)
      setCrumbs('buildHd', [{ label: 'All projects', onClick: gotoProjects, to: 'projects' }, ...projectCrumbs(PROJECT_STATE.projKey, projectLabel())]);
    enterSurface('builder', escapeKey(() => onBuilderEscape(R.api)));
    syncBuildUrl();
    setDocTitle();
  }

  function stageTileEl(run: StageRun, ctx: StageTileContext): { tile: HTMLElement; isDone: boolean } | null {
    const sequence = SEQUENCE_STATE.SEQ;
    if (!sequence?.steps) return null;
    const { g, start: i, end, steps } = run;
    const n = steps.length;
    const sub = at(sequence.steps, i).title || '';
    const th = ctx.thumbs[g];
    const runs = stageRuns();
    const atRun = runs.findIndex(r => r.g === run.g && r.start === run.start);
    const bomed = !!(BUILDER_DOCS_STATE._deliv?.bom as { occurrences?: unknown } | undefined)?.occurrences;
    const priorVis = new Set(runs.slice(0, Math.max(0, atRun)).flatMap(e => timelineVisible(sequence, at(sequence.steps, e.end), 'finish')));
    const parts = timelineVisible(sequence, at(sequence.steps, end), 'finish').filter((key: string) => {
      const entry = MODEL_STATE.registry.get(key);
      return !!entry && !entry.narrationOnly && !isNarrationDuplicateTarget(key) && inBuild(key) && !priorVis.has(key) && (!bomed || !entry.occId || !!bomItemForOccurrence(entry.occId));
    }).length;
    const node = ctx.progress.groups[g], r = node ? Math.min(node.r, n - 1) : -1;
    const isDone = !!(node && n > 0 && r >= n - 1);
    const isPartial = !!(node && !isDone && r >= 0);
    const seqLocked = !ctx.reachable && !node;
    const isReady = !isDone && !isPartial && !seqLocked;
    const pct = n > 0 ? Math.round(100 * (isDone ? n : Math.max(0, r + 1)) / n) : 0;
    const pv = seqLocked ? 'Locked' : isDone ? labels.replay : isPartial ? labels.resume + ' <span class="pvcount">' + (r + 1) + ' / ' + n + '</span>' : labels.play;
    const tile = tileEl({
      cls: ['stagetile', isReady && 'ready', isDone && 'done', isPartial && 'inprogress', seqLocked && 'seqlocked'].filter(Boolean).join(' '),
      coverCls: 'stagecover', coverStyle: '--stage-progress:' + pct + '%;--stage-segment:' + (100 / Math.max(1, n)).toFixed(4) + '%',
      coverInner: (th ? '<span class="stage-thumb" style="background-image:url(' + th + ')"></span>' : '') + '<span class="bar"></span>',
      ix: String(ctx.index), name: esc(g), chip: isDone ? labels.done : (seqLocked ? 'Locked · ' : '') + n + ' step' + (n === 1 ? '' : 's'),
      meta: esc(sub), facts: parts ? parts + ' part' + (parts === 1 ? '' : 's') : null, pv, data: { grp: g, start: i, end },
    });
    wireTile(tile, () => {
      void (async () => {
        if (seqLocked && await confirmDialog({ title: labels.jumpTitle, message: labels.jumpMessage(g), confirmText: labels.jumpConfirm }) !== 'confirm') return;
        playGroup(g, i, end, resumeFrom(g, i, end, steps) ?? i, steps);
        histPush('preview', { stage: run.id });
      })();
    });
    return { tile, isDone };
  }

  const stageMembersBefore = (group: string): number[] => {
    const runs = stageRuns();
    const idx = runs.findIndex(r => r.g === group);
    return idx < 0 ? [] : runs.slice(0, idx).flatMap(r => r.members.slice());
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
    const built = stageTileEl(run, { thumbs, progress: pr, index: at + 2, reachable });
    return built ? { tile: built.tile, name: run.g, number: at + 2 } : null;
  }

  function ensureTreeForTiles(): void {
    if (MATRIX_STATE.MAT || ST._guideLoadPending || currentTreeFailure()) return;
    const dataset = PROJECT_STATE.DS;
    ST._guideLoadPending = true;
    loadMatrix().then(() => {
      ST._guideLoadPending = false;
      if (SURFACES_STATE.builderOn) buildBuildTiles();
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
    const surfaceIds = currentProjectSurfaceIds();
    const hasGuide = guidedSetup() && hasConfig && MATRIX_STATE.MAT && hasQuestionnaire() && !R.introductionGuides() && surfaceIds.has('builder.guide') && !!projectSurfacePhase('builder.guide');
    const unconfig = hasConfig && !CONFIGURATION_STATE.configured;
    document.body.classList.toggle('preconfig', unconfig);
    let activePhase = unconfig ? (projectSurfacePhase('builder.configure') || projectSurfacePhase('builder.guide')) : projectSurfacePhase('builder.stage-tiles');
    const buildIntro = unconfig ? copyText('builder.page.configure', 'intro', hasGuide ? 'Use guided setup to choose the options that fit your project, or open Configure to choose directly.' : 'Start by configuring your build. Your choices generate the stages, the files and the BOM.') : copyText('builder.page.assemble', 'intro', 'Pick a stage to preview. Each tile plays that part of the build.');
    setPageIntro('buildHd', activePhase || '', phaseIntro(activePhase, buildIntro));
    const sequence = SEQUENCE_STATE.SEQ;
    const unwritten = !!(sequence && Array.isArray(sequence.steps) && !sequence.steps.length);
    const withheld = (!hasConfig || CONFIGURATION_STATE.configured) && (unwritten || pathWithheld());
    const staged = !withheld && !(hasConfig && (!CONFIGURATION_STATE.configured || !hasResolvedBuild())) && !!sequence?.steps;
    renderBuildChoiceStrip('buildChoiceStrip', staged);
    const entry = document.createElement('div');
    entry.className = 'buildentry';
    const appendEntryTile = (cls: string, name: string, meta: string, pv: string, onOpen: () => void, { facts = null, locked = false, lead = false }: { facts?: string | null; locked?: boolean; lead?: boolean } = {}): void => {
      const el = wireTile(tileEl({ cls, name: esc(name), meta: esc(meta), facts: facts ? esc(facts) : null, pv }), onOpen, locked);
      if (lead) el.classList.add('entry-lead');
      entry.appendChild(el);
    };
    if (R.introductionListed()) appendEntryTile('guidetile introtile', tcopy('introduction', 'title', 'Introduction'), tcopy('introduction', 'note', 'What it is, and which build fits'), 'Read', () => {
      R.enterIntroduction();
      histPush('intro');
    });
    const primer = BUILDER_DOCS_STATE.PRIMER;
    if (primer && R.primerAvailable()) appendEntryTile('guidetile primertile', primer.title, 'What to decide, buy and check first', 'Read', () => {
      applyView('primer');
      histPush('primer');
    });
    if (hasGuide) {
      const gs = R.guideTileState();
      appendEntryTile('guidetile', tcopy('guide', 'title', 'Guided setup'), gs ? gs.meta : tcopy('guide', 'note', 'No answers assumed'), gs ? gs.pv : 'Start', () => {
        R.enterGuide();
        histPush('guide');
      }, { facts: gs?.facts || null });
    }
    if (hasConfig) {
      const ct = configureTile({
        title: tcopy('configure', 'title', 'Configure your build'), meta: tcopy('configure', 'note', CONFIGURATION_STATE.configured && MATRIX_STATE.MAT ? 'Review selected options' : CONFIGURE_START_NOTE), facts: '', action: CONFIGURATION_STATE.configured ? 'Reconfigure' : labels.configureStart, onOpen: () => {
          enterConfig();
          histPush('config');
        }
      });
      if (unconfig) ct.classList.add('entry-lead');
      entry.appendChild(ct);
    }
    let entryPlaced = false;
    if (entry.children.length) {
      host.appendChild(entry);
      entryPlaced = true;
    }
    const appendDeliverablesTile = (): void => {
      const delivOffered = deliverables();
      if (delivOffered) ensureDeliverablesTileData();
      const ds = delivOffered ? deliverablesTileState() : null;
      appendEntryTile('delivtile', ds?.title || tcopy('prepare', 'title', 'Download'), ds ? ds.meta : tcopy('prepare', 'note', 'Files, BOM & your config'), delivOffered ? labels.deliverablesOpen : LOCKED_LABEL, () => {
        R.enterDeliverables();
        histPush('deliv');
      }, { facts: ds?.facts || null, locked: !delivOffered, lead: delivOffered && !downloadOpened() });
      if (!entryPlaced) {
        host.appendChild(entry);
        entryPlaced = true;
      }
    };
    const downloadPending = deliverables() && !!PROJECT_STATE.DS?.derived?.bom && !BUILDER_DOCS_STATE._deliv;
    const downloadIssue = deliverables() && (!!BUILDER_DOCS_STATE._deliv?.sourceFailed || (!!BUILDER_DOCS_STATE._deliv && !!bomNativeIssue()));
    if (withheld) {
      const withheldPath = !unwritten;
      const downloadShown = surfaceIds.has('builder.download') || downloadPending || downloadIssue;
      if (withheldPath && hasResolvedBuild() && downloadShown) appendDeliverablesTile();
      if (withheldPath && surfaceIds.has('builder.download') && !downloadOpened()) activePhase = projectSurfacePhase('builder.download') || activePhase;
      const [introId, introFallback] = !downloadShown ? ['builder.page.withheld-path-no-download', WITHHELD_PATH_NO_DOWNLOAD_INTRO]
        : packageWithheld() ? ['builder.page.withheld-path-bom', WITHHELD_PATH_BOM_INTRO] : ['builder.page.withheld-path', WITHHELD_PATH_INTRO];
      setPageIntro('buildHd', activePhase || '', unwritten ? UNWRITTEN_GUIDE_INTRO : copyText(introId, 'intro', introFallback));
      host.appendChild(soonTileEl(!unwritten));
      setProjectJourney(activePhase);
      return;
    }
    if (!staged) {
      setProjectJourney(activePhase);
      return;
    }
    const downloadLocked = !deliverables() && (hasConfig || !!PROJECT_STATE.DS?.derived?.bom);
    if (surfaceIds.has('builder.download') || downloadPending || downloadIssue || downloadLocked) appendDeliverablesTile();
    const thumbs = getThumbs(() => {
      if (SURFACES_STATE.builderOn && !SURFACES_STATE.builderPreview && !SURFACES_STATE.configOn) buildBuildTiles();
    });
    const pr = progForBuild() as { groups: Record<string, { r: number }> };
    persistReconcile();
    const mustDownload = (surfaceIds.has('builder.download') || downloadPending) && !downloadOpened();
    const parts = buildParts();
    const guidePart = parts?.find(p => p.guide);
    const partRows = parts ? partedChoiceRows(compactConfigRows(), parts).parts : [];
    const rowsOf = (part: BuildPart): BuildChoiceRow[] => partRows.find(g => g.part === part)?.rows || [];
    collapsedParts.scope(String(PROJECT_STATE.projKey || '') + '|' + String(currentBuildId() || ''));
    const partSection = (part: BuildPart): HTMLElement => {
      const rows = rowsOf(part);
      return partSectionEl(host, part.label, collapsedParts, rows.length ? strip => renderBuildChoiceStripRows(strip, rows, buildChoiceCellHTML) : undefined);
    };
    let guideBody: HTMLElement | null = null;
    let gi = 0;
    let reachable = !mustDownload;
    let firstOpenPhase: string | null = null;
    let progressPhase: string | null = null;
    let anyStage = false;
    let allDone = true;
    const stageHost = (): HTMLElement => guidePart ? (guideBody ??= partSection(guidePart)) : host;
    const seenStage = new Set<string>();
    stageRuns().forEach(run => {
      const g = run.g;
      gi++;
      if (options.warnDuplicateStage && seenStage.has(g)) console.warn('[progress] non-adjacent duplicate stage name - its progress is shared across runs (per-name store vs per-run tile):', g);
      seenStage.add(g);
      const built = stageTileEl(run, { thumbs, progress: pr, index: gi, reachable });
      if (!built) return;
      anyStage = true;
      if (!built.isDone) {
        allDone = false;
        if (!firstOpenPhase) firstOpenPhase = stagePhase(g);
        reachable = false;
      }
      const node = pr.groups[g];
      if (built.isDone || (node && typeof node.r === 'number' && node.r >= 0)) progressPhase = stagePhase(g);
      stageHost().appendChild(built.tile);
    });
    if (currentStageReleaseView(String(PROJECT_STATE.projKey || '')).comingSoon) {
      allDone = false;
      stageHost().appendChild(soonTileEl());
    }
    if (guidePart && !guideBody && rowsOf(guidePart).length) partSection(guidePart);
    (parts || []).filter(p => p !== guidePart).forEach(part => {
      const own = part.project ? contributorGuideHash(part) : '';
      const body = partSection(part);
      if (own) {
        body.appendChild(wireTile(tileEl({ cls: 'stagetile', coverCls: 'stagecover', name: esc(part.label + ' guide'), meta: esc('Opens its stages for this build'), pv: 'Open' }), () => {
          const url = new URL(location.href);
          url.hash = own;
          history.pushState(null, '', url.toString());
          location.reload();
        }));
        return;
      }
      body.appendChild(Object.assign(document.createElement('p'), { className: 'build-part-note', textContent: 'No assembly guide yet. Its parts and cut files are in Download.' }));
    });
    if (anyStage) activePhase = allDone ? (projectSurfacePhase('builder.verify') || projectSurfacePhase('builder.stage-tiles')) : (progressPhase || firstOpenPhase || projectSurfacePhase('builder.stage-tiles'));
    if (mustDownload && !progressPhase) activePhase = projectSurfacePhase('builder.download') || activePhase;
    setProjectJourney(activePhase);
    const downloadFirstIntro = packageWithheld() ? copyText('builder.page.bom-first', 'intro', 'Review your parts list in Download first. The stages open after it.') : phaseIntro(activePhase, copyText('builder.page.download-first', 'intro', 'Download your package first: the files, the BOM and your configuration. The stages open after it.'));
    setPageIntro('buildHd', activePhase || '', mustDownload && !progressPhase ? downloadFirstIntro : phaseIntro(activePhase, buildIntro));
  }

  const pub = { thumbsSettled, enterBuilder, exitBuilder, stageMembersBefore, buildMembers, currentStageNumber, nextStageTile, buildBuildTiles };
  Object.assign(R, pub, { renderBuildChoiceStrip, markDownloadOpened });
  onContributorArrived(() => { if (SURFACES_STATE.builderOn) buildBuildTiles(); });
  return pub;
}
