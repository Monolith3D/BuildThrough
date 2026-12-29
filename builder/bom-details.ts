import { ST } from '../core/state.js';
import { BUILDER_DOCS_STATE } from '../core/state-builder-docs.js';
import { MODEL_STATE } from '../core/state-model.js';
import { PROJECT_STATE } from '../core/state-project.js';
import { categoryDisplayName, orderingWords, partDescription } from '../core/part-names.js';
import { bomDonorId, bomDonorOptions, bomIdentity, bomItemInSource, bomOrdering, bomRowNames, bomSections, bomTickDescription, bundledDisplayName, configuredBom, currentBomRows, itemDisplayName, manifestParts, openBomMember, partnerBomMember, REUSED_CATEGORY, type BomItem, type BomMember } from '../core/bom.js';
import { isLeftOut } from '../core/build-projects.js';
import { guideOfPartner } from '../core/open-guide.js';
import { resolveBomPreviewKeys } from '../core/project-plugins.js';
import { catalogueDetail, type CatalogueRecord, type CatalogueSnapshot } from '../core/catalogue.js';
import { escHTML, externalLinkHTML } from '../core/primitives.js';
import { occurrenceRegistryKey } from '../core/util.js';
import { flagHTML, stripFlags, type FlagSubject } from '../core/flags.js';
import { inBuild } from '../core/in-build.js';
import type { BuilderRegistryEntry } from '../core/state.js';

interface BomDetailLink { label: string; url: string; meta: string }
export interface BomDetail {
  kind: 'part' | 'product';
  title: string;
  specification: string;
  description: string;
  notes: string[];
  offers: BomDetailLink[];
  github: BomDetailLink[]
}
export interface BomRowFound {
  row: BomItem;
  category: string;
  kitName: string;
  kitId?: string;
  section?: string;
  total: number
}
type Registry = ReadonlyMap<string, BuilderRegistryEntry>;
export interface BomPreviewUnit { ids: readonly string[]; registry: Registry }
interface BomPreviewIndex { unitFor(row: BomItem): BomPreviewUnit | null }
interface BomDetailOptions {
  name: string;
  detail: BomDetail | null;
  preview: boolean;
  inKit: boolean;
  origin?: string;
  kitName?: string;
  offers?: readonly BomDetailLink[];
  order?: string;
  links?: readonly BomDetailLink[];
  rowNote?: string;
  row?: Pick<BomItem, 'uses' | 'unit' | 'donor'>;
  flag?: LinkFlag
}

const clean = (v: unknown): string => typeof v === 'string' ? v.trim() : '';
const comparable = (v: string): string => v.toLowerCase().replace(/\s+/g, ' ').trim();
const NO_PREVIEW: BomPreviewIndex = { unitFor: () => null };

export const ownerProjectId = (): string => String(PROJECT_STATE.DS?.id || PROJECT_STATE.projKey);
export function bomRowDetails(row: BomItem) {
  const ordering = bomOrdering(row), names = bomRowNames(row), name = row.name ?? '';
  const { says, order } = orderingWords(bundledDisplayName(name, names), ordering, row.quantity, partDescription(name, names));
  const offer = ordering?.url ? [{ url: ordering.url, title: ordering.seller || '' }] : [];
  const notes = [offer.length ? '' : order, says, row.description, row.note].filter(Boolean).join(' · ');
  return { notes, offer, order };
}

export const bomDetailLinks = (links: readonly { title?: string; url: string }[]): BomDetailLink[] => links.map(s => ({ label: s.title || 'Source', url: s.url, meta: '' }));
const bomRowPlace = (row: BomItem, owner = ''): [string, string] => [row.project || owner, row.kit ? 'kit:' + row.kit.id : (row.componentId || row.geomId ? bomIdentity(row) : row.name || '')];
export const bomRowKey = (category: string, row: BomItem, kitId = '', owner = ''): string => JSON.stringify([kitId, category, ...bomRowPlace(row.sources?.[0] ?? row, owner)]);

export function bomSheetRow(cat: string, it: BomItem, kitId: string, owner: string) {
  const name = itemDisplayName(cat, it.name ?? '', bomRowNames(it));
  const qty = it.quantity == null ? '' : it.quantity + (it.unit ? ' ' + it.unit : 'x');
  const tickText = it.kit ? it.name ?? '' : name + [it.perKit ? it.perKit + ' per kit' : '', bomTickDescription(it), it.note].filter(Boolean).map(String).join(' - ');
  return { name, qty, tickText, key: bomRowKey(cat, it, kitId, owner) };
}

function sheetChecks(categories: ReturnType<typeof configuredBom>, owner: string) {
  const checks: [string, string][] = [];
  for (const [cat, items] of categories) {
    const heading = categoryDisplayName(cat, bomRowNames(items[0])).trim();
    const add = (item: BomItem, kitId = '') => {
      const { qty, tickText, key } = bomSheetRow(cat, item, kitId, owner);
      checks.push([[heading, tickText.trim(), qty.trim()].join(' | '), key]);
    };
    for (const item of items) {
      add(item);
      if (item.kit) for (const member of item.kit.items) add(member, item.kit.id);
    }
  }
  return checks;
}

export function ambiguousSheetRows(): Set<string> {
  const donors = bomDonorOptions(), ambiguous = new Set<string>(), rows = currentBomRows(), joined = rows.some(({ section }) => section);
  if (!donors.length && !joined) return ambiguous;
  const owner = ownerProjectId(), selected = bomDonorId();
  const onSheet = new Map(sheetChecks(configuredBom(rows), owner));
  const compare = (categories: ReturnType<typeof configuredBom>) => {
    for (const [saved, key] of sheetChecks(categories, owner)) {
      const current = onSheet.get(saved);
      if (current && current !== key) ambiguous.add(current);
    }
  };
  for (const donor of ['', ...donors.map(d => d.id)]) {
    if (donor !== selected) compare(configuredBom(rows, donor));
    if (joined) compare(bomSections(rows, donor).flatMap(({ categories }) => categories));
  }
  return ambiguous;
}

export function flaggedRowKey(key: string, lines: Iterable<readonly [string, BomItem | undefined]>, owner = ownerProjectId()): string {
  const [kitId, category, project, item] = JSON.parse(key) as string[];
  let found = '', best = -1;
  for (const [line, row] of lines) {
    if (line === key) return key;
    const [kit, cat, ...place] = JSON.parse(line) as string[];
    const places = row?.sources?.map(source => bomRowPlace(source, owner)) ?? [place];
    if (!places.some(([p, i]) => p === project && i === item)) continue;
    const near = (kit === kitId ? 4 : 0) + ((cat === REUSED_CATEGORY) === (category === REUSED_CATEGORY) ? 2 : 0) + (cat === category ? 1 : 0);
    if (near > best) [found, best] = [line, near];
  }
  return found;
}

const rowFacts = (row: BomItem, category: string, kitId: string, own = row.sources?.[0] ?? row): NonNullable<FlagSubject['about']> => ({ project: String(own.project || ownerProjectId()), category, componentId: own.componentId || '', item: row.kit ? row.kit.id : bomIdentity(own), kit: kitId, quantity: Number(row.quantity) || 0, part: String(row.name || '') });
export const rowSubject = (key: string, row: BomItem, name: string, category: string, kitId = ''): FlagSubject =>
  ({ surface: 'bom_row', spot: 'row:' + key, label: name, everyBuild: true, about: rowFacts(row, category, kitId) });
export const linkFlag = (key: string, row: BomItem, name: string, category: string, kitId = ''): LinkFlag => link =>
  flagHTML({ surface: 'bom_shop_link', spot: 'link:' + JSON.stringify([key, link.url, link.meta]), label: name + ', ' + link.label, everyBuild: true, about: { ...rowFacts(row, category, kitId), link: link.url, shop: link.label, variant: link.meta } }, { room: '.bomdrawer-in' });

export function safeHttpUrl(value: unknown): string {
  const text = clean(value);
  if (!text) return '';
  try {
    const url = new URL(text);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

export function bomRowRecord(snapshot: CatalogueSnapshot | null, ownerProject: string, row: BomItem): CatalogueRecord | null {
  const found = new Map((row.sources ?? [row]).flatMap(source => { const own = catalogueRecordFor(snapshot, ownerProject, source); return own ? [[own.id, own] as const] : []; }));
  const [first = null, ...others] = found.values(), all = first ? [first, ...others] : [];
  return first && others.length ? { ...first, offers: all.flatMap(({ offers }) => offers), githubSources: all.flatMap(({ githubSources }) => githubSources), resources: all.flatMap(({ resources }) => resources) } : first;
}
export function catalogueRecordFor(snapshot: CatalogueSnapshot | null, ownerProject: string, row: BomItem): CatalogueRecord | null {
  const projectId = snapshot ? String(row.project || ownerProject || '') : '';
  if (!snapshot || !projectId) return null;
  if (row.kit) return catalogueDetail(snapshot, projectId, { kit: { id: row.kit.id } });
  const own = row.componentId ? catalogueDetail(snapshot, projectId, { componentId: row.componentId }) : null;
  if (own) return own;
  const folded = new Map<string, CatalogueRecord>();
  for (const id of row.mergedFrom || []) {
    const rec = id ? catalogueDetail(snapshot, projectId, { componentId: id }) : null;
    if (rec) folded.set(rec.id, rec);
  }
  return folded.size === 1 ? [...folded.values()][0] ?? null : null;
}

function detailLinks<T extends { label: string; url: string }>(list: readonly T[] | undefined, meta: (link: T) => string): BomDetailLink[] {
  const seen = new Set<string>(), out: BomDetailLink[] = [];
  for (const link of list || []) {
    const url = safeHttpUrl(link.url);
    const label = clean(link.label);
    const facts = meta(link);
    const key = JSON.stringify([url, label, facts]);
    if (!url || !label || seen.has(key)) continue;
    seen.add(key);
    out.push({ label, url, meta: facts });
  }
  return out;
}

export function bomDetail(record: CatalogueRecord | null, rowName: string): BomDetail | null {
  if (!record) return null;
  const name = clean(record.name);
  const detail: BomDetail = {
    kind: record.kind === 'product' ? 'product' : 'part',
    title: name && comparable(name) !== comparable(rowName) ? name : '',
    specification: clean(record.specification), description: clean(record.description),
    notes: (record.notes || []).map(clean).filter(Boolean),
    offers: detailLinks(record.offers, o => [clean(o.region), clean(o.variant), clean(o.packSize)].filter(Boolean).join(' · ')),
    github: detailLinks(record.githubSources, () => ''),
  };
  return detail.title || detail.specification || detail.description || detail.notes.length || detail.offers.length || detail.github.length ? detail : null;
}

export function safeBomPreviews(tag = '[bom details]'): BomPreviewIndex {
  if (!ST.renderer || document.body.classList.contains('bootfailed')) return NO_PREVIEW;
  try { return bomPreviewIndex(); } catch (error) {
    console.warn(tag, error);
    return NO_PREVIEW;
  }
}

function projectUnits({ source, manifest, occurrences }: Pick<BomMember, 'source' | 'manifest' | 'occurrences'>, registry: Registry, holds: (key: string) => boolean): (row: BomItem) => string[] {
  const byItem = new Map<string, Map<string, string[]>>();
  const add = (item: string, unit: string, id: string): void => {
    let units = byItem.get(item);
    if (!units) {
      units = new Map();
      byItem.set(item, units);
    }
    const bodies = units.get(unit);
    if (bodies) bodies.push(id); else units.set(unit, [id]);
  };
  const mapped = !!source?.occurrences && typeof source.occurrences === 'object';
  const parts = mapped ? null : new Map(manifestParts(manifest).map(part => [String(part.occId || '').trim(), part] as const));
  for (const raw of occurrences) {
    const id = String(raw || '').replace(/^occ\|/, '').trim();
    if (!id) continue;
    if (mapped) {
      const hit = bomItemInSource(id, source);
      if (hit) add(hit.item, hit.unit, id);
      continue;
    }
    const part = parts?.get(id), item = part ? bomIdentity(part) : '';
    if (item) add(item, id, id);
  }
  const drawn = (key: string): boolean => {
    const e = registry.get(key);
    return !!e && !e.narrationOnly && Array.isArray(e.meshes) && e.meshes.length > 0;
  };
  return row => {
    if (row.preview) return row.preview.filter(key => drawn(key) && holds(key)).slice(0, 1);
    const pluginKeys = resolveBomPreviewKeys(row, registry);
    if (pluginKeys !== null) return pluginKeys;
    const id = bomIdentity(row), base = id.includes('@') ? id.slice(0, id.indexOf('@')) : '';
    const keys = new Set([id, base, ...(row.mergedFrom || []).map(m => bomIdentity({ componentId: m }))].filter(Boolean));
    for (const key of keys) for (const bodies of byItem.get(key)?.values() || []) if (bodies.length && bodies.every(id => drawn(occurrenceRegistryKey(id)))) return bodies;
    return [];
  };
}

export function bomPreviewIndex(registry: Registry = MODEL_STATE.registry): BomPreviewIndex {
  const projects = new Map<string, { registry: Registry; find: (row: BomItem) => string[] } | null>();
  const open = (id: string) => {
    if (id) {
      const partner = partnerBomMember(id);
      if (!partner) return null;
      const { member, build, project } = partner, guide = guideOfPartner(build, project), out = member.leftOut ?? new Set<string>();
      return { registry: project.registry, find: projectUnits(member, project.registry, key => project.registry.get(key)?.smartObject ? guide?.holds(key) === true : !isLeftOut(out, key)) };
    }
    let occurrences: Iterable<string> = [];
    try { occurrences = openBomMember().occurrences; } catch {}
    return { registry, find: projectUnits({ source: BUILDER_DOCS_STATE._deliv?.bom ?? null, manifest: MODEL_STATE.MANIFEST, occurrences }, registry, inBuild) };
  };
  return {
    unitFor(row) {
      for (const source of row.sources ?? [row]) {
        if (source.kit) continue;
        const id = source.project || '', project = projects.has(id) ? projects.get(id) : open(id);
        projects.set(id, project ?? null);
        const ids = project?.find(source) ?? [];
        if (project && ids.length) return { ids, registry: project.registry };
      }
      return null;
    },
  };
}

type LinkFlag = (link: BomDetailLink) => string;
const linkSectionHtml = (title: string, links: readonly BomDetailLink[], flag: LinkFlag = () => '', order = ''): string => !links.length ? ''
  : '<section class="bomdrawer-sec"><h4 class="t-section--sm">' + escHTML(title) + '</h4><ul class="bomdrawer-links">'
  + links.map(l => '<li>' + externalLinkHTML(l.url, l.label) + flag(l) + (l.meta ? '<span class="bomdrawer-meta">' + escHTML(l.meta) + '</span>' : '') + '</li>').join('') + '</ul>' + (order ? '<p class="bomdrawer-order delivnote">' + escHTML(order) + '</p>' : '') + '</section>';
const detailTextHtml = (detail: BomDetail | null, lead = '', after = ''): string => {
  const text = lead + (!detail ? '' : (detail.title ? '<div class="bomdrawer-name">' + escHTML(detail.title) + '</div>' : '')
    + (detail.specification ? '<div class="bomdrawer-spec">' + escHTML(detail.specification) + '</div>' : '')
    + (detail.description ? '<p class="bomdrawer-desc delivnote">' + escHTML(detail.description) + '</p>' : '')
    + (detail.notes.length ? '<ul class="bomdrawer-notes">' + detail.notes.map(n => '<li class="delivnote">' + escHTML(n) + '</li>').join('') + '</ul>' : '')) + after;
  return text ? '<div class="bomdrawer-text">' + text + '</div>' : '';
};
const detailLinksHtml = (detail: BomDetail | null, buyTitle: string, flag?: LinkFlag, offers: readonly BomDetailLink[] = [], order = ''): string => linkSectionHtml(buyTitle, [...detail?.offers ?? [], ...offers.filter(({ url }) => !detail?.offers.some(known => known.url === url))], flag, order) + linkSectionHtml('GitHub source', detail?.github ?? [], flag);

const usesHtml = ({ uses = [], unit = '', donor = '' }: Pick<BomItem, 'uses' | 'unit' | 'donor'> = {}, kitName = '', own = kitName || donor): string => !uses.length ? '' : '<section class="bomdrawer-uses"><h4 class="t-section--sm">Used in</h4><ul>'
  + uses.map(({ label, quantity, from, inKit }) => '<li' + (from !== own ? ' class="is-covered"' : '') + '><span class="qty">' + (quantity == null ? '' : escHTML(unit ? quantity + ' ' + unit : quantity + 'x')) + '</span><span>' + escHTML(label) + (from !== own ? '<span class="delivnote">' + escHTML(from ? (inKit ? 'Part of the ' : '') + from : 'Bought separately') + '</span>' : '') + '</span></li>').join('') + '</ul></section>';

export function bomDetailHtml(o: BomDetailOptions, surface: 'dialog' | 'drawer' = 'dialog'): string {
  const text = detailTextHtml(o.detail, o.rowNote ? '<p class="bomdrawer-desc delivnote">' + escHTML(o.rowNote) + '</p>' : '', usesHtml(o.row, o.kitName));
  const identify = (o.preview ? '<div class="bomdrawer-preview"><canvas class="bomdrawer-canvas" role="img" aria-label="' + escHTML('3D view of ' + o.name) + '"></canvas></div>' : '') + text;
  const from = o.kitName ? 'Part of the ' + o.kitName : o.origin || '';
  const origin = from ? '<section class="bomdrawer-sec"><h4 class="t-section--sm">Source</h4><p class="bomdrawer-origin delivnote">' + escHTML(from) + '</p></section>' : '';
  const title = o.inKit ? 'Sold separately' : surface === 'dialog' && o.offers?.length ? 'Where to buy' : 'Buy this part';
  const buying = detailLinksHtml(o.detail, title, o.flag, o.offers, o.offers?.length ? o.order : '');
  const sources = (surface === 'dialog' ? origin + buying : buying || origin) + linkSectionHtml('Files', o.links || [], o.flag);
  return (identify ? '<div class="bomdrawer-id">' + identify + '</div>' : '') + (sources ? '<div class="bomdrawer-src">' + sources + '</div>' : '');
}

export const bomDrawerHtml = (o: BomDetailOptions & { id: string; labelId: string }): string =>
  '<tr class="bomdrawer" id="' + escHTML(o.id) + '"><td colspan="3"><div class="bomdrawer-in" role="region" aria-labelledby="' + escHTML(o.labelId) + '">' + bomDetailHtml(o, 'drawer') + '</div></td></tr>';

export const guideSource = (row: BomItem, item: string): BomItem | undefined => (row.sources ?? [row]).find(source => !source.project && bomIdentity(source) === item);
export function bomRowForItem(categories: ReadonlyArray<readonly [string, readonly BomItem[]]>, item: string, category = ''): BomRowFound | null {
  const found: BomRowFound[] = [];
  for (const [cat, rows] of categories) for (const row of rows) {
    if (row.kit) {
      for (const member of row.kit.items) if (guideSource(member, item)) found.push({ row: member, category: 'kit', kitName: String(row.name || ''), kitId: row.kit.id, section: cat, total: 0 });
    }
    else if (guideSource(row, item)) found.push({ row, category: cat, kitName: '', total: 0 });
  }
  const hit = found.find(e => category && e.category === category) || found.find(e => category && !e.kitName && e.category !== REUSED_CATEGORY) || found[0];
  const counts = [...new Set(found.map(({ row }) => row.uses ?? [row]))].flat();
  return hit ? { ...hit, total: counts.reduce((sum, { quantity }) => sum + (Number(quantity) || 0), 0) } : null;
}

export function bomKitProductHtml(detail: BomDetail, flag?: LinkFlag): string {
  const text = detailTextHtml(detail);
  const sources = detailLinksHtml(detail, 'Buy this kit', flag);
  return !text && !sources ? '' : '<div class="bomkit-product"><div class="bomdrawer-in">' + (text ? '<div class="bomdrawer-id">' + text + '</div>' : '') + (sources ? '<div class="bomdrawer-src">' + sources + '</div>' : '') + '</div></div>';
}

export function stripBomDetails(root: ParentNode): void {
  stripFlags(root);
  root.querySelectorAll('.bomdrawer, .bomkit-product, .bom3d, .bomlink').forEach(el => el.remove());
  root.querySelectorAll('button.bomtoggle').forEach(toggle => toggle.replaceWith(...Array.from(toggle.childNodes)));
  root.querySelectorAll('tr.is-open').forEach(row => row.classList.remove('is-open'));
}
