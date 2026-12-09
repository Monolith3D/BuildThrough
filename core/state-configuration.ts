import type { BuildConfig } from './build-lanes.js';
import type { GuideAnswers } from './form.js';
import type { BuilderGuideRecommendation } from './state.js';
import { stateOwner } from './state-owner.js';

interface ConfigurationFields {
  guideAnswers: GuideAnswers;
  treeCfg: BuildConfig;
  _guideProgressRestoredScope: string;
  _cfgEntryCode: string;
  _cfgEntryConfigured: boolean;
  cfgDetailKey: string;
  configured: boolean;
  guidePhase: string;
  guideReview: boolean;
  cfgSize: Record<string,number> | null;
  cfgTab: Record<string,string>;
  cfgPreviewTab: Record<string,string>;
  guideRecommendation: BuilderGuideRecommendation | null;
  guideStep: number;
}

const owner = stateOwner<ConfigurationFields>();
export const CONFIGURATION_STATE: Readonly<ConfigurationFields> = owner.state;
export const setConfiguration = owner.set;
