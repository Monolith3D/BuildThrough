import { THEME, type Theme } from '../core/theme.ts';
import { builderCreditHTML, builderPageIntroHTML, builderPageTopHTML, CLOSE_MARK_HTML, DOWNLOAD_MARK_HTML, INFO_MARK_HTML, mountShellHTML, PARTS_PAGE, RESET_VIEW_MARK_HTML, SHARE_MARK_HTML } from '../core/primitives.ts';
import { enterMode, handleModeKey, initAppControl } from '../core/app-control.ts';
import { flagHTML, type FlagSubject } from '../core/flags.ts';
import { installAppHeight } from '../core/viewport.ts';
import { ASSEMBLE_HEAD_HTML, CONFIGURE_HEAD_HTML } from '../core/island-head.ts';

const flagLineHTML = (id: string, subject: FlagSubject): string => {
  const flag = flagHTML(subject, { room: '.flagline', worded: true });
  return flag && `<div class="flagline" id="${id}">${flag}</div>`;
};

interface IslandCornerButton {
  id: string;
  title: string;
  aria: string;
  glyph: string;
  attrs?: string;
  chip?: string;
  label?: string
}

function islandCornerButtonHTML(b: IslandCornerButton): string {
  return `<button type="button" class="cfgqr${b.chip ? ' haskbd' : ''}${b.label ? ' haslabel' : ''}" id="${b.id}" title="${b.title}" aria-label="${b.aria}"${b.attrs ? ' ' + b.attrs : ''}>${b.label ? `<span class="cfgqr-glyph">${b.glyph}</span>` : b.glyph}${b.label ? `<span class="cfgqr-label">${b.label}</span>` : ''}${b.chip ? `<kbd class="kbd">${b.chip}</kbd>` : ''}</button>`;
}

export function islandCornerHTML(id: string, pair: IslandCornerButton[], odd: IslandCornerButton): string {
  return `<div class="island-corner" id="${id}">`
    + `<span class="island-corner-pair">` + pair.map(islandCornerButtonHTML).join('') + `</span>`
    + islandCornerButtonHTML(odd)
    + '</div>';
}

const CONFIGURE_CORNER_HTML = islandCornerHTML('cfgCorner', [
  { id: 'vcReset', title: 'Reset view', aria: 'Reset view', glyph: RESET_VIEW_MARK_HTML },
  { id: 'vcSpin', title: 'Turn showcase rotation off', aria: 'Auto-rotate view', glyph: '&#x21BB;', attrs: 'aria-pressed="true"' }
], { id: 'cfgQr', title: 'Share this build (QR + link)', aria: 'Share this build', glyph: SHARE_MARK_HTML });

export type { IslandHeadSlot } from '../core/island-head.ts';
export { islandHeadHTML, ASSEMBLE_HEAD_HTML, CONFIGURE_HEAD_HTML } from '../core/island-head.ts';

const INTRO_CORNER_HTML = islandCornerHTML('introCorner', [], { id: 'introExit', title: 'Back', aria: 'Back', glyph: CLOSE_MARK_HTML, chip: 'Esc', label: 'Back' });

const ABOUT_CORNER_HTML = islandCornerHTML('buildCorner', [], { id: 'aboutOpen', title: 'About: versions and licences', aria: 'About', glyph: INFO_MARK_HTML });

export const ASSEMBLE_CORNER_HTML = islandCornerHTML('pvCorner', [
  { id: 'pvReset', title: 'Reset view', aria: 'Reset view', glyph: RESET_VIEW_MARK_HTML },
  { id: 'pvQr', title: 'Share this step (QR + link)', aria: 'Share this step', glyph: SHARE_MARK_HTML }
], { id: 'pvExitTop', title: 'Back to stages', aria: 'Back to stages', glyph: CLOSE_MARK_HTML, chip: 'Esc', label: 'Back' });

export const builderShellHTML = (theme: Theme = THEME): string => String.raw`<div id="loadOverlay"><div class="lo-box"><div class="lo-logo"><span class="lockup">${theme.wordmark || theme.name}</span></div><div class="lo-bar"><span></span></div><div class="lo-txt">Loading the Builder&hellip;</div></div></div>
<div class="app">
  <div class="stage">
    <div class="weave"></div>
    <div class="weaveGlow"></div>
    <canvas id="c"></canvas>
    <div class="hud">${theme.name} - <b id="hudT">Assembly</b></div>
    ${builderPageTopHTML({ id: 'pvTop', journey: true, extraClass: 'floatbar pvchrome', theme })}
    <div id="pvIsland" class="island surface-card">
      ${ASSEMBLE_CORNER_HTML}
      ${ASSEMBLE_HEAD_HTML}
      <div class="island-middle" id="pvMiddle">
        <div class="pvInstalls island-mod" id="pvInstalls"></div>
        <div class="pvDesc island-mod" id="pvDesc"></div>
        <div class="island-body" id="pvBody">
          <div class="pvtrack island-mod" id="pvTracker" aria-labelledby="pvTrackKicker"><div class="island-kicker t-kicker pvtrack-kicker" id="pvTrackKicker">Installed so far</div><ol class="pvtrack-list" id="pvTrackList" role="list"></ol></div>
          <div class="pvnext island-mod pvcollapsed" id="pvNext"></div>
          <div class="island-drawer island-mod pvcollapsed" id="pvDrawer">
            <div class="island-kicker t-kicker">Playback</div>
            <div class="island-drawer-items">
              <button class="b" id="playBtn" title="Replay the finished animation"><span id="playLbl">&#x25B7; Play</span><kbd class="kbd">Space</kbd></button>
              <button class="b" id="playAll" title="Play from the current step to the end">Play all<kbd class="kbd">A</kbd></button>
              <button class="b tgl" id="repeatAll" aria-pressed="false" title="Loop back to the first step after the last">Repeat<kbd class="kbd">R</kbd></button>
              <button class="b tgl on" id="animTgl" aria-pressed="true" title="Animate step &amp; inter-step motion (off = instant jumps). When on, animations always play in full and can't be skipped.">Animate<kbd class="kbd">M</kbd></button>
              <button class="b tgl" id="substepTgl" aria-pressed="false" title="Stop at every staggered sub-step of a step (off = one press plays the whole step, stagger and all)">Sub-steps<kbd class="kbd">S</kbd></button>
            </div>
          </div>
        </div>
      </div>
      ${flagLineHTML('pvFlag', { surface: 'guide_step', spot: '', label: '' })}
      <div class="island-foot">
        <span class="playrail" id="playrail" aria-hidden="true"></span>
        <button class="b navbtn" id="prev" title="Previous step">Previous<kbd class="kbd navglyph">&larr;</kbd></button>
        <button type="button" class="b pvmore" id="pvMore" aria-expanded="false" aria-label="More playback controls" title="More playback controls">&#x22EF;</button>
        <button class="b navbtn" id="next" title="Next step">Next<kbd class="kbd navglyph">&rarr;</kbd></button>
      </div>
    </div>
    <div id="buildPanel" class="builder-page">
      ${builderPageTopHTML({ id: 'buildTop', journey: true, cornerHTML: ABOUT_CORNER_HTML, theme })}
      ${builderPageIntroHTML({ id: 'buildHd', crumbs: true, kicker: 'Assemble', lead: '' })}
      <div id="buildChoiceStrip" class="build-choice-strip" aria-label="Current build choices" hidden></div>
      <div id="buildTiles"></div>
      ${builderCreditHTML(theme)}
    </div>
    <div id="guidePanel" class="builder-page">
      ${builderPageTopHTML({ id: 'guideTop', journey: true, theme })}
      ${builderPageIntroHTML({ id: 'guideHd', crumbs: true, kicker: 'Plan', lead: 'Start from the hardware and parts you already have. The guide only builds a recommendation from answers you choose.' })}
      <div id="guideBody" class="builder-page-body">
        <section class="guide-main" id="guideQuestions"></section>
      </div>
    </div>
    ${builderPageTopHTML({ id: 'cfgTop', journey: true, extraClass: 'floatbar', theme })}
    ${builderPageTopHTML({ id: 'introTop', journey: true, extraClass: 'floatbar', theme })}
    <div id="introPanel" class="builder-page intro-page">
      <div id="introCol" class="island intro-island">
        ${INTRO_CORNER_HTML}
        <div class="intro-pages" id="introPages"></div>
        ${flagLineHTML('introFlag', { surface: 'page', spot: 'page:introduction', label: 'Introduction' })}
      </div>
    </div>
    <div id="cfgBar" class="island surface-card">
      ${CONFIGURE_CORNER_HTML}
      ${CONFIGURE_HEAD_HTML}
      <span id="cfgSel"></span>
      ${flagLineHTML('cfgFlag', { surface: 'cad_viewer', spot: 'view:configure', label: 'Configure and its 3D view' })}
      <button class="cfgdone" id="cfgDone" title="Done (Enter)">Done<kbd class="kbd">&#x21B5;</kbd></button>
    </div>
    <div id="delivPanel" class="builder-page">
      ${builderPageTopHTML({ id: 'delivTop', journey: true, theme })}
      ${builderPageIntroHTML({ id: 'delivHd', crumbs: true, kicker: PARTS_PAGE, lead: '' })}
      <div id="delivChoiceStrip" class="build-choice-strip" aria-label="Current build choices" hidden></div>
      <div id="delivBody" class="builder-page-body">
        <div class="delivcol">
          <section class="delivsec" id="bomSec">
            <div class="delivhead"><h3>Bill of materials <span id="bomCount" class="delivc"></span></h3>
              <div id="bomNote" class="delivnote"></div></div>
            <div id="bomTable"></div>
          </section>
        </div>
        <div class="delivcol delivcol-side" id="pkgCol">
          <section class="delivsec" id="pkgSec">
            <div class="delivhead"><h3>In the download <span id="pkgCount" class="delivc"></span></h3>
              <div class="delivnote">A build sheet to work from, the bill of materials and every file this build links to.</div></div>
            <div id="pkgList"></div>
            <button class="cfgdone" id="dlPkg" disabled>Download package${DOWNLOAD_MARK_HTML}</button>
            <div class="dlpack" id="dlPack"><div class="dlpack-in">
              <div class="dlrail" id="dlRail" role="progressbar" aria-label="Package progress" aria-valuemin="0" aria-valuemax="100" hidden><i></i></div>
              <span class="dlprog" id="dlProg" role="status" aria-live="polite"></span>
            </div></div>
            <div id="filesFailures"></div>
          </section>
        </div>
      </div>
      ${builderCreditHTML(theme)}
    </div>
    <div id="aboutPanel" class="builder-page">
      ${builderPageTopHTML({ id: 'aboutTop', journey: true, theme })}
      ${builderPageIntroHTML({ id: 'aboutHd', crumbs: true, kicker: 'About', lead: 'Which Builder this is, which revision of the assembly sequence it plays, and the licences of the code and the geometry.' })}
      <div id="aboutBody" class="builder-page-body">
        <div class="delivcol">
          <section class="delivsec" id="licSec">
            <div class="delivhead"><h3>Licences <span id="aboutLicenceCount" class="delivc"></span></h3>
              <div class="delivnote">The Builder runs on these open-source projects, and draws the project's own geometry. Each keeps its own licence.</div></div>
            <div id="aboutLicences"></div>
          </section>
        </div>
        <div class="delivcol delivcol-side">
          <section class="delivsec" id="verSec">
            <div class="delivhead"><h3>Version</h3>
              <div class="delivnote">Quote these when you report a problem.</div></div>
            <div id="aboutVersions" class="pkglist"></div>
          </section>
        </div>
      </div>
    </div>
    <div id="primerPanel" class="builder-page">
      ${builderPageTopHTML({ id: 'primerTop', journey: true, theme })}
      ${builderPageIntroHTML({ id: 'primerHd', crumbs: true })}
      <div id="primerChoiceStrip" class="build-choice-strip" aria-label="Current build choices" hidden></div>
      <div id="primerBody" class="builder-page-body">
        <div class="delivcol" id="primerSections"></div>
        <div class="delivcol delivcol-side">
          <section class="delivsec" id="primerGlanceSec">
            <div class="delivhead"><h3>At a glance</h3></div>
            <div id="primerGlance" class="pkglist"></div>
          </section>
          <button type="button" class="cfgdone" id="primerGo">Configure your build</button>
          <section class="delivsec" id="primerHelpSec">
            <div class="delivhead"><h3>Where to ask</h3></div>
            <div id="primerHelp" class="pkglist"></div>
          </section>
        </div>
      </div>
      ${builderCreditHTML(theme)}
    </div>
  </div>
</div>`;

let staticKeyListener: ((event: KeyboardEvent) => void) | null = null;

export function mountStaticBuilderPage({ bodyClasses = [], page, title, onKey = () => 'handled' }: { bodyClasses?: readonly string[]; page?: string; title?: string; onKey?: (event: KeyboardEvent) => boolean | 'handled' } = {}): { reveal: () => void; dispose: () => void } {
  mountShellHTML(builderShellHTML());
  document.body.classList.add('bootgate', 'builder', ...bodyClasses);
  if (page) document.body.dataset.page = page;
  installAppHeight();
  initAppControl();
  if (staticKeyListener) document.removeEventListener('keydown', staticKeyListener);
  const handleKey = (event: KeyboardEvent) => { handleModeKey(event); };
  staticKeyListener = handleKey;
  document.addEventListener('keydown', handleKey);
  enterMode('builder', { onKey });
  if (title !== undefined) document.title = title;
  return {
    reveal: () => {
      document.body.classList.add('booted');
      document.getElementById('loadOverlay')?.remove();
    },
    dispose: () => {
      if (staticKeyListener === handleKey) staticKeyListener = null;
      document.removeEventListener('keydown', handleKey);
    },
  };
}
