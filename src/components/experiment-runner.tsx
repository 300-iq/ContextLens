'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, FlaskConical, GitCompareArrows, LoaderCircle, Play, Square } from 'lucide-react';
import type { ContextSource } from '@/lib/context';
import type { ContextSnapshot, GenerationRun } from '@/lib/types';

async function post<T>(path: string, body: unknown, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message || 'The experiment could not finish. Try again.');
  return result as T;
}

/** Each side is a normal immutable server preview. Runs are sequential, real,
 * persisted immediately, and retryable without duplicating a completed side. */
export function ExperimentRunner({ prompt, sources, selectedIds, disabled, connected, onBusy, onRun, onCompare }: {
  prompt: string; sources: readonly ContextSource[]; selectedIds: readonly string[]; disabled: boolean; connected: boolean;
  onBusy: (busy: boolean, generating?: boolean) => void; onRun: (run: GenerationRun, side: 'baseline' | 'variation') => void; onCompare: () => void;
}) {
  const included = sources.filter(source => selectedIds.includes(source.id));
  const [excludedId, setExcludedId] = useState(included.find(source => source.kind === 'memory')?.id ?? included[0]?.id ?? '');
  const [previews, setPreviews] = useState<readonly ContextSnapshot[] | null>(null);
  const [results, setResults] = useState<readonly GenerationRun[]>([]);
  const [phase, setPhase] = useState<'preview' | 'running' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const actionRef = useRef(false);
  const activeRef = useRef(true);
  const reviewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    activeRef.current = true;
    return () => { activeRef.current = false; controllerRef.current?.abort(); };
  }, []);

  async function review() {
    if (actionRef.current || disabled || !excludedId || !prompt.trim()) return;
    actionRef.current = true;
    setPhase('preview'); setError(null); onBusy(true);
    const controller = new AbortController(); controllerRef.current = controller;
    try {
      const a = await post<{ snapshot: ContextSnapshot }>('/api/preview', { prompt, selectedSourceIds: selectedIds }, controller.signal);
      const b = await post<{ snapshot: ContextSnapshot }>('/api/preview', { prompt, selectedSourceIds: selectedIds.filter(id => id !== excludedId) }, controller.signal);
      if (!activeRef.current || controller.signal.aborted) return;
      setPreviews([a.snapshot, b.snapshot]); setResults([]);
      requestAnimationFrame(() => reviewRef.current?.focus({ preventScroll: true }));
    } catch (error) {
      if (activeRef.current && !controller.signal.aborted) setError(error instanceof Error ? error.message : 'Could not prepare the experiment.');
    } finally {
      actionRef.current = false;
      if (activeRef.current) { setPhase(null); onBusy(false); }
    }
  }

  async function run() {
    if (actionRef.current || disabled || !connected || !previews) return;
    actionRef.current = true;
    setPhase('running'); setError(null); onBusy(true, true);
    const controller = new AbortController(); controllerRef.current = controller;
    const completed = [...results];
    try {
      for (let index = completed.length; index < previews.length; index++) {
        const { run } = await post<{ run: GenerationRun }>('/api/generate', { snapshotId: previews[index].id }, controller.signal);
        if (!activeRef.current || controller.signal.aborted) return;
        completed.push(run); setResults([...completed]);
        onRun(run, index === 0 ? 'baseline' : 'variation');
      }
    } catch (error) {
      if (activeRef.current) setError(controller.signal.aborted ? 'Experiment stopped. Completed answers are saved. You can resume with these previews or review new requests.' : error instanceof Error ? error.message : 'The experiment could not finish.');
    } finally {
      actionRef.current = false;
      if (activeRef.current) { setPhase(null); onBusy(false); }
    }
  }

  const complete = results.length === 2;
  return <section className="cl-runner cl-surface" aria-labelledby="runner-heading">
    <div className="cl-runner-heading"><span className="cl-runner-icon"><FlaskConical size={19} aria-hidden="true" /></span><div><span className="cl-kicker">A CONTROLLED EXPERIMENT</span><h2 id="runner-heading">One source. Two answers.</h2></div><span className="cl-runner-badge">A / B</span></div>
    <p className="cl-runner-description">Keep the question and model fixed. Remove one source and see what changes.</p>
    {!previews ? <div className="cl-runner-config"><div><label htmlFor="ab-source">Source to remove in B</label><select id="ab-source" value={excludedId} onChange={event => setExcludedId(event.target.value)} disabled={disabled || phase !== null}><option value="" disabled>{included.length ? 'Choose a source' : 'Include a source to start'}</option>{included.map(source => <option key={source.id} value={source.id}>{source.title} · v{source.version}</option>)}</select></div><button className="cl-button cl-button-primary" type="button" disabled={disabled || phase !== null || !excludedId || !prompt.trim()} onClick={review}>{phase === 'preview' ? <LoaderCircle size={15} className="cl-spin" aria-hidden="true" /> : <GitCompareArrows size={15} aria-hidden="true" />}{phase === 'preview' ? 'Preparing…' : 'Review A/B requests'}<ArrowRight size={14} aria-hidden="true" /></button></div> : <div className="cl-runner-review" ref={reviewRef} tabIndex={-1} aria-label="A/B request review">
      <div className="cl-trial-pair">{previews.map((snapshot, index) => <article className={`cl-trial ${results[index] ? 'is-complete' : ''}`} key={snapshot.id}>
        <header><span className="cl-trial-letter">{index === 0 ? 'A' : 'B'}</span><strong>{index === 0 ? 'All selected sources' : 'One source removed'}</strong>{results[index] && <Check size={16} aria-label="Completed" />}</header>
        <p>{snapshot.sources.length} {snapshot.sources.length === 1 ? 'source' : 'sources'} · {snapshot.inputBytes.toLocaleString()} bytes</p><ul>{snapshot.sources.map(source => <li key={source.id}>{source.title}<span>v{source.version}</span></li>)}{!snapshot.sources.length && <li>Question only · no sources</li>}</ul>
        <details><summary>Inspect exact {index === 0 ? 'A' : 'B'} request</summary><pre tabIndex={0} aria-label={`${index === 0 ? 'A' : 'B'} experiment request JSON`}>{JSON.stringify(snapshot.request, null, 2)}</pre></details>
        {results[index] && <div className="cl-trial-result">{results[index].answer}</div>}
        {phase === 'running' && results.length === index && <p className="cl-trial-progress" role="status"><LoaderCircle size={14} className="cl-spin" aria-hidden="true" />Generating answer {index === 0 ? 'A' : 'B'} locally…</p>}
      </article>)}</div>
      <div className="cl-runner-footer"><p>{complete ? 'Both answers saved. Explore the recorded differences below.' : 'Review both requests. Each answer uses exactly its saved preview.'}</p>{phase === 'running' ? <button className="cl-button cl-button-secondary" type="button" onClick={() => controllerRef.current?.abort()}><Square size={13} aria-hidden="true" />Stop experiment</button> : <><button className="cl-text-button" type="button" disabled={disabled} onClick={() => { setPreviews(null); setResults([]); setError(null); }}>New experiment</button>{complete ? <button className="cl-button cl-button-primary" type="button" onClick={onCompare}>Explore comparison<ArrowRight size={14} aria-hidden="true" /></button> : <button className="cl-button cl-button-primary" type="button" disabled={disabled || !connected || previews.some(snapshot => !snapshot.model.digest)} onClick={run}><Play size={14} aria-hidden="true" />{results.length ? 'Resume experiment' : 'Run A/B experiment'}</button>}</>}</div>
    </div>}
    {error && <p className="cl-runner-error" role="alert">{error}</p>}
    {!connected && <p className="cl-runner-offline">Connect Ollama to run the experiment. You can review both requests first.</p>}
  </section>;
}
