import { runtimeResourceURL } from '../core/data-transport.ts';
import { escHTML as esc, externalLinkHTML } from '../core/primitives.ts';
import { projectFileLabel } from '../core/project-selector.ts';
import { githubFile } from '../core/step-assembly/client.ts';

interface LicenceEntry {
  name: string;
  version?: string;
  what: string;
  licence: string;
  source: string;
  published?: string;
  text: string
}
interface LicenceGroup { name: string; items: readonly LicenceEntry[] }
export interface AboutProject { id?: string | undefined; label: string; repo?: string | undefined; repoLicense?: string | undefined }
interface BuilderVersion { version: string; commit?: string; local?: boolean }
interface AboutFacts {
  geometryCredits?: readonly LicenceEntry[];
  projectLabel: string;
  project?: AboutProject | undefined;
  extraProjects?: readonly AboutProject[] | undefined;
  sequenceRevision: number | null;
  builderVersion?: BuilderVersionAnswer | undefined
}

export const LICENCE_GROUPS: readonly LicenceGroup[] = [
  {
    name: 'Code', items: [
      { name: 'replicad-opencascadejs', version: '1.1.0', licence: 'LGPL-2.1', what: 'The WebAssembly build of Open CASCADE Technology that writes the whole-build STEP file. It is loaded unmodified from jsDelivr the first time a download includes that file.', source: 'https://github.com/sgenoud/replicad/tree/main/packages/replicad-opencascadejs', published: 'https://www.jsdelivr.com/package/npm/replicad-opencascadejs?version=1.1.0', text: 'assets/licences/LGPL-2.1.txt' },
      { name: 'Open CASCADE Technology (OCCT)', licence: 'LGPL-2.1', what: 'The CAD kernel inside replicad-opencascadejs.', source: 'https://github.com/Open-Cascade-SAS/OCCT', text: 'assets/licences/LGPL-2.1.txt' },
      { name: 'three.js', version: 'r179', licence: 'MIT', what: 'Draws the 3D view, with its OrbitControls, GLTFLoader and RGBELoader add-ons.', source: 'https://github.com/mrdoob/three.js/tree/r179', text: 'vendor/three/LICENSE.txt' },
      { name: 'meshoptimizer', version: '1.3.0', licence: 'MIT', what: 'Packs the 3D models for a smaller download and unpacks them in the page.', source: 'https://github.com/zeux/meshoptimizer', text: 'assets/licences/meshoptimizer.txt' },
      { name: 'JSZip', version: '3.10.1', licence: 'MIT', what: 'Packs the download into one zip file. JSZip is offered under MIT or GPLv3, and the Builder uses it under MIT.', source: 'https://github.com/Stuk/jszip', text: 'assets/vendor/jszip-3.10.1.LICENSE.txt' },
      { name: 'node-qrcode', version: '1.5.4', licence: 'MIT', what: 'Draws the QR code for sharing a build.', source: 'https://github.com/soldair/node-qrcode', text: 'assets/vendor/qrcode-1.5.4.LICENSE.txt' },
    ]
  },
  {
    name: 'Assets', items: [
      { name: 'Studio Small 08 HDRI, by Sergej Majboroda', licence: 'CC0 1.0', what: 'Lights the 3D view.', source: 'https://polyhaven.com/a/studio_small_08', text: 'assets/environments/studio_small_08.license.txt' },
    ]
  },
];

export const GEOMETRY_NOTICE = 'All project geometry included in this distribution retains its original license from its respective source repository. The software license does not replace or override these geometry licenses.';
export const PACKAGE_NOTICE_NAME = 'NOTICE.txt';
export const VERSION_UNAVAILABLE = 'unavailable';
export type BuilderVersionAnswer = BuilderVersion | null | typeof VERSION_UNAVAILABLE;

interface MemberProject { id: string; label: string; repo: string; licence: string }
interface NamedProject { name: string; repo: string; licence: string }
interface RepoNotice { refs: Set<string>; projects: NamedProject[] }

const memberProjects = (project: AboutProject, extra: readonly AboutProject[]): NamedProject[] => {
  const byKey = new Map<string, MemberProject>(), labelCounts = new Map<string, number>();
  for (const item of [project, ...extra]) {
    const id = item.id || '', repo = item.repo || '', licence = item.repoLicense || '';
    const key = id ? 'id|' + id : repo + '|' + item.label + '|' + licence;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { id, label: item.label, repo, licence });
      if (item.label) labelCounts.set(item.label, (labelCounts.get(item.label) || 0) + 1);
    } else if (!prev.licence && licence) prev.licence = licence;
  }
  return [...byKey.values()].map(({ id, label, repo, licence }) => ({
    name: !label ? id : (labelCounts.get(label) || 0) > 1 && id && id !== label ? label + ' · ' + id : label,
    repo, licence,
  }));
};

const geometryEntry = ({ name, repo, licence }: NamedProject): LicenceEntry => repo
  ? { name, licence, what: GEOMETRY_NOTICE, source: 'https://github.com/' + repo, text: 'https://github.com/' + repo + '/blob/main/LICENSE' }
  : { name, licence: '', what: GEOMETRY_NOTICE, source: '', text: 'assets/project-geometry-license.txt' };

export const geometryGroup = (project: AboutProject, extra: readonly AboutProject[] = []): LicenceGroup => ({
  name: 'Project geometry',
  items: memberProjects(project, extra).map(geometryEntry),
});

export function packageSheetNames(project: string, label: string, build: string): { label: string; title: string } {
  const named = projectFileLabel(project, label);
  return { label: named, title: [named, build].filter(Boolean).join(' | ') };
}

const noticeLicenceLines = (projects: readonly NamedProject[]): string[] => {
  const byLicence = new Map<string, string[]>();
  let unlicenced = false;
  for (const { name, licence } of projects) {
    if (!licence) { unlicenced = true; continue; }
    let names = byLicence.get(licence);
    if (!names) byLicence.set(licence, names = []);
    if (name) names.push(name);
  }
  if (!byLicence.size) return [];
  if (byLicence.size === 1 && !unlicenced) return ['  Licence: ' + [...byLicence.keys()][0]];
  const entries = [...byLicence.entries()].map(([licence, names]) => [licence, [...names].sort((a, b) => a.localeCompare(b))] as const);
  entries.sort((a, b) => (a[1][0] || '').localeCompare(b[1][0] || '') || a[0].localeCompare(b[0]));
  return entries.map(([licence, names]) => '  Licence: ' + licence + (names.length ? ' (' + names.join(', ') + ')' : ''));
};

export function packageNoticeText(project: AboutProject, urls: readonly string[], extra: readonly AboutProject[] = [], heading = project.label): string {
  const members = memberProjects(project, extra), combined = members.length > 1;
  const repos = new Map<string, RepoNotice>();
  const ensure = (repo: string): RepoNotice => {
    let entry = repos.get(repo);
    if (!entry) repos.set(repo, entry = { refs: new Set(), projects: [] });
    return entry;
  };
  for (const item of members) {
    if (!item.repo) continue;
    const entry = ensure(item.repo);
    entry.projects.push(item);
    if (!combined) entry.refs.add('main');
  }
  for (const url of urls) {
    const file = githubFile(url);
    if (!file) continue;
    const entry = ensure(file.owner + '/' + file.repo);
    if (combined || !entry.refs.size) entry.refs.add(file.ref);
  }
  const rows = [...repos].map(([repo, { refs, projects }]) => [repo,
    ...noticeLicenceLines(projects),
    '  Source: https://github.com/' + repo,
    ...(refs.size ? [...refs].sort((a, b) => a.localeCompare(b)) : ['main']).map(ref => '  Licence text: https://github.com/' + repo + '/blob/' + ref + '/LICENSE'),
    ''].join('\n'));
  return [heading, '', 'The files fetched into this package, and the whole-build STEP assembled from',
    'them, keep the licence of the repository they come from. The software',
    'licence of the Builder that made this package does not apply to them.', '', ...rows].join('\n');
}

export async function fetchBuilderVersion(fetchImpl: typeof fetch = fetch): Promise<BuilderVersionAnswer> {
  try {
    const response = await fetchImpl(runtimeResourceURL('builder-version.json'), { cache: 'no-store' });
    if (response.status === 404) return null;
    if (!response.ok) return VERSION_UNAVAILABLE;
    const doc: unknown = await response.json();
    if (!doc || typeof doc !== 'object' || !('version' in doc) || typeof doc.version !== 'string' || !doc.version) return VERSION_UNAVAILABLE;
    return { version: doc.version, commit: 'commit' in doc && typeof doc.commit === 'string' ? doc.commit : '', local: 'local' in doc && doc.local === true };
  } catch (_) { return VERSION_UNAVAILABLE; }
}

export const builderVersionText = (v: BuilderVersionAnswer | undefined): string =>
  v === VERSION_UNAVAILABLE ? 'Unavailable' : !v ? 'Local build, unstamped' : v.version + (v.commit ? ' · ' + v.commit : '') + (v.local ? ' (local)' : '');

export function licenceRowHTML(item: LicenceEntry): string {
  const name = esc(item.name) + (item.version ? ' <span class="about-ver">' + esc(item.version) + '</span>' : '');
  const links = [...(item.source ? [externalLinkHTML(item.source, 'Source')] : []), ...(item.published ? [externalLinkHTML(item.published, 'Published files')] : []), externalLinkHTML(runtimeResourceURL(item.text), item.source ? 'Licence text' : 'Licence notice')].join(' ');
  return '<tr><td class="qty">' + esc(item.licence) + '</td><td>' + name + '<div class="delivnote">' + esc(item.what) + '</div></td><td class="filescell">' + links + '</td></tr>';
}

export const aboutGroups = (project?: AboutProject, credits: readonly LicenceEntry[] = [], extraProjects: readonly AboutProject[] = []): LicenceGroup[] =>
  [...LICENCE_GROUPS, ...(project ? [geometryGroup(project, extraProjects)] : []), ...(credits.length ? [{ name: 'Narration geometry', items: credits }] : [])];
export const licenceCount = (groups: readonly LicenceGroup[] = LICENCE_GROUPS): number => groups.reduce((n, g) => n + g.items.length, 0);
export const licenceGroupsHTML = (groups: readonly LicenceGroup[] = LICENCE_GROUPS): string => groups.map(g =>
  '<details class="bomcat"><summary><span class="bcname">' + esc(g.name) + '</span><span class="bccount">' + g.items.length + ' project' + (g.items.length === 1 ? '' : 's') + '</span></summary><table class="bom"><tbody>' + g.items.map(licenceRowHTML).join('') + '</tbody></table></details>').join('');

export function versionRowsHTML(facts: AboutFacts): string {
  const builder = facts.builderVersion === undefined ? 'Loading…' : builderVersionText(facts.builderVersion);
  const sequence = facts.sequenceRevision == null ? 'None' : 'Revision ' + facts.sequenceRevision;
  return '<div class="pkgrow">Builder<span>' + esc(builder) + '</span></div>' + (facts.projectLabel ? '<div class="pkgrow">' + esc(facts.projectLabel) + ' assembly sequence<span>' + esc(sequence) + '</span></div>' : '');
}

export function renderAbout(doc: Document, facts: AboutFacts): void {
  const versions = doc.getElementById('aboutVersions');
  const host = doc.getElementById('aboutLicences');
  const count = doc.getElementById('aboutLicenceCount');
  if (versions) versions.innerHTML = versionRowsHTML(facts);
  const list = aboutGroups(facts.project, facts.geometryCredits, facts.extraProjects);
  const key = JSON.stringify([facts.project, facts.extraProjects || [], facts.geometryCredits || []]);
  if (host && (!host.childElementCount || host.dataset.project !== key)) {
    host.innerHTML = licenceGroupsHTML(list);
    host.dataset.project = key;
  }
  if (count) {
    const n = licenceCount(list);
    count.textContent = n + ' project' + (n === 1 ? '' : 's');
  }
}
