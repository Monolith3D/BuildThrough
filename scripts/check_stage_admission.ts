import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { TimelineStep } from '../core/stage-timeline.js';
import type { BuilderSequence } from '../core/state.js';
import { at } from '../server/checked.ts';
import { datasetDocument, projectFolder } from '../server/dataset_documents.ts';
import { stubPageAddress } from '../server/node_three.ts';
import { takePluginsOption } from '../server/plugins.ts';
import { ensureNodePluginsLoaded } from '../server/plugin_runtime.ts';
import { takeProjectsOption } from '../server/project_files.ts';

stubPageAddress('?builder=1', '/builder.html');

const [
  { bootHeadlessBuilder }, { SEQUENCE_STATE }, { MODEL_STATE }, { stepAffectsVariant, consumerPreviewVariant, inBuildFor },
  { timelineRecord, timelineRecordBridgeTracks, timelineRecordTracks }, { displayedStepIndexes, stepChainAdmissionErrors },
  { stageWithheldForBuild, surfacePathWithheld }, { partsFromMotionTargets },
] = await Promise.all([
  import('../server/frames/headless_builder.ts'), import('../core/state-sequence.js'), import('../core/state-model.js'),
  import('../core/sequence.js'), import('../core/stage-timeline.js'), import('../core/step-chain.js'),
  import('../core/phase-surfaces.js'), import('../core/instance.js'),
]);

export function stageAdmissionReport(project: string, boot: ReturnType<typeof bootHeadlessBuilder>, limit = 0) {
  const t0 = Date.now();
  const seq = SEQUENCE_STATE.SEQ as BuilderSequence;
  const steps = seq.steps;
  const stageOrder = seq.stageOrder || Object.keys(seq.stageTimelines || {});
  const label = (stageId: string): string => seq.stageTimelines?.[stageId]?.label || stageId;
  const indexesOf = new Map(stageOrder.map(stageId => [stageId, steps.map((step, i) => step.stageId === stageId ? i : -1).filter(i => i >= 0)]));
  const operatedOf = new Map(stageOrder.map(stageId => {
    const keys = new Set<string>();
    for (const index of indexesOf.get(stageId) ?? []) {
      const record = timelineRecord(seq, index);
      if (record) for (const track of [...timelineRecordTracks(record), ...timelineRecordBridgeTracks(record)]) {
        if (track?.target) keys.add(at(String(track.target).split('#'), 0));
      }
    }
    return [stageId, keys] as const;
  }));
  const configs = limit ? boot.configs.slice(0, limit) : boot.configs;
  const rows: { code: string; withheld: boolean; stages: Record<string, { applies: boolean; admitted: number; displayed: number }> }[] = [];
  const folded = new Map<string, { severity: string; stageId: string; stage: string; codes: string[] }>();
  const foldedChains = new Map<string, { severity: string; key: string; headKey: string; codes: string[] }>();
  let errors = 0, warnings = 0;
  for (const config of configs) {
    const code = boot.codeOf(config);
    boot.applyCode(code);
    const vi = consumerPreviewVariant();
    const row = { code, withheld: surfacePathWithheld(boot.settings, 'builder.stage-preview', project, config), stages: {} as Record<string, { applies: boolean; admitted: number; displayed: number }> };
    const admits = (index: number): boolean => {
      const step: TimelineStep | undefined = steps[index];
      return !!step && stepAffectsVariant(step, vi);
    };
    for (const stageId of stageOrder) {
      const operated = new Set(partsFromMotionTargets(operatedOf.get(stageId) ?? []));
      const applies = [...operated].some(key => inBuildFor(key, MODEL_STATE.BUILD));
      const admittedIndexes = (indexesOf.get(stageId) ?? []).filter(admits);
      const displayed = displayedStepIndexes(steps, admittedIndexes).length;
      row.stages[stageId] = { applies, admitted: admittedIndexes.length, displayed };
      if (applies && displayed === 0) {
        const severity = stageWithheldForBuild(boot.settings, project, stageId, config) ? 'WARN' : 'ERROR', k = `${severity}|${stageId}`;
        if (severity === 'ERROR') errors++; else warnings++;
        const entry = folded.get(k) ?? { severity, stageId, stage: label(stageId), codes: [] };
        entry.codes.push(code);
        folded.set(k, entry);
      }
    }
    for (const orphan of stepChainAdmissionErrors(steps, admits)) {
      errors++;
      const entry = foldedChains.get(orphan.key) ?? { severity: 'ERROR', key: orphan.key, headKey: orphan.headKey, codes: [] };
      entry.codes.push(code);
      foldedChains.set(orphan.key, entry);
    }
    rows.push(row);
  }
  boot.clearBuild();
  return { project, rev: boot.rev as unknown, configurations: configs.length, errors, warnings, findings: [...folded.values()], chainFindings: [...foldedChains.values()], elapsedMs: Date.now() - t0, rows };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = takePluginsOption(takeProjectsOption(process.argv.slice(2)));
  const opt = (name: string, fallback: string): string => {
    const i = args.indexOf(name);
    return (i >= 0 ? args[i + 1] : undefined) ?? fallback;
  };
  const project = opt('--project', '');
  if (!project) throw new Error('stage admission: pass --project <dataset>');
  await ensureNodePluginsLoaded();
  const report = stageAdmissionReport(project, bootHeadlessBuilder(project, { projectDir: projectFolder(process.cwd(), project), sequenceFile: datasetDocument(process.cwd(), project, 'sequence') }), Number(opt('--configs', '0')) || 0);
  const jsonOut = opt('--json', '');
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 1));
  if (!args.includes('--quiet')) {
    console.log(`stage admission: ${report.configurations} configurations, rev ${String(report.rev)}, ${report.errors} ERROR, ${report.warnings} WARN (${report.elapsedMs} ms)`);
    for (const f of report.findings.sort((a, b) => a.severity.localeCompare(b.severity) || a.stageId.localeCompare(b.stageId)))
      console.log(`  ${f.severity} ${f.stage} (${f.stageId}): applies but admits no step in ${f.codes.length} configuration(s), e.g. ${f.codes.slice(0, 3).join(', ')}`);
    for (const f of report.chainFindings.sort((a, b) => a.key.localeCompare(b.key)))
      console.log(`  ${f.severity} step ${f.key} continues ${f.headKey}, which is not admitted in ${f.codes.length} configuration(s), e.g. ${f.codes.slice(0, 3).join(', ')}`);
  }
  process.exit(report.errors ? 1 : 0);
}
