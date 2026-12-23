import { projectKeys } from '../core/project-links.js';
import { ST } from '../core/state.js';
import { PLAYER_STATE } from '../core/state-player.js';
import { CONFIGURATION_STATE } from '../core/state-configuration.js';
import { SURFACES_STATE, setSurfaces } from '../core/state-surfaces.js';
import { BUILDER_DOCS_STATE } from '../core/state-builder-docs.js';
import { MATRIX_STATE } from '../core/state-matrix.js';
import { GUIDE_STATE, pages } from '../core/state-guide.js';
import { MODEL_STATE } from '../core/state-model.js';
import { PROJECT_STATE } from '../core/state-project.js';
import { at } from '../core/checked.js';
import { bomItemInSource, bomNativeIssue, configuredBom, generatedPackageFiles, type BomSource } from '../core/bom.js';
import { currentBuildId } from '../core/config-resolve.js';
import { configChoiceRows, meaningfulConfigValue } from '../core/config-summary.js';
import { copyText } from '../core/builder-copy.js';
import { confirmDialog } from '../core/chrome.js';
import { actionDetailsEl, clearEl, escHTML, partCollapse, partSectionEl, PHASES, renderBuildChoiceStripRows, setJourney as showJourney, setPageIntro, tileEl, wireActionTile as wireTile, type PhaseName } from '../core/primitives.js';
import { hasQuestionnaire } from '../core/questionnaire.js';
import { pagePhase, persistReconcile, progForBuild, resumeFrom } from '../core/store.js';
import { currentStageReleaseView, partnerStageReleaseView } from '../core/stage-release.js';
import { LOCKED_LABEL, WITHHELD_PATH_INTRO, WITHHELD_PATH_BOM_INTRO, WITHHELD_PATH_NO_DOWNLOAD_INTRO, WITHHELD_PATH_NOTE, WITHHELD_PATH_TITLE } from '../core/deploy-flags.js';
import { isPhaseSurfaceWithheldForBuild, projectSurfacePhase } from '../core/phase-surfaces.js';
import { showLoadingOverlay } from '../core/status-chrome.js';
import { hideLoadOverlayAfterSettled } from '../core/boot.js';
import { cfgCode, esc, listPhrase } from '../core/util.js';
import { dimensionApplies, effectiveDimensionValues, matrixDimensions } from '../core/dimensions.js';
import { fieldInBuild, matrixTabs, tabIncludeField, type MatrixDimension } from '../core/build-lanes.js';
import { projectCrumbs, selectorBuildParts, type BuildPart } from '../core/project-selector.js';
import { currentBuild, type BuildProject } from '../core/build-projects.js';
import { standsOf } from '../core/build-scene.js';
import { memberConfig } from '../core/pairs.js';
import { guideOfPartner } from '../core/open-guide.js';
import { narrates } from '../core/smart-descriptor.js';
import { thumbnailUrl } from '../core/project-thumbnail-sidecar.js';
import { builderRouteUrl, readBuilderRoute, uniqueStageSlugs } from '../core/builder-route.js';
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
  files?: number | string | null;
  lines?: number | string | null;
  kits?: number | string | null;
  kitRows?: number | string | null;
  preflight?: number | string | null
}
interface GuideSection { part: BuildPart | null; project: string; partner: PartnerGuide | null; runs: StageRun[]; state: 'unwritten' | 'withheld' | 'refused' | 'open'; soon: boolean }
interface PartnerGuide { project: string; own: BuildProject; open: BuildGuide; runs: StageRun[]; hidden: ReadonlySet<string>; comingSoon: boolean }
interface StageTileContext {
  thumbs: Record<string, string>;
  progress: { groups: Record<string, { r: number }> };
  index: number;
  reachable: boolean;
  partner?: PartnerGuide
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
const buildProjects = (): string => MATRIX_STATE.MAT?.combination?.members.map(member => member.id).join('+') || PROJECT_STATE.projKey || '';
const downloadKey = (project = buildProjects(), build = currentBuildId() || ''): string => 'monolith.builder.download-opened:' + project + ':' + build;
const downloadOpened = (): boolean => {
  try {
    const builds = projectKeys(currentBuildId() || '');
    return projectKeys(buildProjects()).some(id => builds.some(build => localStorage.getItem(downloadKey(id, build)) === '1'));
  } catch (_) {
    return false;
  }
};
const markDownloadOpened = (): void => { try { localStorage.setItem(downloadKey(), '1'); } catch (_) {} };
const soonTileEl = (withNote = true): HTMLElement => wireTile(tileEl({ cls: 'soontile', coverCls: 'stagecover', name: esc(tcopy('withheld-path', 'title', WITHHELD_PATH_TITLE)), meta: withNote ? esc(tcopy('withheld-path', 'note', WITHHELD_PATH_NOTE)) : '', pv: LOCKED_LABEL }), () => {}, true);

export function projectChoiceRows(project = ''): BuildChoiceRow[] {
  const c = MATRIX_STATE.MAT?.combination, member = c?.members.find(({ id }) => id === project), matrix = member?.matrix ?? MATRIX_STATE.MAT;
  const cfg = c && member ? memberConfig(c, member, CONFIGURATION_STATE.treeCfg ?? {}) : { ...CONFIGURATION_STATE.treeCfg }, dims = appliedDimensions().filter(dim => !member || matrixDimensions(member.matrix, project).some(own => own.id === dim.id && dimensionApplies(own, cfg) && fieldInBuild(member.matrix, own, cfg)));
  const rows = buildChoiceRows(configChoiceRows(matrix, cfg), cfg, effectiveDimensionValues(MATRIX_STATE.MAT, CONFIGURATION_STATE.cfgSize, CONFIGURATION_STATE.treeCfg), dims);
  const [a, b] = dims.length === 2 && (dims[0]?.unit || '') === (dims[1]?.unit || '') ? dims.map(dim => rows.find(row => row.id === dim.id)) : [];
  if (a && b) {
    const x = String(a.mobileValue);
    const y = String(b.mobileValue);
    const value = x + ' \u00d7 ' + y + (dims[0]?.unit ? ' ' + dims[0].unit : '');
    rows.splice(rows.indexOf(a), 1);
    rows.splice(rows.indexOf(b), 1);
    rows.unshift({ id: 'size', label: 'Build size', shortLabel: 'Size', value, shortValue: value, mobileValue: x + '\u00d7' + y, titleValue: value });
  }
  const included = matrixTabs(matrix).filter(tab => {
    const inc = tabIncludeField(matrix, tab);
    return !!inc && String(cfg[inc] ?? '') !== 'N';
  }).map(tab => tab.label);
  if (included.length) {
    const value = listPhrase(included);
    rows.unshift({ id: 'parts', label: 'Parts', shortLabel: 'Parts', value, shortValue: value, mobileValue: value, titleValue: value });
  }
  return selectOverviewChoiceRows(rows, ['parts', 'size'], rows.length);
}

function renderChoiceStripHost(host: HTMLElement, ready: boolean, sectioned: boolean): void {
  const parts = buildParts();
  const groups = !ready || (parts && sectioned) ? [] : (parts ?? [null]).map(part => ({ label: part?.label ?? '', rows: projectChoiceRows(part?.project) })).filter(({ rows }) => rows.length);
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

function startThumbCoverWait(onDone: () => void): Promise<void> | null {
  const cache = ST._thumbCache;
  if (!(CONFIGURATION_STATE.configured && cache?.running && !cache.complete)) return null;
  const startedAt = Date.now();
  showLoadingOverlay();
  const overlay = document.getElementById('loadOverlay');
  const text = overlay?.querySelector<HTMLElement>('.lo-txt');
  const bar = overlay?.querySelector<HTMLElement>('.lo-bar span');
  const total = document.querySelectorAll('#buildTiles .stagetile:not([data-guide])').length, track = bar?.parentElement;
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

const closed = (project: string): boolean => standsOf(currentBuild()).lost.has(project);
function partnerGuide(project: string): PartnerGuide | null {
  const build = currentBuild(), own = build.projects.find(({ id }) => id === project), open = own && guideOfPartner(build, own);
  if (!own || !open) return null;
  const { hidden, comingSoon } = partnerStageReleaseView(project, open);
  return { project, own, open, hidden, comingSoon, runs: runsOf(open.pages, hidden) };
}
function partnerStageUrl({ project, runs }: PartnerGuide, run: StageRun): string {
  const route = readBuilderRoute(location), url = new URL(builderRouteUrl({ ...route, code: cfgCode() || route.code, view: 'preview', stage: uniqueStageSlugs(runs.map(({ g }) => g)).get(run.g) || run.id, step: 0 }, { href: location.href, preserveBuilder: true }));
  url.searchParams.set('guide', project);
  return url.toString();
}

export function createStagesScreen(R: ReaderContext) {
  const { options, $, enterSurface, exitSurface, escapeKey, loadMatrix, enterConfig, playGroup, getThumbs, getStageThumb, storedCovers,
    setDocTitle, syncBuildUrl, projectLabel, onBuilderEscape, packageWithheld, offeredFileParts, guidedSetup, deliverables,
    pathWithheld, labels, setCrumbs, hasResolvedBuild, hasProjectConfig, currentProjectSurfaceIds,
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
  const buildMembers = (): number[] => stageRuns().flatMap(run => run.members);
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

  function stageTileEl(run: StageRun, ctx: StageTileContext): { tile: HTMLElement; isDone: boolean } {
    const { g, start: i, end, steps } = run;
    const n = steps.length;
    const th = ctx.thumbs[g];
    const { partner } = ctx, shown = partner?.open.pages ?? pages(), registry = partner?.own.registry ?? MODEL_STATE.registry, bom = (partner ? deliverables() && partner.own.bom : BUILDER_DOCS_STATE._deliv?.bom) as BomSource | undefined, bomed = !!(bom as { occurrences?: unknown } | undefined)?.occurrences;
    const before = new Set((partner?.runs ?? stageRuns()).filter(r => r.end < i).flatMap(r => at(shown, r.end).shows));
    const { descriptors } = (partner?.own.smartObjects ?? {}) as { descriptors?: Parameters<typeof narrates>[1] };
    const parts = at(shown, end).shows.filter(key => {
      const entry = registry.get(key) ?? partner?.open.guide.drawn.flatMap(thing => thing.key === key ? [{ narrationOnly: narrates(thing, descriptors), occId: '' }] : [])[0];
      return !!entry && !entry.narrationOnly && !before.has(key) && (!bomed || !entry.occId || !!bomItemInSource(entry.occId, bom));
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
      meta: esc(at(shown, i).title), facts: parts ? parts + ' part' + (parts === 1 ? '' : 's') : null, pv, data: { grp: g, start: i, end, ...(partner ? { guide: partner.project } : {}) },
    });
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
    return (buildParts() ?? [null]).map(part => {
      const project = part?.project ?? String(PROJECT_STATE.projKey || ''), beside = !!part && !part.guide, partner = beside ? partnerGuide(project) : null;
      const written = (beside ? currentBuild().projects.find(({ id }) => id === project)?.guide : GUIDE_STATE.GUIDE)?.pages.length;
      const withheld = beside ? isPhaseSurfaceWithheldForBuild('builder.stage-preview', project, partner?.open.build.config) : pathWithheld();
      return { part, project, partner, runs: beside ? partner?.runs ?? [] : stageRuns(), soon: beside ? !!partner?.comingSoon : currentStageReleaseView(project).comingSoon,
        state: !written ? 'unwritten' : withheld ? 'withheld' : part && closed(project) ? 'refused' : 'open' };
    });
  }
  function downloadState(): 'open' | 'failed' | 'locked' | '' {
    const listed = !!PROJECT_STATE.DS?.derived?.bom, docs = BUILDER_DOCS_STATE._deliv;
    if (!deliverables()) return hasProjectConfig() || listed ? 'locked' : '';
    if (currentProjectSurfaceIds().has('builder.download') || (listed && !docs)) return 'open';
    return docs && (docs.sourceFailed || bomNativeIssue()) ? 'failed' : '';
  }
  function onlyWayOn(): 'config' | 'deliv' | null {
    const choices = hasProjectConfig();
    if ((choices && !MATRIX_STATE.MAT) || R.introductionListed() || R.primerAvailable() || questionsListed()) return null;
    if (choices && !CONFIGURATION_STATE.configured) return 'config';
    if ((choices && !hasResolvedBuild()) || !['open', 'failed'].includes(downloadState())) return null;
    return guideSections().some(({ state, runs }) => state === 'refused' || (state === 'open' && runs.length > 0)) ? null : 'deliv';
  }
  function journeyPhases(): PhaseName[] {
    const planned = R.introductionListed() || R.primerAvailable() || questionsListed();
    const guided = guideSections().some(({ state, runs, part, partner }) => state === 'open' && (runs.length > 0 || (part?.guide === false && !partner)));
    return PHASES.filter(phase => phase === 'Plan' ? planned : phase === 'Configure' ? hasProjectConfig() : phase === 'Download' ? !!downloadState() : guided);
  }
  const setJourney = (active: string): void => { showJourney(active, journeyPhases()); };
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
    let activePhase = unconfig ? (projectSurfacePhase('builder.configure') || projectSurfacePhase('builder.guide')) : projectSurfacePhase('builder.stage-tiles');
    const buildIntro = unconfig ? copyText('builder.page.configure', 'intro', hasGuide ? 'Use guided setup to choose the options that fit your project, or open Configure to choose directly.' : 'Start by configuring your build. Your choices generate the stages, the files and the BOM.') : copyText('builder.page.assemble', 'intro', 'Pick a stage to preview. Each tile plays that part of the build.');
    setPageIntro('buildHd', activePhase || '', phaseIntro(activePhase, buildIntro));
    const { GUIDE: guide } = GUIDE_STATE;
    const unwritten = !!guide && !guide.pages.length;
    const parts = buildParts();
    const withheld = !parts && (!hasConfig || CONFIGURATION_STATE.configured) && (unwritten || pathWithheld());
    const staged = !withheld && !(hasConfig && (!CONFIGURATION_STATE.configured || !hasResolvedBuild())) && (!!guide || !!parts);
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
    if (hasConfig) appendEntryTile('cfgtile', tcopy('configure', 'title', 'Configure your build'), tcopy('configure', 'note', CONFIGURATION_STATE.configured && MATRIX_STATE.MAT ? 'Review selected options' : CONFIGURE_START_NOTE), CONFIGURATION_STATE.configured ? 'Reconfigure' : labels.configureStart, () => {
      enterConfig();
      histPush('config');
    }, { lead: unconfig });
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
    if (withheld) {
      const downloadShown = download === 'open' || download === 'failed';
      if ((!hasConfig || hasResolvedBuild()) && downloadShown) appendDeliverablesTile();
      if (download === 'open' && !downloadOpened()) activePhase = projectSurfacePhase('builder.download') || activePhase;
      const [introId, introFallback] = !downloadShown ? ['builder.page.withheld-path-no-download', WITHHELD_PATH_NO_DOWNLOAD_INTRO]
        : packageWithheld() ? ['builder.page.withheld-path-bom', WITHHELD_PATH_BOM_INTRO] : ['builder.page.withheld-path', WITHHELD_PATH_INTRO];
      setPageIntro('buildHd', activePhase || '', copyText(introId, 'intro', introFallback));
      host.appendChild(soonTileEl(!unwritten));
      setJourney(activePhase);
      return;
    }
    if (!staged) {
      setJourney(activePhase);
      return;
    }
    if (download) appendDeliverablesTile();
    const thumbs = !pages().length || pathWithheld() || closed(PROJECT_STATE.projKey || '') ? {} : getThumbs(() => {
      if (SURFACES_STATE.builderOn && !SURFACES_STATE.builderPreview && !SURFACES_STATE.configOn) buildBuildTiles();
    });
    persistReconcile();
    const mustDownload = download === 'open' && !downloadOpened();
    collapsedParts.scope(buildProjects() + '|' + String(currentBuildId() || ''));
    let firstOpenPhase: string | null = null;
    let progressPhase: string | null = null;
    let anyStage = false;
    let allDone = true;
    const sections = guideSections();
    const noteEl = (text: string): HTMLElement => Object.assign(document.createElement('p'), { className: 'build-part-note', textContent: text });
    for (const { part, project, partner, runs, state, soon } of [...sections.filter(section => section.state !== 'unwritten'), ...sections.filter(section => section.state === 'unwritten')]) {
      const rows = part ? projectChoiceRows(part.project) : [];
      const body = part ? partSectionEl(host, part.label, collapsedParts, rows.length ? strip => renderBuildChoiceStripRows(strip, rows, buildChoiceCellHTML) : undefined) : host;
      if (part && state === 'unwritten') {
        body.appendChild(noteEl('No assembly guide yet. Its parts and cut files are in Download.'));
        continue;
      }
      if (state === 'withheld') {
        allDone = false;
        body.appendChild(soonTileEl());
        continue;
      }
      if (state === 'refused') {
        body.appendChild(noteEl('These projects do not fit together with the chosen options, so this guide is closed. Change them in Configure.'));
        continue;
      }
      const groups = progForBuild({ project, open: partner?.open ?? GUIDE_STATE.OPEN }).groups, shown = partner?.open.pages ?? pages();
      const covers = partner ? storedCovers(project, partner.open) : thumbs, picture = partner?.own.ds.base ? thumbnailUrl(partner.own.ds.base, 0) : '';
      let reachable = !mustDownload;
      runs.forEach((run, index) => {
        const phase = pagePhase(at(shown, run.start)), node = groups[run.g];
        const built = stageTileEl(run, { thumbs: partner && !covers[run.g] && picture ? { [run.g]: picture } : covers, progress: { groups }, index: index + 1, reachable, ...(partner ? { partner } : {}) });
        anyStage = true;
        if (!built.isDone) {
          allDone = false;
          firstOpenPhase ??= phase;
          reachable = false;
        }
        if (built.isDone || (node && node.r >= 0)) progressPhase = phase;
        body.appendChild(built.tile);
      });
      if (soon) {
        allDone = false;
        body.appendChild(soonTileEl());
      }
      if (part && !runs.length && !soon) body.appendChild(noteEl('No assembly guide for these options yet. Its parts and files are in Download.'));
    }
    if (anyStage) activePhase = allDone ? (projectSurfacePhase('builder.verify') || projectSurfacePhase('builder.stage-tiles')) : (progressPhase || firstOpenPhase || projectSurfacePhase('builder.stage-tiles'));
    if (mustDownload && !progressPhase) activePhase = projectSurfacePhase('builder.download') || activePhase;
    setJourney(activePhase);
    const downloadFirstIntro = packageWithheld() ? copyText('builder.page.bom-first', 'intro', 'Review your parts list in Download first. The stages open after it.') : phaseIntro(activePhase, copyText('builder.page.download-first', 'intro', 'Download your package first: the files, the BOM and your configuration. The stages open after it.'));
    setPageIntro('buildHd', activePhase || '', mustDownload && !progressPhase ? downloadFirstIntro : phaseIntro(activePhase, buildIntro));
  }

  const pub = { thumbsSettled, enterBuilder, openProject, redrawProject, exitBuilder, stageMembersBefore, stageRuns, buildMembers, currentStageNumber, nextStageTile, buildBuildTiles };
  Object.assign(R, pub, { renderBuildChoiceStrip, markDownloadOpened, onlyWayOn, setJourney });
  return pub;
}
