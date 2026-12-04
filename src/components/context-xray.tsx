'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUpRight, Check, Download, LoaderCircle, Minus, Play, Presentation, Radar, Save, ScanLine, Square, Trash2, X } from 'lucide-react';
import type { ContextSource } from '@/lib/context';
import type { ContextSnapshot, GenerationRun, SavedScan } from '@/lib/types';
import { inspectScanTrial, MAX_SCAN_SOURCES, scanTrials } from '@/lib/scan';

type ScanRow = { label: string; removed: ContextSource | null; selectedSourceIds: string[]; snapshot?: ContextSnapshot };
type Phase = 'preparing' | 'running' | 'saving' | null;

async function body<T>(response: Response): Promise<T> {
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || 'The scan could not finish. Try again.');
  return data as T;
}

async function post<T>(path: string, data: unknown, signal?: AbortSignal): Promise<T> {
  return body<T>(await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal }));
}

function ScanMatrix({ sources, rows, results, running, onCompare, disabled = false }: {
  sources: readonly ContextSource[]; rows: readonly ScanRow[]; results: readonly GenerationRun[]; running: boolean;
  onCompare?: (baseline: GenerationRun, trial: GenerationRun) => void; disabled?: boolean;
}) {
  const baseline = results[0];
  return <div className="cl-xray-table-wrap" tabIndex={0} role="region" aria-label="Source removal matrix"><table className="cl-xray-matrix">
    <caption className="cl-visually-hidden">Every trial removes one source. Cells show included or removed; results compare the exact answer text with the baseline.</caption>
    <thead><tr><th scope="col">EXPERIMENT</th>{sources.map((source, index) => <th scope="col" key={source.id}><span className={`cl-xray-column-kind ${source.kind}`}>S{index + 1}</span><span>{source.title}</span></th>)}<th scope="col">MODEL ANSWER</th><th scope="col">VS. BASELINE</th>{onCompare && <th scope="col"><span className="cl-visually-hidden">Inspect comparison</span></th>}</tr></thead>
    <tbody>{rows.map((row, index) => {
      const result = results[index];
      const inspection = index && baseline && result ? inspectScanTrial(baseline, result) : null;
      const active = running && results.length === index;
      return <tr key={row.removed?.id ?? 'baseline'} className={`${index === 0 ? 'is-reference' : ''} ${inspection ? `is-${inspection.status}` : ''} ${active ? 'is-scanning' : ''}`}>
        <th scope="row"><span className="cl-xray-row-index">{String(index).padStart(2, '0')}</span><span><strong>{index === 0 ? 'Baseline' : `Without ${row.removed?.title}`}</strong><small>{index === 0 ? 'All selected sources' : 'One source removed'}</small></span></th>
        {sources.map(source => <td className="cl-xray-source-cell" key={source.id}><span className={row.selectedSourceIds.includes(source.id) ? 'is-present' : 'is-removed'}>{row.selectedSourceIds.includes(source.id) ? <Check size={15} aria-hidden="true" /> : <Minus size={15} aria-hidden="true" />}<span className="cl-visually-hidden">{row.selectedSourceIds.includes(source.id) ? 'Included' : 'Removed'}</span></span></td>)}
        <td className="cl-xray-output">{result ? <><span className="cl-xray-answer">{result.answer}</span><small>{(result.durationMs / 1000).toFixed(2)}s · {result.snapshot.inputBytes.toLocaleString()} bytes</small></> : active ? <span className="cl-xray-pending"><LoaderCircle size={13} className="cl-spin" aria-hidden="true" />Generating locally</span> : <span className="cl-xray-pending">Not run yet</span>}</td>
        <td><span className={`cl-xray-outcome ${inspection?.status ?? ''}`}>{index === 0 && result ? 'Reference' : inspection?.status === 'changed' ? 'Answer changed' : inspection?.status === 'unchanged' ? 'Same answer' : inspection?.status === 'incomparable' ? 'Controls differ' : '—'}</span></td>
        {onCompare && <td>{index > 0 && result && baseline && <button type="button" className="cl-text-button" disabled={disabled} onClick={() => onCompare(baseline, result)} aria-label={`Compare removal of ${row.removed?.title}`}>Inspect<ArrowUpRight size={12} aria-hidden="true" /></button>}</td>}
      </tr>;
    })}</tbody>
  </table></div>;
}

function ScanStage({ rows, sources, results, onClose }: { rows: readonly ScanRow[]; sources: readonly ContextSource[]; results: readonly GenerationRun[]; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inspections = results.slice(1).map(run => inspectScanTrial(results[0], run));
  const changed = inspections.filter(trial => trial.status === 'changed');
  const mixed = inspections.some(trial => trial.status === 'incomparable');
  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { dialog?.close(); document.body.style.overflow = previous; };
  }, []);
  return <dialog className="cl-presentation cl-xray-stage" ref={dialogRef} aria-labelledby="xray-stage-heading" onCancel={onClose}>
    <header className="cl-presentation-header"><span><Radar size={24} aria-hidden="true" />ContextLens<span className="cl-presentation-label">CONTEXT X-RAY</span></span><button className="cl-presentation-close" type="button" onClick={onClose} aria-label="Close X-Ray presentation"><X size={18} aria-hidden="true" />Close</button></header>
    <div className="cl-xray-stage-body"><p className="cl-presentation-eyebrow">ONE QUESTION. EVERY SOURCE UNDER THE LENS.</p><h2 id="xray-stage-heading">{mixed ? 'The conditions changed. Review the runs.' : changed.length ? `${changed.length} ${changed.length === 1 ? 'removal' : 'removals'}. A different answer.` : 'Every removal. The same answer.'}</h2><p className="cl-presentation-question">{results[0].snapshot.prompt}</p>
      <div className="cl-xray-stage-reference"><span>BASELINE ANSWER</span><strong>{results[0].answer}</strong><span>{sources.length} sources · {results.length} saved runs</span></div>
      <ScanMatrix sources={sources} rows={rows} results={results} running={false} />
      {mixed && <p className="cl-xray-stage-finding">Some runs have different or unavailable generation controls. Those rows are marked “Controls differ” and cannot be saved as a matched scan.</p>}
      {changed.length > 0 && <p className="cl-xray-stage-finding"><ScanLine size={18} aria-hidden="true" />Removing {changed.map(trial => trial.removed?.title).join(', ')} changed the recorded answer.</p>}
      <p className="cl-xray-caveat">One recorded run per removal. This measures observed answer sensitivity, not model attention or causal proof.</p>
    </div>
  </dialog>;
}

export function ContextXRay({ prompt, sources, selectedIds, disabled, blocked, connected, onBusy, onRun, onCompare, onLoadDemo, onEditContext }: {
  prompt: string; sources: readonly ContextSource[]; selectedIds: readonly string[]; disabled: boolean; blocked: boolean; connected: boolean;
  onBusy: (busy: boolean, generating?: boolean) => void; onRun: (run: GenerationRun) => void;
  onCompare: (baseline: GenerationRun, trial: GenerationRun) => void; onLoadDemo: () => void; onEditContext: () => void;
}) {
  const included = sources.filter(source => selectedIds.includes(source.id));
  const eligible = included.length > 0 && included.length <= MAX_SCAN_SOURCES && !blocked && Boolean(prompt.trim());
  const [rows, setRows] = useState<readonly ScanRow[] | null>(null);
  const [results, setResults] = useState<readonly GenerationRun[]>([]);
  const [phase, setPhase] = useState<Phase>(null);
  const [prepared, setPrepared] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [title, setTitle] = useState('Context X-Ray');
  const [saved, setSaved] = useState<readonly SavedScan[]>([]);
  const [savedId, setSavedId] = useState('');
  const [loadingSaved, setLoadingSaved] = useState(true);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [libraryRevision, setLibraryRevision] = useState(0);
  const [presenting, setPresenting] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const actionRef = useRef(false);
  const activeRef = useRef(true);
  const reviewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    activeRef.current = true;
    return () => { activeRef.current = false; controllerRef.current?.abort(); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/scans', { cache: 'no-store', signal: controller.signal }).then(response => body<{ scans: SavedScan[] }>(response))
      .then(data => { if (!controller.signal.aborted) { setSaved(data.scans); setLibraryError(null); } })
      .catch(error => { if (!controller.signal.aborted) setLibraryError(error instanceof Error ? error.message : 'Could not load saved scans.'); })
      .finally(() => { if (!controller.signal.aborted) setLoadingSaved(false); });
    return () => controller.abort();
  }, [libraryRevision]);
  useEffect(() => {
    if (phase !== 'running') return;
    const start = Date.now();
    const interval = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(interval);
  }, [phase]);

  async function review() {
    if (!eligible || disabled || actionRef.current) return;
    actionRef.current = true; setPhase('preparing'); setPrepared(0); setError(null); setMessage(null); onBusy(true);
    const controller = new AbortController(); controllerRef.current = controller;
    try {
      const planned: ScanRow[] = [];
      for (const trial of scanTrials(included)) {
        const { snapshot } = await post<{ snapshot: ContextSnapshot }>('/api/preview', { prompt, selectedSourceIds: trial.selectedSourceIds }, controller.signal);
        if (!activeRef.current || controller.signal.aborted) return;
        planned.push({ ...trial, snapshot }); setPrepared(planned.length);
      }
      setRows(planned); setResults([]); setSavedId('');
      requestAnimationFrame(() => reviewRef.current?.focus({ preventScroll: true }));
    } catch (error) { if (activeRef.current) setError(controller.signal.aborted ? 'Preparation stopped. No new answers were generated.' : error instanceof Error ? error.message : 'Could not prepare the scan.'); }
    finally { actionRef.current = false; if (activeRef.current) { setPhase(null); onBusy(false); } }
  }

  async function run() {
    if (!rows || disabled || actionRef.current || !connected || rows.some(row => !row.snapshot?.model.digest)) return;
    actionRef.current = true; setPhase('running'); setElapsed(0); setError(null); setMessage(null); onBusy(true, true);
    const controller = new AbortController(); controllerRef.current = controller;
    const completed = [...results];
    try {
      for (let index = completed.length; index < rows.length; index++) {
        const { run } = await post<{ run: GenerationRun }>('/api/generate', { snapshotId: rows[index].snapshot!.id }, controller.signal);
        if (!activeRef.current || controller.signal.aborted) return;
        completed.push(run); setResults([...completed]); onRun(run);
      }
    } catch (error) { if (activeRef.current) setError(controller.signal.aborted ? 'Scan stopped. Completed answers are saved. Resume to run the remaining trials, or review a new scan.' : error instanceof Error ? error.message : 'The scan could not finish.'); }
    finally { actionRef.current = false; if (activeRef.current) { setPhase(null); onBusy(false); } }
  }

  async function save() {
    if (!complete || disabled || actionRef.current || !title.trim()) return;
    actionRef.current = true; setPhase('saving'); setError(null); onBusy(true);
    try {
      const { scan } = await post<{ scan: SavedScan }>('/api/scans', { title, baselineRunId: results[0].id, trialRunIds: results.slice(1).map(run => run.id) });
      if (!activeRef.current) return;
      setSaved(items => [scan, ...items]); setSavedId(scan.id); setMessage('X-Ray scan saved on this Mac. Reopen it after a refresh or restart.');
    } catch (error) { if (activeRef.current) setError(error instanceof Error ? error.message : 'Could not save scan.'); }
    finally { actionRef.current = false; if (activeRef.current) { setPhase(null); onBusy(false); } }
  }

  async function remove() {
    if (!savedId || disabled || actionRef.current) return;
    actionRef.current = true; setPhase('saving'); setError(null); onBusy(true);
    try {
      await body(await fetch('/api/scans', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: savedId }) }));
      if (!activeRef.current) return;
      setSaved(items => items.filter(item => item.id !== savedId)); setSavedId(''); setMessage('Saved scan removed. All original answers remain in history.');
    } catch (error) { if (activeRef.current) setError(error instanceof Error ? error.message : 'Could not remove scan.'); }
    finally { actionRef.current = false; if (activeRef.current) { setPhase(null); onBusy(false); } }
  }

  function restore(scan: SavedScan) {
    if (disabled || actionRef.current) return;
    const trials = scanTrials(scan.baseline.snapshot.sources);
    const restored = [scan.baseline, ...trials.slice(1).map(trial => scan.trials.find(run => inspectScanTrial(scan.baseline, run).removed?.id === trial.removed?.id)!)];
    setRows(trials.map((trial, index) => ({ ...trial, snapshot: restored[index].snapshot }))); setResults(restored);
    setTitle(scan.title); setSavedId(scan.id); setError(null); setMessage('Showing a saved X-Ray scan. These are original recorded runs; the current draft is unchanged.');
  }

  function exportScan() {
    if (!results[0]) return;
    const data = { format: 'contextlens-xray', version: 1, title, exportedAt: new Date().toISOString(), baseline: results[0], trials: results.slice(1), analysis: results.slice(1).map(run => inspectScanTrial(results[0], run)) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = `contextlens-xray-${results[0].sequence}.json`;
    document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const displaySources = rows?.[0].snapshot?.sources ?? included;
  const complete = Boolean(rows && results.length === rows.length);
  const inspections = results.slice(1).map(run => inspectScanTrial(results[0], run));
  const changed = inspections.filter(trial => trial.status === 'changed');
  const comparable = inspections.every(trial => trial.status !== 'incomparable');
  const ownBusy = phase !== null;

  return <section id="xray-scan" className="cl-xray cl-surface" aria-labelledby="xray-heading">
    <header className="cl-xray-heading"><div className="cl-xray-title"><span className="cl-xray-mark"><Radar size={22} strokeWidth={1.5} aria-hidden="true" /></span><h2 id="xray-heading">{complete ? 'Scan results' : rows ? 'Ready to scan' : 'Set up your scan'}</h2></div><details className="cl-xray-library"><summary>Saved scans{saved.length > 0 ? ` (${saved.length})` : ''}</summary><label htmlFor="saved-xray" className="cl-visually-hidden">Saved scans</label><select id="saved-xray" value={savedId} disabled={disabled || ownBusy || loadingSaved} onChange={event => { const scan = saved.find(scan => scan.id === event.target.value); if (scan) restore(scan); }}><option value="">{loadingSaved ? 'Loading scans…' : 'Reopen a scan'}</option>{saved.map(scan => <option value={scan.id} key={scan.id}>{scan.title}</option>)}</select></details></header>
    {!rows && <div className="cl-xray-intro"><p>Run a baseline, then remove each source one at a time.</p><button className="cl-button cl-button-secondary" type="button" disabled={disabled || ownBusy} onClick={onLoadDemo}><ScanLine size={14} aria-hidden="true" />Load X-Ray demo</button></div>}
    {libraryError && <div className="cl-xray-notice" role="alert">{libraryError}<button type="button" className="cl-text-button" onClick={() => { setLoadingSaved(true); setLibraryRevision(value => value + 1); }}>Reload scans</button></div>}
    <div className="cl-xray-question"><div className="cl-xray-question-label"><span>QUESTION</span>{!rows && <button className="cl-text-button" type="button" disabled={disabled || ownBusy} onClick={onEditContext}>Edit context<ArrowUpRight size={12} aria-hidden="true" /></button>}</div><p>{rows?.[0].snapshot?.prompt ?? prompt}</p>{!rows && <div className="cl-xray-source-chips">{included.map(source => <span key={source.id} className={source.kind}><Check size={11} aria-hidden="true" />{source.title}</span>)}</div>}</div>
    {rows ? <div className="cl-xray-review" ref={reviewRef} tabIndex={-1} aria-label="X-Ray request review"><ScanMatrix sources={displaySources} rows={rows} results={results} running={phase === 'running'} disabled={disabled || ownBusy} onCompare={onCompare} /></div> : !eligible && <div className="cl-xray-empty"><p>{blocked ? 'Your sources contain competing facts. Resolve them in the workbench, or load the X-Ray demo.' : included.length > MAX_SCAN_SOURCES ? `Select up to ${MAX_SCAN_SOURCES} sources for a focused scan.` : 'Select a source and enter a question, or load the X-Ray demo.'}</p></div>}
    {rows && <details className="cl-xray-payloads"><summary>Inspect all {rows.length} reviewed requests and hashes</summary><div>{rows.map((row, index) => <details key={row.snapshot!.id}><summary>{index === 0 ? 'Baseline' : row.label} · {row.snapshot!.inputBytes.toLocaleString()} bytes</summary><p>SHA-256: {row.snapshot!.requestHash}</p><pre tabIndex={0} aria-label={`X-Ray request ${index} JSON`}>{JSON.stringify(row.snapshot!.request, null, 2)}</pre></details>)}</div></details>}
    {phase === 'preparing' && <p className="cl-xray-progress" role="status"><LoaderCircle size={14} className="cl-spin" aria-hidden="true" />Preparing exact requests… {prepared} / {included.length + 1}</p>}
    {results.length > 0 && <p className="cl-xray-result-summary" aria-live="polite">{results.length} / {rows?.length} runs complete{inspections.length > 0 && ` · ${changed.length} changed ${changed.length === 1 ? 'answer' : 'answers'} · ${comparable ? 'Matching generation controls' : 'Generation controls differ'}`}</p>}
    {complete && changed.length > 0 && <div className="cl-xray-finding"><span><ScanLine size={19} aria-hidden="true" /></span><p><strong>The answer changed when a source disappeared.</strong>Removing {changed.map(trial => trial.removed?.title).join(', ')} changed the recorded answer. Inspect a row to see the exact difference.</p></div>}
    {message && <p className="cl-xray-notice" role="status">{message}</p>}{error && <p className="cl-xray-notice is-error" role="alert">{error}</p>}
    <div className="cl-xray-actions"><p>{phase === 'running' ? <><span className="cl-signal-dot" />Scanning locally · {elapsed}s · {results.length} / {rows?.length} answers saved</> : complete ? 'Scan complete. Ready to present.' : rows ? `${rows.length} requests ready for review. Each answer uses exactly its saved request.` : `${included.length + 1} local runs · Review the requests before starting.`}</p><div>{phase === 'preparing' || phase === 'running' ? <button className="cl-button cl-button-secondary" type="button" onClick={() => controllerRef.current?.abort()}><Square size={12} aria-hidden="true" />Stop scan</button> : rows ? <><button className="cl-text-button" type="button" disabled={disabled || ownBusy} onClick={() => { setRows(null); setResults([]); setSavedId(''); setError(null); setMessage(null); }}>New scan</button>{complete ? <><button className="cl-button cl-button-primary" type="button" onClick={() => setPresenting(true)}><Presentation size={15} aria-hidden="true" />Present X-Ray</button></> : <button className="cl-button cl-button-primary" type="button" disabled={disabled || ownBusy || !connected || rows.some(row => !row.snapshot?.model.digest)} onClick={run}><Play size={14} aria-hidden="true" />{results.length ? 'Resume X-Ray scan' : 'Start X-Ray scan'}</button>}</> : <button className="cl-button cl-button-primary" type="button" disabled={!eligible || disabled || ownBusy} onClick={review}><Radar size={15} aria-hidden="true" />Review X-Ray requests<ArrowDown size={13} aria-hidden="true" /></button>}</div></div>
    {complete && <details className="cl-xray-utilities"><summary>Save or export scan</summary><div className="cl-xray-save"><div><label htmlFor="xray-title">Scan name</label><input id="xray-title" value={title} onChange={event => setTitle(event.target.value)} maxLength={80} disabled={disabled || ownBusy} /></div><button className="cl-button cl-button-secondary" type="button" disabled={!comparable || !title.trim() || disabled || ownBusy} onClick={save}><Save size={14} aria-hidden="true" />{phase === 'saving' ? 'Saving…' : 'Save X-Ray scan'}</button><button className="cl-button cl-button-secondary" type="button" onClick={exportScan}><Download size={14} aria-hidden="true" />Export scan</button>{savedId && <button className="cl-text-button" type="button" disabled={disabled || ownBusy} onClick={remove}><Trash2 size={12} aria-hidden="true" />Remove saved scan</button>}</div></details>}
    {!connected && <p className="cl-xray-caveat">Connect Ollama and review fresh requests to generate a scan. Saved scans remain available.</p>}
    <p className="cl-xray-caveat">One run per removal. Changes reflect recorded answer text, not model attention or causal proof.</p>
    {presenting && rows && results.length > 0 && <ScanStage sources={displaySources} rows={rows} results={results} onClose={() => setPresenting(false)} />}
  </section>;
}
