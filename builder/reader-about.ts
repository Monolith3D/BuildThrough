import { SURFACES_STATE, setSurfaces, supersedeRoute } from '../core/state-surfaces.js';
import { SEQUENCE_STATE } from '../core/state-sequence.js';
import { PROJECT_STATE } from '../core/state-project.js';
import { setPageIntro } from '../core/primitives.js';
import { DATASETS } from '../core/datasets.js';
import { fetchBuilderVersion, renderAbout, type BuilderVersionAnswer } from './about-surface.js';
import type { ModeKeyResult } from './reader-surfaces.js';
import type { ReaderContext } from './reader-context.js';
import { sceneAssetCredits } from '../core/scene-asset-runtime.js';

export function createAboutScreen(R: ReaderContext): () => void {
  let enterSurface: ReaderContext['enterSurface'], exitSurface: ReaderContext['exitSurface'], setDocTitle: ReaderContext['setDocTitle'],
    projectLabel: ReaderContext['projectLabel'], onAboutEscape: ReaderContext['onAboutEscape'], api: ReaderContext['api'],
    setCrumbs: ReaderContext['setCrumbs'], enterBuilder: ReaderContext['enterBuilder'], exitBuilder: ReaderContext['exitBuilder'],
    histPush: ReaderContext['histPush'], gotoProjects: ReaderContext['gotoProjects'], applyView: ReaderContext['applyView'];

  function aboutModeKey(e: KeyboardEvent): ModeKeyResult {
    if(e.key==='Escape'){
      onAboutEscape(api);
      return true;
    }
    return 'handled';
  }

  let builderVersion: BuilderVersionAnswer | undefined;
  let builderVersionAsk: Promise<BuilderVersionAnswer> | null=null;
  function aboutFacts(){
    const doc=(SEQUENCE_STATE.SEQDOC||SEQUENCE_STATE.CONFIGURE_SCENE) as {_rev?:unknown;graphRev?:unknown}|null|undefined;
    const rev=Number(doc?._rev), graphRev=Number(doc?.graphRev);
    const row=PROJECT_STATE.dsKey?DATASETS[PROJECT_STATE.dsKey]:undefined;
    return {projectLabel:projectLabel(), project:{label:projectLabel(), repo:row&&row.repo, repoLicense:row&&row.repoLicense}, geometryCredits:sceneAssetCredits().map(c=>({name:c.name,source:c.source,licence:c.licence,text:c.licenseUrl,what:'Reference geometry used to explain assembly.'})), sequenceRevision:Number.isFinite(rev)&&rev>0?rev:null, graphRevision:Number.isInteger(graphRev)&&graphRev>=0?graphRev:null, builderVersion};
  }
  function enterAbout(): void {
    supersedeRoute();
    exitBuilder();
    setSurfaces('guideOn', false);
    setSurfaces('aboutOn', true);
    enterSurface('about', aboutModeKey);
    setCrumbs('aboutHd', [
      {label:'All projects', onClick:gotoProjects, to:'projects'},
      {label:projectLabel(), onClick:()=>{ applyView('builder'); histPush('builder'); }, to:'builder'},
      {label:'About'}
    ]);
    setPageIntro('aboutHd', 'About', 'Which Builder this is, which revision of the assembly sequence it plays, and the licences of the code and the geometry.');
    renderAbout(document, aboutFacts());
    setDocTitle();
    if(builderVersion===undefined){
      builderVersionAsk=builderVersionAsk||fetchBuilderVersion();
      void builderVersionAsk.then(v=>{ builderVersion=v; if(SURFACES_STATE.aboutOn) renderAbout(document, aboutFacts()); });
    }
  }

  function exitAbout(): void {
    if(!SURFACES_STATE.aboutOn) return;
    exitSurface('about');
    enterBuilder();
  }
  Object.assign(R, { enterAbout, exitAbout });
  return () => { ({ enterSurface, exitSurface, setDocTitle, projectLabel, onAboutEscape, api, setCrumbs, enterBuilder, exitBuilder, histPush,
    gotoProjects, applyView } = R); };
}
