import type { ContextSource } from './context';
import { compareRuns } from './comparison';
import { WorkbenchError } from './errors';
import type { GenerationRun } from './types';

export const MAX_SCAN_SOURCES = 6;

export function scanTrials(sources: readonly ContextSource[]) {
  if (!sources.length || sources.length > MAX_SCAN_SOURCES || new Set(sources.map(source => source.id)).size !== sources.length) {
    throw new WorkbenchError('INVALID_SCAN', `Select between 1 and ${MAX_SCAN_SOURCES} different sources for an X-Ray scan.`, 400);
  }
  return [
    { label: 'Baseline · all sources', removed: null, selectedSourceIds: sources.map(source => source.id) },
    ...sources.map(source => ({ label: `Without ${source.title}`, removed: source, selectedSourceIds: sources.filter(item => item.id !== source.id).map(item => item.id) })),
  ];
}

export function inspectScanTrial(baseline: GenerationRun, trial: GenerationRun) {
  const comparison = compareRuns(baseline, trial);
  const removed = comparison.sources.filter(source => source.status === 'removed');
  const validRemoval = removed.length === 1 && comparison.counts.added === 0 && comparison.counts.updated === 0 && trial.snapshot.sources.length === baseline.snapshot.sources.length - 1;
  return { ...comparison, removed: removed[0]?.before, validRemoval,
    status: !validRemoval || !comparison.controlsMatch || comparison.resolutionChanged ? 'incomparable' as const : comparison.answerChanged ? 'changed' as const : 'unchanged' as const };
}

// Persist only complete, genuine leave-one-out sets. A same-length arbitrary
// comparison or a run with different question/model/settings is not a scan.
export function validateScanRuns(baseline: GenerationRun, trials: readonly GenerationRun[]) {
  scanTrials(baseline.snapshot.sources);
  if (trials.length !== baseline.snapshot.sources.length || new Set([baseline.id, ...trials.map(run => run.id)]).size !== trials.length + 1) {
    throw new WorkbenchError('INVALID_SCAN', 'A completed scan needs a baseline and one different run for each source removal.', 400);
  }
  const inspected = trials.map(trial => inspectScanTrial(baseline, trial));
  if (inspected.some(trial => trial.status === 'incomparable') || new Set(inspected.map(trial => trial.removed?.id)).size !== trials.length) {
    throw new WorkbenchError('INVALID_SCAN', 'Each scan trial must remove a different source and preserve all other source versions, question, model, instructions, settings, and decisions.', 400);
  }
  return inspected;
}
