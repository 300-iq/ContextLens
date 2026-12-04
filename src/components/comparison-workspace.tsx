'use client';

import { useEffect, useState } from 'react';
import { ArrowRight, Check, Download, FlaskConical, GitCompareArrows, Pin, Save, Trash2, Presentation, FileText } from 'lucide-react';
import { compareRuns, diffText, type TextChange } from '@/lib/comparison';
import type { GenerationRun, SavedComparison } from '@/lib/types';
import { ResolutionRecord } from './conflict-panel';
import { PresentationView } from './presentation-view';
import { experimentReport } from '@/lib/experiment-report';

const answerLabel = (run: GenerationRun) => `Answer ${String(run.sequence).padStart(2, '0')}`;

function ChangedText({ changes, side, highlight }: { changes: readonly TextChange[]; side: 'before' | 'after'; highlight: boolean }) {
  return <>{changes.filter(change => change.type !== (side === 'before' ? 'added' : 'removed')).map((change, index) =>
    !highlight || change.type === 'same' ? <span key={index}>{change.text}</span> : change.type === 'removed' ? <del key={index}>{change.text}</del> : <ins key={index}>{change.text}</ins>
  )}</>;
}

async function responseBody<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.error?.message || 'Could not update saved comparisons. Try again.');
  return body as T;
}

export function ComparisonWorkspace({ runs, baseline, variation, disabled, onBaseline, onVariation, onRestore, onPrepareVariation }: {
  runs: readonly GenerationRun[]; baseline: GenerationRun | null; variation: GenerationRun | null; disabled: boolean;
  onBaseline: (run: GenerationRun | null) => void; onVariation: (run: GenerationRun) => void;
  onRestore: (comparison: SavedComparison) => void; onPrepareVariation: (run: GenerationRun) => void;
}) {
  const [saved, setSaved] = useState<readonly SavedComparison[]>([]);
  const [selectedSavedId, setSelectedSavedId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [highlight, setHighlight] = useState(true);
  const [showUnchanged, setShowUnchanged] = useState(false);
  const [operation, setOperation] = useState<'save' | 'delete' | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [presenting, setPresenting] = useState(false);
  const current = baseline && variation && baseline.id !== variation.id ? compareRuns(baseline, variation) : null;
  const activeSaved = saved.find(item => item.id === selectedSavedId && item.baseline.id === baseline?.id && item.variation.id === variation?.id);
  const available = [...new Map([...runs, ...(baseline ? [baseline] : []), ...(variation ? [variation] : [])].map(run => [run.id, run])).values()].sort((a, b) => a.sequence - b.sequence);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/comparisons', { cache: 'no-store', signal: controller.signal })
      .then(response => responseBody<{ comparisons: SavedComparison[] }>(response))
      .then(body => { if (!controller.signal.aborted) { setSaved(body.comparisons); setError(null); } })
      .catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'Could not load saved comparisons.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [reload]);

  async function save() {
    if (!baseline || !variation || !current || operation || disabled || !title.trim()) return;
    setOperation('save'); setError(null); setMessage(null);
    try {
      const body = await responseBody<{ comparison: SavedComparison }>(await fetch('/api/comparisons', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, baselineRunId: baseline.id, variationRunId: variation.id }),
      }));
      setSaved(items => [body.comparison, ...items]);
      setSelectedSavedId(body.comparison.id);
      setMessage('Comparison saved on this Mac. You can reopen it after a refresh or restart.');
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not save comparison.'); }
    finally { setOperation(null); }
  }

  async function remove() {
    if (!activeSaved || operation || disabled) return;
    setOperation('delete'); setError(null); setMessage(null);
    try {
      await responseBody(await fetch('/api/comparisons', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: activeSaved.id }) }));
      setSaved(items => items.filter(item => item.id !== activeSaved.id));
      setMessage('Saved comparison removed. Both original answers remain in history.');
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not remove comparison.'); }
    finally { setOperation(null); }
  }

  function exportComparison() {
    if (!baseline || !variation || !current) return;
    const data = { format: 'contextlens-comparison', version: 1, title: title.trim() || activeSaved?.title || 'ContextLens comparison', exportedAt: new Date().toISOString(), baseline, variation, analysis: current };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url; link.download = `contextlens-comparison-${baseline.sequence}-${variation.sequence}.json`;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportReport() {
    if (!baseline || !variation || !current) return;
    const html = experimentReport(baseline, variation, title.trim() || activeSaved?.title || 'One source. Two answers.');
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url; link.download = `contextlens-report-${baseline.sequence}-${variation.sequence}.html`;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <section id="comparison-workspace" className="cl-comparison cl-surface" aria-labelledby="comparison-heading">
    <div className="cl-comparison-heading"><div><h2 id="comparison-heading" tabIndex={-1}>Answer comparison</h2></div>{current ? <button type="button" className="cl-button cl-button-present" onClick={() => setPresenting(true)}><Presentation size={17} aria-hidden="true" />Present comparison</button> : <span className="cl-comparison-badge"><GitCompareArrows size={15} aria-hidden="true" />Comparison workspace</span>}</div>
    <div className="cl-comparison-selectors">
      <div><label htmlFor="baseline-answer">Baseline answer</label><select id="baseline-answer" value={baseline?.id ?? ''} disabled={disabled || operation !== null} onChange={event => onBaseline(available.find(run => run.id === event.target.value) ?? null)}><option value="">Choose a baseline</option>{available.map(run => <option key={run.id} value={run.id}>{answerLabel(run)} · {run.answer.slice(0, 55)}</option>)}</select></div>
      <ArrowRight size={18} className="cl-comparison-direction" aria-hidden="true" />
      <div><label htmlFor="variation-answer">Compare with</label><select id="variation-answer" value={variation?.id === baseline?.id ? '' : variation?.id ?? ''} disabled={disabled || operation !== null || !baseline} onChange={event => { const run = available.find(run => run.id === event.target.value); if (run) onVariation(run); }}><option value="" disabled>Choose a different answer</option>{available.filter(run => run.id !== baseline?.id).map(run => <option key={run.id} value={run.id}>{answerLabel(run)} · {run.answer.slice(0, 55)}</option>)}</select></div>
      <div><label htmlFor="saved-comparison">Saved comparisons</label><select id="saved-comparison" value={activeSaved?.id ?? ''} disabled={loading || disabled || operation !== null} onChange={event => { const item = saved.find(item => item.id === event.target.value); if (item) { setSelectedSavedId(item.id); setTitle(item.title); setMessage(null); onRestore(item); } }}><option value="">{loading ? 'Loading comparisons…' : 'Reopen an experiment'}</option>{saved.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></div>
    </div>
    {error && <div className="cl-comparison-notice is-error" role="alert"><p>{error}</p><button type="button" className="cl-text-button" onClick={() => { setLoading(true); setReload(value => value + 1); }}>Reload comparisons</button></div>}
    {message && <p className="cl-comparison-notice" role="status">{message}</p>}
    {!current ? <div className="cl-comparison-empty"><span className="cl-comparison-empty-icon"><GitCompareArrows size={30} aria-hidden="true" /></span><h3>{baseline ? 'Your baseline is ready.' : 'Turn an answer into an experiment.'}</h3><p>{baseline ? `${answerLabel(baseline)} is pinned. Create a variation, change its context, and generate another answer.` : 'Generate an answer, then use “Create variation” to keep a baseline while you change the sources.'}</p>{baseline && <button className="cl-button cl-button-primary" type="button" disabled={disabled} onClick={() => onPrepareVariation(baseline)}>Create variation<ArrowRight size={14} aria-hidden="true" /></button>}<div className="cl-experiment-steps"><span>01 · Keep a baseline</span><span>02 · Change context</span><span>03 · Compare the result</span></div></div> : <>
      <details className={`cl-comparison-controls ${current.controlsMatch ? 'is-matched' : 'is-mixed'}`}><summary><strong>{current.controlsMatch ? 'Generation controls match' : 'Other conditions differ or are unavailable'}</strong></summary><p>{current.controlsMatch ? 'The question, model identity, Ollama version, instructions, and generation settings match.' : `Review these conditions before attributing a changed answer to context: ${current.controls.filter(control => !control.matches).map(control => control.label.toLowerCase()).join(', ')}.`}</p><div>{current.controls.map(control => <span key={control.label}>{control.matches ? <Check size={12} aria-hidden="true" /> : <span aria-hidden="true">!</span>}{control.label}: {control.matches ? 'same' : 'different / unknown'}</span>)}</div></details>
      <div className="cl-comparison-stats"><div><span>Answer</span><strong>{current.answerChanged ? 'Changed' : 'Unchanged'}</strong></div><div><span>Context changes</span><strong>{current.counts.added + current.counts.removed + current.counts.updated}<small> {current.counts.added + current.counts.removed + current.counts.updated === 1 ? 'source change' : 'source changes'}</small></strong></div><div><span>Input difference</span><strong>{current.inputByteDelta > 0 ? '+' : ''}{current.inputByteDelta.toLocaleString()}<small> bytes</small></strong></div><div><span>Conflict decisions</span><strong>{current.resolutionChanged ? 'Changed' : 'Unchanged'}</strong></div></div>
      <div className="cl-comparison-answer-heading"><h3>Answers, side by side</h3><label><input type="checkbox" checked={highlight} onChange={event => setHighlight(event.target.checked)} />Highlight answer changes</label></div>
      <div className="cl-comparison-answers">{[{ run: baseline!, side: 'before' as const, label: 'Baseline' }, { run: variation!, side: 'after' as const, label: 'Variation' }].map(({ run, side, label }) => <article key={side} className={`cl-comparison-answer ${side}`} aria-label={`${label} answer`}>
        <header><span>{side === 'before' ? <Pin size={14} aria-hidden="true" /> : <FlaskConical size={14} aria-hidden="true" />}{label}</span><span>{answerLabel(run)}</span></header><p className="cl-compare-question">{run.snapshot.prompt}</p><div className="cl-compare-answer"><ChangedText changes={current.answerDiff} side={side} highlight={highlight} /></div>
        <details className="cl-compare-request"><summary>Inspect {label.toLowerCase()} request and decisions</summary><dl><div><dt>Sources sent</dt><dd>{run.snapshot.sources.length}</dd></div><div><dt>Input bytes</dt><dd>{run.snapshot.inputBytes.toLocaleString()}</dd></div><div><dt>Response time</dt><dd>{(run.durationMs / 1000).toFixed(2)}s</dd></div><div><dt>Output tokens</dt><dd>{run.metrics.outputTokens ?? 'Unavailable'}</dd></div></dl><p>{run.snapshot.model.name} · Ollama {run.snapshot.model.version ?? 'unknown'}<br />Model digest: {run.snapshot.model.digest ?? 'unknown'}<br />Request hash: {run.snapshot.requestHash}</p><ResolutionRecord resolutions={run.snapshot.conflictResolutions} /><pre tabIndex={0} aria-label={`${label} request JSON`}>{JSON.stringify(run.snapshot.request, null, 2)}</pre></details>
      </article>)}</div>
      <p className="cl-comparison-legend"><span><del>Removed text</del> from the baseline</span><span><ins>Added text</ins> in the variation</span></p>
      <div className="cl-context-diff-heading"><div><h3>What changed in the context?</h3><p>{current.counts.added} added · {current.counts.removed} excluded · {current.counts.updated} updated · {current.counts.unchanged} unchanged</p></div><label><input type="checkbox" checked={showUnchanged} onChange={event => setShowUnchanged(event.target.checked)} />Show unchanged sources</label></div>
      <div className="cl-context-diff-list">{current.sources.filter(source => showUnchanged || source.status !== 'unchanged').map(change => {
        const text = diffText(change.before?.content ?? '', change.after?.content ?? '');
        return <details key={change.id} className={`cl-context-diff ${change.status}`} open={change.status !== 'unchanged'}><summary><span>{change.after?.title ?? change.before?.title}</span><span className="cl-diff-status">{change.status === 'removed' ? 'Excluded' : change.status}</span></summary><div className="cl-context-diff-columns">{[{ source: change.before, side: 'before' as const, label: 'Baseline' }, { source: change.after, side: 'after' as const, label: 'Variation' }].map(({ source, side, label }) => <div key={side}><strong>{label}{source ? ` · v${source.version}` : ''}</strong>{source ? <><p><ChangedText changes={text} side={side} highlight={highlight} /></p><small>{source.title} · {source.kind}<br />{source.provenance.origin} · {source.provenance.location}</small></> : <p className="cl-diff-absent">Not sent with this answer</p>}</div>)}</div></details>;
      })}{!showUnchanged && !current.sources.some(source => source.status !== 'unchanged') && <p className="cl-comparison-no-change">The same source versions were sent in both requests. {current.answerChanged ? 'The answer changed despite unchanged source content.' : 'The recorded answer is also unchanged.'}</p>}</div>
      <p className="cl-comparison-footnote">This compares recorded inputs and outputs. It does not establish which source influenced the model.</p>
      <details className="cl-comparison-utilities"><summary>Save or export comparison</summary><div className="cl-comparison-save"><div><label htmlFor="comparison-name">Experiment name</label><input id="comparison-name" maxLength={80} value={title} onChange={event => setTitle(event.target.value)} placeholder="e.g. Removing outdated memory" disabled={operation !== null} /></div><button type="button" className="cl-button cl-button-primary" disabled={disabled || operation !== null || !title.trim()} onClick={save}><Save size={15} aria-hidden="true" />{operation === 'save' ? 'Saving…' : 'Save comparison'}</button><button type="button" className="cl-button cl-button-secondary" onClick={exportReport}><FileText size={15} aria-hidden="true" />Export demo report</button><button type="button" className="cl-button cl-button-secondary" onClick={exportComparison}><Download size={15} aria-hidden="true" />Export JSON</button>{activeSaved && <button type="button" className="cl-text-button" onClick={remove} disabled={disabled || operation !== null}><Trash2 size={14} aria-hidden="true" />Remove saved comparison</button>}</div></details>
    </>}
    {presenting && baseline && variation && <PresentationView baseline={baseline} variation={variation} onClose={() => setPresenting(false)} />}
  </section>;
}
