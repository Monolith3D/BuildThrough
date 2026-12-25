export const CARD_FILMS_DIR = 'variants/_films/';
export const CARD_FILMS_INDEX = 'films.json';
/** A film comes twice, and a browser takes the first it plays. The WebM has full colour (4:4:4): Chrome shares the pictures
 * of any other video with the graphics card, and one with no room left to share turns them green or ends the tab. */
const CARD_FILM_TYPES = { webm: 'video/webm; codecs="vp09.01.30.08"', mp4: 'video/mp4' };
export const cardFilmSources = (project: string): { path: string; type: string }[] => Object.entries(CARD_FILM_TYPES).map(([suffix, type]) => ({ path: `${CARD_FILMS_DIR}${project}.${suffix}`, type }));

export interface CardFilm { round?: number }

export function cardFilmsProblem(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'must map projects to their films';
  for (const [project, film] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9_-]+$/.test(project)) return `"${project}" is no project name`;
    const { round, ...rest } = (film && typeof film === 'object' && !Array.isArray(film) ? film : { invalid: film }) as Record<string, unknown>;
    if (Object.keys(rest).length || (round !== undefined && !(typeof round === 'number' && round > 0 && Number.isFinite(round)))) return `${project} may hold only "round", the seconds of one time round`;
  }
  return null;
}
