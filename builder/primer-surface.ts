import { bundleLacksData, fetchData } from '../core/data-transport.js';
import { setBuilderDocs } from '../core/state-builder-docs.js';
import { MATRIX_STATE } from '../core/state-matrix.js';
import { projectLease } from '../core/state-project.js';
import { EXTERNAL_MARK_HTML, escHTML as esc } from '../core/primitives.js';
import type { BuildMatrix } from '../core/build-lanes.js';
import { primerParagraphs, primerProblems, primerSections, type PrimerDocument, type PrimerItem, type PrimerLink } from '../core/primer.js';

export type MatrixSource = () => Promise<BuildMatrix | null | undefined>;

export async function loadPrimerDocument(base: string, ensureMatrix: MatrixSource = () => Promise.resolve(null), fetchImpl: typeof fetch = globalThis.fetch): Promise<PrimerDocument | null> {
  const root = String(base || '').replace(/\/+$/, '');
  const path = root + '/primer.json';
  if (!root || bundleLacksData(path)) return null;
  try {
    const response = await fetchData(path, fetchImpl);
    if (!response.ok) return null;
    const doc: unknown = await response.json();
    const problems = primerProblems(doc, await ensureMatrix());
    if (problems.length) { console.warn('[primer] ' + path + ' is left out: ' + problems.join('; ')); return null; }
    return doc as PrimerDocument;
  } catch (error) {
    console.warn('[primer] ' + path + ' could not be read', error);
    return null;
  }
}

export async function loadProjectPrimer(base: string, ensureMatrix: MatrixSource = () => Promise.resolve(MATRIX_STATE.MAT), fetchImpl: typeof fetch = globalThis.fetch): Promise<void> {
  const project = projectLease();
  const primer = await loadPrimerDocument(base, ensureMatrix, fetchImpl);
  if (project.current()) setBuilderDocs('PRIMER', primer);
}

export interface PrimerView { config: Readonly<Record<string, unknown>> | null; linkShown: (link: PrimerLink) => boolean }

function linkHTML(link: PrimerLink): string {
  if (link.href) return '<a href="' + esc(link.href) + '" target="_blank" rel="noopener">' + esc(link.label) + EXTERNAL_MARK_HTML + '</a>';
  return '<button type="button" data-to="' + esc(link.to || '') + '"' + (link.stage ? ' data-stage="' + esc(link.stage) + '"' : '') + '>' + esc(link.label) + '</button>';
}

export function primerItemHTML(item: PrimerItem, view: PrimerView, open: boolean): string {
  const links = (item.links || []).filter(view.linkShown);
  const paragraphs = primerParagraphs(item.body);
  const head = '<span class="primer-head"><span class="bcname">' + esc(item.tag) + '</span><span class="primer-title">' + esc(item.title)
    + '</span><span class="delivnote">' + esc(item.short) + '</span></span>' + (!view.config && item.scope ? '<span class="bccount">' + esc(item.scope) + '</span>' : '');
  if (!paragraphs.length && !links.length) return '<div class="bomcat primer-plain" data-item="' + esc(item.id) + '"><div class="primer-sum">' + head + '</div></div>';
  return '<details class="bomcat" data-item="' + esc(item.id) + '"' + (open ? ' open' : '') + '><summary>' + head + '</summary><div class="primer-body">'
    + paragraphs.map(p => '<p>' + esc(p) + '</p>').join('')
    + (links.length ? '<div class="primer-links">' + links.map(linkHTML).join('') + '</div>' : '') + '</div></details>';
}

export function primerSectionsHTML(doc: PrimerDocument, view: PrimerView, open: ReadonlySet<string> = new Set()): string {
  return primerSections(doc, view.config).map(section => '<section class="delivsec" data-section="' + esc(section.id) + '"><div class="delivhead"><h3>'
    + esc(section.title) + ' <span class="delivc">' + section.items.length + ' topic' + (section.items.length === 1 ? '' : 's') + '</span></h3>'
    + (section.note ? '<div class="delivnote">' + esc(section.note) + '</div>' : '') + '</div>'
    + section.items.map(item => primerItemHTML(item, view, open.has(item.id))).join('') + '</section>').join('');
}

export function primerGlanceHTML(doc: PrimerDocument): string {
  return (doc.glance || []).map(row => '<div class="pkgrow">' + esc(row.label) + '<span>' + esc(row.value) + '</span></div>').join('');
}

export function primerHelpHTML(doc: PrimerDocument): string {
  return (doc.help || []).map(row => '<div class="pkgrow primer-ask"><a href="' + esc(row.href) + '" target="_blank" rel="noopener">' + esc(row.label) + EXTERNAL_MARK_HTML
    + '</a>' + (row.note ? '<div class="delivnote">' + esc(row.note) + '</div>' : '') + '</div>').join('');
}

export function renderPrimer(doc: Document, primer: PrimerDocument, view: PrimerView, open: ReadonlySet<string>): void {
  const sections = doc.getElementById('primerSections');
  if (sections) sections.innerHTML = primerSectionsHTML(primer, view, open);
  const glance = doc.getElementById('primerGlance'), glanceSec = doc.getElementById('primerGlanceSec');
  if (glance) glance.innerHTML = primerGlanceHTML(primer);
  if (glanceSec) glanceSec.hidden = !(primer.glance || []).length;
  const help = doc.getElementById('primerHelp'), helpSec = doc.getElementById('primerHelpSec');
  if (help) help.innerHTML = primerHelpHTML(primer);
  if (helpSec) helpSec.hidden = !(primer.help || []).length;
}
