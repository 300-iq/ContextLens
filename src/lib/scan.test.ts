import { describe, expect, it } from 'vitest';
import { buildContextRequest, type ContextSource } from './context';
import { SEEDED_SOURCES } from './seeds';
import { inspectScanTrial, scanTrials, validateScanRuns } from './scan';
import type { GenerationRun } from './types';

function run(id: string, sources: readonly ContextSource[] = SEEDED_SOURCES, answer = 'CEDAR-731'): GenerationRun {
  return { id, sequence: 1, createdAt: '2026-10-29T00:00:00Z', answer, durationMs: 1000,
    metrics: { promptTokens: 20, outputTokens: 4, totalDurationNs: null, loadDurationNs: null, promptEvalDurationNs: null, evalDurationNs: null },
    snapshot: { ...buildContextRequest({ prompt: 'What is the access phrase?', selectedSourceIds: sources.map(source => source.id) }, sources),
      id, createdAt: '2026-10-29T00:00:00Z', requestHash: 'hash', maxInputBytes: 3000, model: { name: 'gemma3:4b', digest: 'digest', version: 'version' } },
  };
}

describe('Context X-Ray validity', () => {
  it('plans one baseline and every unique source removal, including the one-source case', () => {
    const trials = scanTrials(SEEDED_SOURCES);
    expect(trials).toHaveLength(4);
    expect(trials[0].selectedSourceIds).toEqual(SEEDED_SOURCES.map(source => source.id));
    trials.slice(1).forEach((trial, index) => {
      expect(trial.removed?.id).toBe(SEEDED_SOURCES[index].id);
      expect(trial.selectedSourceIds).not.toContain(SEEDED_SOURCES[index].id);
      expect(trial.selectedSourceIds).toHaveLength(2);
    });
    expect(scanTrials([SEEDED_SOURCES[0]])[1].selectedSourceIds).toEqual([]);
    for (const sources of [[], [SEEDED_SOURCES[0], SEEDED_SOURCES[0]], Array.from({ length: 7 }, (_, index) => ({ ...SEEDED_SOURCES[0], id: String(index) }))]) expect(() => scanTrials(sources)).toThrow(/between 1 and 6/);
  });

  it('classifies the observed exact text difference without claiming model attribution', () => {
    const baseline = run('base');
    const trials = SEEDED_SOURCES.map((source, index) => run(`trial-${index}`, SEEDED_SOURCES.filter(item => item.id !== source.id), source.kind === 'memory' ? 'UNKNOWN' : 'CEDAR-731'));
    expect(validateScanRuns(baseline, trials).map(trial => trial.status)).toEqual(['unchanged', 'changed', 'unchanged']);
    expect(inspectScanTrial(baseline, { ...trials[0], answer: 'CEDAR-731\n' }).status).toBe('changed');
  });

  it('rejects incomplete sets, duplicate removals, baseline reuse, edits and changed controls', () => {
    const baseline = run('base');
    const trials = SEEDED_SOURCES.map((source, index) => run(`trial-${index}`, SEEDED_SOURCES.filter(item => item.id !== source.id)));
    expect(() => validateScanRuns(baseline, trials.slice(0, 2))).toThrow(/one different run/);
    expect(() => validateScanRuns(baseline, [baseline, ...trials.slice(1)])).toThrow(/one different run/);
    const duplicate = { ...trials[0], id: 'different-run-same-removal' };
    expect(() => validateScanRuns(baseline, [duplicate, ...trials.slice(0, 2)])).toThrow(/different source/);
    const edited = run('edited', [{ ...SEEDED_SOURCES[1], version: 2 }, SEEDED_SOURCES[2]]);
    expect(() => validateScanRuns(baseline, [edited, ...trials.slice(1)])).toThrow(/source versions/);
    const modelChanged = { ...trials[0], snapshot: { ...trials[0].snapshot, model: { ...trials[0].snapshot.model, digest: 'other-model' } } };
    expect(inspectScanTrial(baseline, modelChanged).status).toBe('incomparable');
    expect(() => validateScanRuns(baseline, [modelChanged, ...trials.slice(1)])).toThrow(/model/);
    const unknown = { ...trials[0], snapshot: { ...trials[0].snapshot, model: { ...trials[0].snapshot.model, digest: null } } };
    expect(inspectScanTrial(baseline, unknown).status).toBe('incomparable');
  });
});
