import { THEME } from '../core/theme.js';
import { builderShellHTML } from './shell.js';
import { admittedProject, confirmGalleryProjectDownload, navigateToProject, needsProjectRuntime } from './project-gallery.js';
import { canRenderProjectLanding, landingHasChoices, loadProjectLanding, renderProjectLanding } from './project-landing.js';
import { formatBuilderHash, readBuilderRoute } from '../core/builder-route.js';
import { leaveForProjects } from '../core/projects-home.js';
import { mountShellHTML } from '../core/primitives.js';
import { enterMode, handleModeKey, initAppControl } from '../core/app-control.js';
import { installBuilderFreshnessGuard } from '../core/builder-source-freshness.js';
import { installAppHeight } from '../core/viewport.js';
import { showErrorBanner } from '../core/status-chrome.js';

export async function bootGallery():Promise<boolean>{
  const route=readBuilderRoute(location);
  if(!admittedProject(route)){ leaveForProjects({replace:true}); return true; }
  if(needsProjectRuntime(route)||!canRenderProjectLanding(route.project)) return false;
  if(!await landingHasChoices(route.project)) return false;
  const loaded=await loadProjectLanding(route.project);
  if(!loaded.current()||JSON.stringify(readBuilderRoute(location))!==JSON.stringify(route)){ location.reload(); return true; }
  mountShellHTML(builderShellHTML());
  document.body.classList.add('bootgate','builder','preconfig');
  installAppHeight();
  initAppControl();
  const onKey=(event:KeyboardEvent)=>{ handleModeKey(event); };
  document.addEventListener('keydown',onKey);
  let opening=false;
  const open=(view:'config'|'about')=>{
    if(opening) return;
    opening=true;
    void confirmGalleryProjectDownload(route.project).then(accepted=>{
      if(accepted) navigateToProject(route.project,view);
    }).catch((error: unknown)=>{ showErrorBanner(error instanceof Error?error.message:String(error)); })
      .finally(()=>{ opening=false; });
  };
  const projects=()=>leaveForProjects();
  renderProjectLanding(route.project,()=>open('config'),projects);
  const about=document.getElementById('aboutOpen');
  if(about) about.onclick=()=>open('about');
  enterMode('builder',{onKey:event=>{ if(event.key==='Escape'){ projects(); return true; } return 'handled'; }});
  document.title=THEME.name;
  const url=new URL(location.href);
  ['project','c','build','view','stage','p'].forEach(key=>url.searchParams.delete(key));
  if(/(^|\/)builder\.html$/i.test(url.pathname)) url.searchParams.delete('builder');
  else url.searchParams.set('builder','1');
  url.hash=formatBuilderHash(route);
  history.replaceState({v:'builder',d:0},'',url.toString());
  const freshness=installBuilderFreshnessGuard();
  const canonicalRoute=JSON.stringify(readBuilderRoute(location));
  const routeChanged=()=>{ if(JSON.stringify(readBuilderRoute(location))!==canonicalRoute) location.reload(); };
  window.addEventListener('hashchange',routeChanged);
  window.addEventListener('popstate',routeChanged);
  window.addEventListener('pagehide',event=>{
    if(event.persisted) return;
    freshness.dispose();
    document.removeEventListener('keydown',onKey);
    window.removeEventListener('hashchange',routeChanged);
    window.removeEventListener('popstate',routeChanged);
  });
  document.body.classList.add('booted');
  document.getElementById('loadOverlay')?.remove();
  return true;
}
