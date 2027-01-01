// The player's own navigation and playback over an opened guide, with a clock the test moves. Only the page around it is a double.
import { registerHooks } from 'node:module';
import * as THREE from 'three';
import type { BuildGuide } from '../../core/guide.ts';
import { model } from '../../core/model.support.ts';
import { must } from '../../server/checked.ts';

const { ST } = await import('../../core/state.js'), { currentPage, setGuide } = await import('../../core/state-guide.js'), { setSurfaces } = await import('../../core/state-surfaces.js');
const { CURSOR_STATE } = await import('../../core/state-cursor.js'), { PLAYER_STATE, setPlayer } = await import('../../core/state-player.js'), { spanOf, unitsOf } = await import('../../core/page-player.js');
const { forgetFits, tickCamTween, tickPreviewTransition } = await import('../../core/consumer-fit.js');
const rebuildUnits = (): void => { const page = currentPage(); setPlayer('annoSpan', page ? spanOf(page) : 1); setPlayer('hlUnits', (page ? unitsOf(page, page.moving) : []) as never); };
Object.assign(globalThis, { location: { search: '', pathname: '/builder.html' }, document: { querySelector: () => null }, HTMLElement: Object, pagePlayerDoubles: { rebuildUnits } });
const DOUBLES: Record<string, string[]> = {
  './app.js': ['$', 'setDocTitle', 'exitSurface', 'enterSurface', 'builderPreviewModeKey', 'readerSurfaces', 'enterBuilder', 'exitBuilder'], './app-frame-loop.js': ['requestBuilderFrame', 'invalidate'],
  './app-island.js': ['clearStageEndBlock', 'showStepFromTop', 'syncTransportEnd', 'setPlayMore', 'stepStill'], './app-tracker.js': ['trackerEnsureBom', 'syncStageTracker'],
  './app-highlight.js': ['rebuildUnits', 'clearMoveHighlight', 'updateMoveHighlight', 'followInstalls'],
};
const double = (names: string[]): string => 'data:text/javascript,' + encodeURIComponent(names.map(name => name === 'readerSurfaces' ? 'export const readerSurfaces={currentStageNumber:()=>1,syncPreviewRoute(){}};' : `export const ${name}=(...a)=>globalThis.pagePlayerDoubles.${name}?.(...a);`).join('\n'));
registerHooks({ resolve(specifier, context, next) {
  const names = /\/builder\/app-(?:stage-nav|playback)\./.test(context.parentURL ?? '') ? DOUBLES[specifier] : undefined;
  return names ? { url: double(names), shortCircuit: true } : next(specifier, context);
} });
const player = { ...await import('../../builder/app-stage-nav.js'), ...await import('../../builder/app-playback.js') };

/** Opens a guide in the player, each part a small box at its seat, at the start of its first page. */
export function playerOver(guide: BuildGuide, seats: Record<string, readonly number[]>) {
  let now = 0;
  Object.defineProperty(performance, 'now', { configurable: true, value: () => now });
  model(Object.fromEntries(Object.entries(seats).map(([key, [x = 0, y = 0, z = 0]]) => [key, [x, y, z]])));
  ST.cameraO = new THREE.OrthographicCamera();
  setGuide('GUIDE', guide.guide as never);
  setGuide('OPEN', guide as never);
  setSurfaces('builderPreview', true);
  forgetFits();
  player.stopPlay();
  player.keepStage({ start: 0, end: guide.pages.length - 1, steps: guide.pages.flatMap(({ index, follows }) => follows ? [] : [index]) });
  player.go(0);
  const moving = (): boolean => !!PLAYER_STATE.pvTrans || !!PLAYER_STATE.camTween;
  return {
    player, moving,
    page: () => must(guide.pages[CURSOR_STATE.cur], 'the page on screen'),
    animate(on: boolean): void { setPlayer('animOn', on); },
    /** The camera on screen now: flat or not, and where it stands and looks. */
    camera: () => ({ flat: ST.camera instanceof THREE.OrthographicCamera, pose: [...ST.camera.position.toArray(), ...ST.controls.target.toArray()].map(n => Math.round(n * 1e3) / 1e3) }),
    /** Runs the clock until the player rests, a frame at a time, and returns how long it took. */
    run(each: () => void = () => undefined, frame = 50): number {
      const from = now;
      each();
      while (PLAYER_STATE.playing || moving()) {
        if (now - from > 120_000) throw new Error('the player never rests');
        now += frame;
        player.tickPlay();
        tickCamTween();
        tickPreviewTransition();
        each();
      }
      return now - from;
    },
  };
}
