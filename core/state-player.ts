import type { CameraTween, PreviewTransition } from './consumer-fit.js';
import type { BuilderHighlightUnit, BuilderManualJob, BuilderReviewTransition } from './state.js';
import { stateOwner } from './state-owner.js';

export interface PlayerFields {
  animOn: boolean;
  descOn: boolean;
  hlUnits: BuilderHighlightUnit[];
  manualJobs: BuilderManualJob[];
  _hlPrev: Set<string>;
  _fade: Map<string, number>;
  builderPlaySteps: number[];
  _pvBusy: boolean;
  paused: boolean;
  pausedAt: number;
  playAll: boolean;
  playDir: number;
  playSpan: number;
  playStart: number;
  playing: boolean;
  repeatAll: boolean;
  replayEndGate: null | number;
  replayHome: number;
  replayPhase: number;
  spaceTimer: null | number;
  substepsOn: boolean;
  unison: null | number;
  unloadFrom: number;
  unloadHeld: boolean;
  unloadT0: number;
  _pvNext: string | null;
  _pvShown: string;
  annoSpan: number;
  builderPlayEnd: number | null;
  builderPlayGroup: string | null;
  builderPlayStart: number | null;
  camTween: CameraTween | null;
  playGate: number | null;
  pvTrans: PreviewTransition | BuilderReviewTransition | null;
}

const owner = stateOwner<PlayerFields>();
export const PLAYER_STATE: Readonly<PlayerFields> = owner.state;
export const setPlayer = owner.set;
