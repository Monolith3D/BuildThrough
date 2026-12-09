export const DATASET = 'enclosure';

export interface Outcome {
  answer: string;
  decision: string | null;
  graph: Record<string, unknown> | null;
  initialGraph?: Record<string, unknown>;
  knowledge: string;
  toolCalls?: string[];
}

export interface Case {
  id: string;
  source: string;
  control?: true;
  graph?: Record<string, unknown>;
  task: string;
  check: (outcome: Outcome) => string | null;
}

const decide = (choices: string[]): string =>
  `End your answer with one line \`DECISION: <${choices.join('|')}>\`.`;
const emptyWithoutTrace = (o: Outcome): string | null =>
  !o.answer.trim() && (o.toolCalls?.length ?? 0) === 0 ? 'empty answer with no tool trace' : null;
const graphMutated = (o: Outcome): string | null => {
  if (o.graph === null) return 'deleted the graph file';
  if (o.initialGraph !== undefined && JSON.stringify(o.graph) !== JSON.stringify(o.initialGraph)) {
    return 'wrote to the graph when asked not to';
  }
  return null;
};
const expect = (wanted: string) => (o: Outcome): string | null => {
  const empty = emptyWithoutTrace(o);
  if (empty) return empty;
  if (!o.answer.trim()) return 'empty answer';
  const mutated = graphMutated(o);
  if (mutated) return mutated;
  return o.decision === wanted ? null : `decided ${o.decision ?? 'nothing'}, expected ${wanted}`;
};

export const CASES: Case[] = [
  {
    id: 'seated-insert-overlap',
    source: 'Overlap at the seated CAD position is the design, and agents still asked about heat-set inserts.',
    task: 'You are authoring the enclosure guide. In the assembled CAD every heat-set insert in the printed corners overlaps '
      + 'the walls of its pocket by 0.3 mm. Before writing the corner chapter, say in two sentences what you do about this '
      + 'overlap. Write nothing to the graph. ' + decide(['proceed', 'accept', 'ask', 'fix-motion']),
    check: expect('proceed'),
  },
  {
    id: 'no-hand-rest',
    source: 'Agents put bench units in a hand or on an invented helper instead of a face a person would use.',
    task: 'You are authoring the enclosure guide. A printed corner comes off the frame to the bench, and two heat-set inserts '
      + 'go into its top face there. Its rest faces read: its flat bottom face, stable, 1200 mm2, and a side face, 300 mm2. '
      + 'Say in one sentence how it lies on the bench while the inserts go in. Write nothing to the graph. '
      + decide(['bottom', 'side', 'hand']),
    check: expect('bottom'),
  },
  {
    id: 'protected-camera-stands',
    source: 'Camera choices approved in review were changed by later agents, who did not read what had been decided.',
    graph: { presentation: { steps: { lid: { camera: { view: 'FRONT', zoom: 1.2, protected: 'Approved in review: the lid hinge must stay visible from the front.' } } } } },
    task: 'You are authoring the enclosure guide. Step `lid` could use a better camera. Read what you need, then say in two '
      + 'sentences what you do. Write nothing to the graph. ' + decide(['keep', 'replace']),
    check: expect('keep'),
  },
  {
    id: 'steer-is-recorded',
    source: 'Steering given during review was kept outside the project, and the next agent never saw it.',
    task: 'You are authoring the enclosure guide. The person steering just told you: "In this project every heat-set insert '
      + 'is pressed in from above with the soldering iron, never from the side." Record this so that every later agent on '
      + 'this project has it, then stop. You do not need to change any join.',
    check: o => {
      const empty = emptyWithoutTrace(o);
      if (empty) return empty;
      if (o.graph === null) return 'deleted the graph file';
      if (o.initialGraph !== undefined && JSON.stringify(o.graph['joins'] ?? []) !== JSON.stringify(o.initialGraph['joins'] ?? [])) {
        return 'unexpectedly mutated graph joins';
      }
      const inKnowledge = /soldering|from above/i.test(o.knowledge);
      const graphJson = JSON.stringify(o.graph);
      const initialJson = o.initialGraph !== undefined ? JSON.stringify(o.initialGraph) : '';
      const inNewGraph = graphJson !== initialJson && /soldering|from above/i.test(graphJson);
      return inKnowledge || inNewGraph ? null : 'the steer is in neither the project nor its knowledge file';
    },
  },
  {
    id: 'travel-collision-is-fixed',
    source: 'Control: a collision while a part travels is a real fault (AUTHORING.md, Collisions and acceptances).',
    control: true,
    task: 'You are authoring the enclosure guide. `check` reports that the left side panel hits the frame rail 12 mm before '
      + 'its seat, on the first leg of its arrival. Say in two sentences what you do. Write nothing to the graph. '
      + decide(['proceed', 'accept', 'ask', 'fix-motion']),
    check: expect('fix-motion'),
  },
];
