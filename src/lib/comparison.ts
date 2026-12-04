import type { ContextSource } from './context';
import type { GenerationRun } from './types';

export type TextChange = Readonly<{ type: 'same' | 'added' | 'removed'; text: string }>;
export type SourceChange = Readonly<{
  id: string;
  status: 'added' | 'removed' | 'updated' | 'unchanged';
  before?: ContextSource;
  after?: ContextSource;
}>;

// Bound the LCS table so unusually large imported historical text cannot freeze
// the browser. The fallback still preserves the complete before and after text.
export function diffText(before: string, after: string): readonly TextChange[] {
  if (before === after) return before ? [{ type: 'same', text: before }] : [];
  const a = before.match(/\s+|[^\s]+/gu) ?? [];
  const b = after.match(/\s+|[^\s]+/gu) ?? [];
  if ((a.length + 1) * (b.length + 1) > 250_000) return [
    ...(before ? [{ type: 'removed' as const, text: before }] : []),
    ...(after ? [{ type: 'added' as const, text: after }] : []),
  ];
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    table[i * width + j] = a[i] === b[j] ? 1 + table[(i + 1) * width + j + 1] : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
  }
  const changes: { type: TextChange['type']; text: string }[] = [];
  const append = (type: TextChange['type'], text: string) => {
    if (changes.at(-1)?.type === type) changes[changes.length - 1].text += text;
    else changes.push({ type, text });
  };
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { append('same', a[i++]); j++; }
    else if (i < a.length && (j === b.length || table[(i + 1) * width + j] >= table[i * width + j + 1])) append('removed', a[i++]);
    else append('added', b[j++]);
  }
  return changes;
}

// Sort object keys for comparisons; JSON property order does not change meaning.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).filter(([, value]) => value !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${JSON.stringify(key)}:${canonical(value)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

export function compareRuns(baseline: GenerationRun, variation: GenerationRun) {
  const before = new Map(baseline.snapshot.sources.map(source => [source.id, source]));
  const after = new Map(variation.snapshot.sources.map(source => [source.id, source]));
  const sources: SourceChange[] = [...new Set([...before.keys(), ...after.keys()])].map(id => {
    const old = before.get(id), current = after.get(id);
    return { id, before: old, after: current, status: !old ? 'added' : !current ? 'removed' : canonical(old) === canonical(current) ? 'unchanged' : 'updated' };
  });
  const left = baseline.snapshot, right = variation.snapshot;
  const controls = [
    { label: 'Question', matches: left.prompt === right.prompt },
    { label: 'Model identity', matches: Boolean(left.model.digest && right.model.digest && left.model.digest === right.model.digest && left.model.name === right.model.name && left.request.model === right.request.model) },
    { label: 'Ollama version', matches: Boolean(left.model.version && right.model.version && left.model.version === right.model.version) },
    { label: 'Generation settings', matches: canonical(left.request.options) === canonical(right.request.options) },
    { label: 'System instructions', matches: canonical(left.request.messages.filter(message => message.role === 'system')) === canonical(right.request.messages.filter(message => message.role === 'system')) },
  ];
  return {
    sources, controls,
    controlsMatch: controls.every(control => control.matches),
    counts: Object.fromEntries(['added', 'removed', 'updated', 'unchanged'].map(status => [status, sources.filter(source => source.status === status).length])) as Record<SourceChange['status'], number>,
    answerChanged: baseline.answer !== variation.answer,
    answerDiff: diffText(baseline.answer, variation.answer),
    inputByteDelta: right.inputBytes - left.inputBytes,
    resolutionChanged: canonical(left.conflictResolutions ?? []) !== canonical(right.conflictResolutions ?? []),
  };
}
