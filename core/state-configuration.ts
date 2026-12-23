import type { BuildConfig } from './build-lanes.ts';
import type { GuideAnswers } from './form.ts';
import type { BuilderGuideRecommendation } from './state.ts';
import { stateOwner } from './state.ts';

interface ConfigurationFields {
  guideAnswers: GuideAnswers;
  treeCfg: BuildConfig;
  _guideProgressRestoredScope: string;
  _cfgEntryCode: string;
  _cfgEntryConfigured: boolean;
  cfgDetailKey: string;
  configured: boolean;
  guidePhase: string;
  cfgSize: Record<string, number> | null;
  cfgTab: Record<string, string>;
  cfgPreviewTab: Record<string, string>;
  guideRecommendation: BuilderGuideRecommendation | null;
  guideStep: number;
}

const owner = stateOwner<ConfigurationFields>();
export const CONFIGURATION_STATE: Readonly<ConfigurationFields> = owner.state;
export const setConfiguration = owner.set;
