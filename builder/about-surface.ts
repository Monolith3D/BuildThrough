import { runtimeResourceURL } from '../core/data-transport.js';
import { EXTERNAL_MARK_HTML, escHTML as esc } from '../core/primitives.js';
import { projectFileLabel } from '../core/project-selector.js';

interface LicenceEntry {
  name:string;
  version?:string;
  what:string;
  licence:string;
  source:string;
  published?:string;
  text:string;
}

interface LicenceGroup { name:string; items:readonly LicenceEntry[] }

export const LICENCE_GROUPS:readonly LicenceGroup[]=[
  {name:'Code', items:[
    {name:'replicad-opencascadejs', version:'1.1.0', licence:'LGPL-2.1',
      what:'The WebAssembly build of Open CASCADE Technology that writes the whole-build STEP file. It is loaded unmodified from jsDelivr the first time a download includes that file.',
      source:'https://github.com/sgenoud/replicad/tree/main/packages/replicad-opencascadejs',
      published:'https://www.jsdelivr.com/package/npm/replicad-opencascadejs?version=1.1.0',
      text:'assets/licences/LGPL-2.1.txt'},
    {name:'Open CASCADE Technology (OCCT)', licence:'LGPL-2.1',
      what:'The CAD kernel inside replicad-opencascadejs.',
      source:'https://github.com/Open-Cascade-SAS/OCCT',
      text:'assets/licences/LGPL-2.1.txt'},
    {name:'three.js', version:'r179', licence:'MIT',
      what:'Draws the 3D view, with its OrbitControls, GLTFLoader and RGBELoader add-ons.',
      source:'https://github.com/mrdoob/three.js/tree/r179',
      text:'vendor/three/LICENSE.txt'},
    {name:'JSZip', version:'3.10.1', licence:'MIT',
      what:'Packs the download into one zip file. JSZip is offered under MIT or GPLv3, and the Builder uses it under MIT.',
      source:'https://github.com/Stuk/jszip',
      text:'assets/vendor/jszip-3.10.1.LICENSE.txt'},
    {name:'node-qrcode', version:'1.5.4', licence:'MIT',
      what:'Draws the QR code for sharing a build.',
      source:'https://github.com/soldair/node-qrcode',
      text:'assets/vendor/qrcode-1.5.4.LICENSE.txt'},
  ]},
  {name:'Assets', items:[
    {name:'Studio Small 08 HDRI, by Sergej Majboroda', licence:'CC0 1.0',
      what:'Lights the 3D view.',
      source:'https://polyhaven.com/a/studio_small_08',
      text:'assets/environments/studio_small_08.license.txt'},
  ]},
];

export const GEOMETRY_NOTICE='All project geometry included in this distribution retains its original license from its respective source repository. The software license does not replace or override these geometry licenses.';
const GEOMETRY_NOTICE_URL='assets/project-geometry-license.txt';

interface AboutProject { label:string; repo?:string|undefined; repoLicense?:string|undefined }

export function geometryGroup(project:AboutProject):LicenceGroup{
  const entry:LicenceEntry=project.repo
    ? {name:project.label, licence:project.repoLicense||'', what:GEOMETRY_NOTICE,
        source:'https://github.com/'+project.repo, text:'https://github.com/'+project.repo+'/blob/main/LICENSE'}
    : {name:project.label, licence:'', what:GEOMETRY_NOTICE, source:'', text:GEOMETRY_NOTICE_URL};
  return {name:'Project geometry', items:[entry]};
}

export const PACKAGE_NOTICE_NAME='NOTICE.txt';

export function packageSheetNames(project:string, label:string, build:string):{label:string;title:string}{
  const named=projectFileLabel(project,label);
  return {label:named, title:[named,build].filter(Boolean).join(' | ')};
}

export function packageNoticeText(project:AboutProject, urls:readonly string[]):string{
  const repos=new Map<string,string>(project.repo?[[project.repo,'main']]:[]);
  for(const url of urls){
    const [, repo, ref]=/^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:blob|raw)\/([^/]+)\//.exec(String(url))||[];
    if(repo&&ref&&!repos.has(repo)) repos.set(repo,ref);
  }
  const rows=[...repos].map(([repo,ref])=>[repo,
    ...(repo===project.repo&&project.repoLicense?['  Licence: '+project.repoLicense]:[]),
    '  Source: https://github.com/'+repo, '  Licence text: https://github.com/'+repo+'/blob/'+ref+'/LICENSE', ''].join('\n'));
  return [project.label, '',
    'The files fetched into this package, and the whole-build STEP assembled from',
    'them, keep the licence of the repository they come from. The software',
    'licence of the Builder that made this package does not apply to them.', '', ...rows].join('\n');
}

interface BuilderVersion { version:string; commit?:string; local?:boolean }

const BUILDER_VERSION_URL='builder-version.json';

export const VERSION_UNAVAILABLE='unavailable';
export type BuilderVersionAnswer=BuilderVersion|null|typeof VERSION_UNAVAILABLE;

export async function fetchBuilderVersion(fetchImpl:typeof fetch=fetch):Promise<BuilderVersionAnswer>{
  try{
    const response=await fetchImpl(runtimeResourceURL(BUILDER_VERSION_URL),{cache:'no-store'});
    if(response.status===404) return null;
    if(!response.ok) return VERSION_UNAVAILABLE;
    const doc=await response.json();
    if(!doc||typeof doc!=='object'||!('version' in doc)||typeof doc.version!=='string'||!doc.version) return VERSION_UNAVAILABLE;
    return {version:doc.version, commit:'commit' in doc&&typeof doc.commit==='string'?doc.commit:'', local:'local' in doc&&doc.local===true};
  }catch(_){ return VERSION_UNAVAILABLE; }
}

export function builderVersionText(v:BuilderVersionAnswer|undefined):string{
  if(v===VERSION_UNAVAILABLE) return 'Unavailable';
  if(!v) return 'Local build, unstamped';
  return v.version+(v.commit?' · '+v.commit:'')+(v.local?' (local)':'');
}

interface AboutFacts {
  geometryCredits?:readonly LicenceEntry[];
  projectLabel:string;
  project?:AboutProject|undefined;
  sequenceRevision:number|null;
  graphRevision?:number|null;
  builderVersion?:BuilderVersionAnswer|undefined;
}

function linkHTML(href:string, label:string):string{
  return '<a href="'+esc(href)+'" target="_blank" rel="noopener">'+esc(label)+EXTERNAL_MARK_HTML+'</a>';
}

export function licenceRowHTML(item:LicenceEntry):string{
  const name=esc(item.name)+(item.version?' <span class="about-ver">'+esc(item.version)+'</span>':'');
  const links=(item.source?[linkHTML(item.source,'Source')]:[])
    .concat(item.published?[linkHTML(item.published,'Published files')]:[])
    .concat([linkHTML(runtimeResourceURL(item.text),item.source?'Licence text':'Licence notice')]).join(' ');
  return '<tr><td class="qty">'+esc(item.licence)+'</td><td>'+name+'<div class="delivnote">'+esc(item.what)+'</div></td><td class="filescell">'+links+'</td></tr>';
}

export function aboutGroups(project?:AboutProject,credits:readonly LicenceEntry[]=[]):LicenceGroup[]{
  const groups=project ? [...LICENCE_GROUPS, geometryGroup(project)] : [...LICENCE_GROUPS];
  if(credits.length) groups.push({name:'Narration geometry',items:credits});
  return groups;
}

export function licenceCount(groups:readonly LicenceGroup[]=LICENCE_GROUPS):number{
  return groups.reduce((n,group)=>n+group.items.length,0);
}

export function licenceGroupsHTML(groups:readonly LicenceGroup[]=LICENCE_GROUPS):string{
  return groups.map(group=>'<details class="bomcat"><summary><span class="bcname">'+esc(group.name)+'</span><span class="bccount">'
    +group.items.length+' project'+(group.items.length===1?'':'s')+'</span></summary><table class="bom"><tbody>'
    +group.items.map(licenceRowHTML).join('')+'</tbody></table></details>').join('');
}

export function versionRowsHTML(facts:AboutFacts):string{
  const builder=facts.builderVersion===undefined ? 'Loading…' : builderVersionText(facts.builderVersion);
  const sequence=facts.graphRevision!=null ? 'Graph revision '+facts.graphRevision : facts.sequenceRevision==null ? 'None' : 'Revision '+facts.sequenceRevision;
  return '<div class="pkgrow">Builder<span>'+esc(builder)+'</span></div>'
    +(facts.projectLabel?'<div class="pkgrow">'+esc(facts.projectLabel)+' assembly sequence<span>'+esc(sequence)+'</span></div>':'');
}

export function renderAbout(doc:Document, facts:AboutFacts):void{
  const versions=doc.getElementById('aboutVersions');
  if(versions) versions.innerHTML=versionRowsHTML(facts);
  const list=aboutGroups(facts.project,facts.geometryCredits);
  const host=doc.getElementById('aboutLicences');
  const key=(facts.project ? facts.project.label+'|'+(facts.project.repo||'')+'|'+(facts.project.repoLicense||'') : '')+JSON.stringify(facts.geometryCredits||[]);
  if(host&&(!host.childElementCount||host.dataset.project!==key)){ host.innerHTML=licenceGroupsHTML(list); host.dataset.project=key; }
  const count=doc.getElementById('aboutLicenceCount');
  if(count){ const n=licenceCount(list); count.textContent=n+' project'+(n===1?'':'s'); }
}
