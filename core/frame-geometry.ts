import { frameCatalog, type ExtrusionProfile, type FrameCatalog, type RailProfile } from './frame-model.js';

export * from './profile-sweep.js';
export { profileDir as frameProfileDir, setProfileDir as setFrameProfileDir } from './profile-sweep.js';
export const frameProfileFiles = (catalog: FrameCatalog = frameCatalog()): Readonly<Record<ExtrusionProfile, string>> => catalog.extrusions.profileFiles;
export const frameRailProfileFiles = (catalog: FrameCatalog = frameCatalog()): Readonly<Record<RailProfile, string>> => catalog.rails.profileFiles;
