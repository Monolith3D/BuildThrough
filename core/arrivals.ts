import type { Mesh } from 'three';

let waiting: { meshes: readonly Mesh[]; job: () => void }[] = [];
const empty = ({ geometry }: Mesh): boolean => !geometry.getAttribute('position')?.count;

export function onceDrawable(meshes: readonly Mesh[], job: () => void): void {
  if (meshes.some(empty)) waiting.push({ meshes, job }); else job();
}
export function finishArrivals(): void {
  const due = waiting.filter(({ meshes }) => !meshes.some(empty));
  waiting = waiting.filter(row => !due.includes(row));
  for (const { job } of due) job();
}
