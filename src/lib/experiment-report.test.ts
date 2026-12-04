import { describe, expect, it } from 'vitest';
import { experimentReport } from './experiment-report';
import { buildContextRequest } from './context';
import type { GenerationRun } from './types';

function run(id: string, answer: string): GenerationRun {
  return { id, sequence: 1, createdAt: '2026-10-29T00:00:00Z', answer, durationMs: 1200,
    metrics: { promptTokens: null, outputTokens: null, totalDurationNs: null, loadDurationNs: null, promptEvalDurationNs: null, evalDurationNs: null },
    snapshot: { ...buildContextRequest({ prompt: 'What changed?', selectedSourceIds: [] }), id, createdAt: '2026-10-29T00:00:00Z', requestHash: 'hash', maxInputBytes: 3000, model: { name: 'gemma3:4b', digest: 'digest', version: 'version' } },
  };
}

describe('portable experiment report', () => {
  it('escapes source, question, answer, title, and request content as inert text', () => {
    const malicious = '<script>alert("x")</script><img src=x onerror=alert(1)>';
    const a = run('a', malicious), b = run('b', 'UNKNOWN');
    const source = { id: 'source', version: 1, kind: 'memory' as const, title: malicious, content: malicious, provenance: { origin: malicious, location: malicious } };
    const before = { ...a, snapshot: { ...a.snapshot, prompt: malicious, sources: [source] } };
    const report = experimentReport(before, b, malicious);
    expect(report).not.toContain('<script>');
    expect(report).not.toContain('<img');
    expect(report).toContain('&lt;script&gt;');
    expect(report).toContain('UNKNOWN');
    expect(report).toContain('different / unknown');
    expect(report).toContain('excluded');
    expect(report).toContain('requestHash');
  });
});
