import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { stubPageAddress } from '../server/node_three.ts';
import { at } from '../server/checked.ts';
import type { BuilderSequence } from '../core/state.js';
import type { TimelineStep } from '../core/stage-timeline.js';
import { datasetDocument, projectFolder } from '../server/dataset_documents.ts';

stubPageAddress('?builder=1', '/builder.html');

const { bootHeadlessBuilder } = await import('../server/frames/headless_builder.ts');
const { SEQUENCE_STATE } = await import('../core/state-sequence.js');
const { MODEL_STATE } = await import('../core/state-model.js');
const { stepAffectsVariant, consumerPreviewVariant, inBuildFor } = await import('../core/sequence.js');
const { timelineRecord, timelineRecordBridgeTracks, timelineRecordTracks } = await import('../core/stage-timeline.js');
const { displayedStepIndexes, stepChainAdmissionErrors } = await import('../core/step-chain.js');
const { surfacePathWithheld } = await import('../core/phase-surfaces.js');
const { partsFromMotionTargets } = await import('../core/instance.js');

export function stageAdmissionReport(project: string, boot: ReturnType<typeof bootHeadlessBuilder>, limit = 0) {
const t0 = Date.now();
const seq = SEQUENCE_STATE.SEQ as BuilderSequence, steps = seq.steps;
const stageOrder = seq.stageOrder || Object.keys(seq.stageTimelines || {});
const label = (stageId: string): string => seq.stageTimelines?.[stageId]?.label || stageId;
const stepsOf = new Map(stageOrder.map(stageId => [stageId, steps.filter(step => step.stageId === stageId)]));
const indexesOf = new Map(stageOrder.map(stageId => [stageId, steps.map((step, index) => step.stageId === stageId ? index : -1).filter(index => index >= 0)]));
const operatedOf = new Map(stageOrder.map(stageId => {
  const keys = new Set<string>();
  const stageSteps: TimelineStep[] = stepsOf.get(stageId) ?? [];
  stageSteps.forEach(step => {
    const record = timelineRecord(seq, steps.indexOf(step)); if (!record) return;
    [...timelineRecordTracks(record), ...timelineRecordBridgeTracks(record)].forEach(track => { if (track && track.target) keys.add(at(String(track.target).split('#'), 0)); });
  });
  return [stageId, keys] as const;
}));
const withheld = (config: Record<string, unknown>): boolean => surfacePathWithheld(boot.settings, 'builder.stage-preview', project, config);

interface StageRow { applies: boolean; admitted: number; displayed: number }
interface Finding { severity: 'ERROR' | 'WARN'; code: string; stageId: string; stage: string; operated: number }
interface ChainFinding { severity: 'ERROR'; code: string; key: string; headKey: string }

const configs = limit ? boot.configs.slice(0, limit) : boot.configs;
const findings: Finding[] = [], chainFindings: ChainFinding[] = [];
const rows: {code: string; withheld: boolean; stages: Record<string, StageRow>}[] = [];
let errors = 0, warnings = 0;
for (const config of configs) {
  const code = boot.codeOf(config);
  boot.applyCode(code);
  const vi = consumerPreviewVariant();
  const row: {code: string; withheld: boolean; stages: Record<string, StageRow>} = {code, withheld: withheld(config), stages: {}};
  const admits = (index: number): boolean => { const step = steps[index]; return !!step && stepAffectsVariant(step, vi); };
  for (const stageId of stageOrder) {
    let applies = false;
    const operated = new Set(partsFromMotionTargets(operatedOf.get(stageId) ?? []));
    for (const key of operated) { if (inBuildFor(key, MODEL_STATE.BUILD)) { applies = true; break; } }
    const admittedIndexes = (indexesOf.get(stageId) ?? []).filter(admits);
    const admitted = admittedIndexes.length;
    const displayed = displayedStepIndexes(steps, admittedIndexes).length;
    row.stages[stageId] = {applies, admitted, displayed};
    if (applies && displayed === 0) {
      const severity = row.withheld ? 'WARN' : 'ERROR';
      if (severity === 'ERROR') errors++; else warnings++;
      findings.push({severity, code, stageId, stage: label(stageId), operated: operated.size});
    }
  }
  for (const orphan of stepChainAdmissionErrors(steps, admits)) {
    errors++;
    chainFindings.push({severity: 'ERROR', code, ...orphan});
  }
  rows.push(row);
}
boot.clearBuild();
const folded = new Map<string, {severity: string; stageId: string; stage: string; codes: string[]}>();
findings.forEach(f => { const k = f.severity + '|' + f.stageId; const e = folded.get(k) || {severity: f.severity, stageId: f.stageId, stage: f.stage, codes: []}; e.codes.push(f.code); folded.set(k, e); });
const foldedChains = new Map<string, {severity: string; key: string; headKey: string; codes: string[]}>();
chainFindings.forEach(f => { const e = foldedChains.get(f.key) || {severity: f.severity, key: f.key, headKey: f.headKey, codes: []}; e.codes.push(f.code); foldedChains.set(f.key, e); });
const report = {project, rev: boot.rev as unknown, configurations: configs.length, errors, warnings,
  findings: [...folded.values()], chainFindings: [...foldedChains.values()], elapsedMs: Date.now() - t0};
return {...report, rows};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
const args = process.argv.slice(2);
const opt = (name: string, fallback: string): string => { const i = args.indexOf(name); return (i >= 0 ? args[i + 1] : undefined) ?? fallback; };
const project = opt('--project', '');
if (!project) throw new Error('stage admission: pass --project <dataset>');
const limit = Number(opt('--configs', '0')) || 0;
const jsonOut = opt('--json', '');
const quiet = args.includes('--quiet');

const report = stageAdmissionReport(project, bootHeadlessBuilder(project, { projectDir: projectFolder(process.cwd(), project),
  sequenceFile: datasetDocument(process.cwd(), project, 'sequence') }), limit);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 1));
if (!quiet) {
  console.log(`stage admission: ${report.configurations} configurations, rev ${String(report.rev)}, ${report.errors} ERROR, ${report.warnings} WARN (${report.elapsedMs} ms)`);
  report.findings.sort((a, b) => a.severity.localeCompare(b.severity) || a.stageId.localeCompare(b.stageId)).forEach(f => {
    console.log(`  ${f.severity} ${f.stage} (${f.stageId}): applies but admits no step in ${f.codes.length} configuration(s), e.g. ${f.codes.slice(0, 3).join(', ')}`);
  });
  report.chainFindings.sort((a, b) => a.key.localeCompare(b.key)).forEach(f => {
    console.log(`  ${f.severity} step ${f.key} continues ${f.headKey}, which is not admitted in ${f.codes.length} configuration(s), e.g. ${f.codes.slice(0, 3).join(', ')}`);
  });
}
process.exit(report.errors ? 1 : 0);
}
