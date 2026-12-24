import type { CameraTween, PreviewTransition } from './consumer-fit.js';
import type { BuilderHighlightUnit, BuilderManualJob } from './state.js';
import { stateOwner } from './state.js';

export interface PlayerFields {
  animOn: boolean;
  hlUnits: BuilderHighlightUnit[];
  manualJobs: BuilderManualJob[];
  _hlPrev: Map<string, number>;
  _fade: Map<string, number>;
  builderPlaySteps: number[];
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
  substepsOn: boolean;
  unison: null | number;
  annoSpan: number;
  builderPlayEnd: number | null;
  builderPlayGroup: string | null;
  builderPlayStart: number | null;
  camTween: CameraTween | null;
  playGate: number | null;
  pvTrans: PreviewTransition | null;
}

const owner = stateOwner<PlayerFields>();
export const PLAYER_STATE: Readonly<PlayerFields> = owner.state;
export const setPlayer = owner.set;
