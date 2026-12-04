import { describe, expect, it } from 'vitest';
import { compareRuns, diffText } from './comparison';
import { buildContextRequest, type ContextSource } from './context';
import { SEEDED_SOURCES } from './seeds';
import type { GenerationRun } from './types';

function run(sequence: number, sources: readonly ContextSource[] = SEEDED_SOURCES): GenerationRun {
  const built = buildContextRequest({ prompt: 'What is the access phrase?', selectedSourceIds: sources.map(source => source.id) }, sources);
  return { id: `run-${sequence}`, sequence, createdAt: '2030-01-01T00:00:00Z', answer: 'CEDAR-731', durationMs: 1000,
    metrics: { promptTokens: 100, outputTokens: 5, totalDurationNs: 1, loadDurationNs: 1, promptEvalDurationNs: 1, evalDurationNs: 1 },
    snapshot: { ...built, id: `snapshot-${sequence}`, createdAt: '2030-01-01T00:00:00Z', maxInputBytes: 3000, requestHash: 'hash', model: { name: 'gemma3:4b', digest: 'digest', version: 'version' } },
  };
}

describe('comparison fidelity', () => {
  it.each([['', ''], ['', 'Added'], ['Removed', ''], ['CEDAR-731', 'AMBER-842'], ['a a b', 'a b a'], ['你好 🌿\n a', '你好 🍃\n  b'], ['One\n\nline', 'One\nline']])('reconstructs both complete answers: %j to %j', (before, after) => {
    const changes = diffText(before, after);
    expect(changes.filter(change => change.type !== 'added').map(change => change.text).join('')).toBe(before);
    expect(changes.filter(change => change.type !== 'removed').map(change => change.text).join('')).toBe(after);
  });
  it('bounds large text comparisons without losing either input', () => {
    const before = 'old '.repeat(1000), after = 'new '.repeat(1000);
    expect(diffText(before, after)).toEqual([{ type: 'removed', text: before }, { type: 'added', text: after }]);
  });
  it('distinguishes removed, added, updated and unchanged sources by stable ID', () => {
    const first = run(1);
    const updated = { ...SEEDED_SOURCES[1], content: 'Access phrase: AMBER-842', version: 2 };
    const added = { ...SEEDED_SOURCES[0], id: 'new-source' };
    const second = { ...run(2, [SEEDED_SOURCES[0], updated, added]), answer: 'AMBER-842' };
    const comparison = compareRuns(first, second);
    expect(comparison.counts).toEqual({ added: 1, removed: 1, updated: 1, unchanged: 1 });
    expect(comparison.controlsMatch).toBe(true);
    expect(comparison.answerChanged).toBe(true);
    expect(comparison.sources.find(source => source.status === 'updated')?.before?.content).toContain('CEDAR-731');
    expect(first.snapshot.sources[1].version).toBe(1);
  });
  it('flags question, model, version, instructions and settings differences', () => {
    const first = run(1), second = structuredClone(run(2));
    const changed = { ...second, snapshot: { ...second.snapshot, prompt: 'A different question', model: { name: 'other', digest: null, version: null }, request: { ...second.snapshot.request, options: { ...second.snapshot.request.options, temperature: 0.5 }, messages: [{ role: 'system' as const, content: 'Changed instructions' }] } } } as unknown as GenerationRun;
    expect(compareRuns(first, changed).controls.every(control => !control.matches)).toBe(true);
    const unknown = { ...second, snapshot: { ...second.snapshot, model: { ...second.snapshot.model, digest: null } } };
    expect(compareRuns(first, unknown).controlsMatch).toBe(false);
  });
  it('handles unchanged answers, metadata-only source changes, and empty selections', () => {
    expect(compareRuns(run(1, []), run(2, [])).counts).toEqual({ added: 0, removed: 0, updated: 0, unchanged: 0 });
    expect(compareRuns(run(1), run(2)).answerChanged).toBe(false);
    const renamed = { ...SEEDED_SOURCES[0], title: 'New title', version: 2 };
    expect(compareRuns(run(1), run(2, [renamed, ...SEEDED_SOURCES.slice(1)])).counts.updated).toBe(1);
  });
});
