'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  CircleHelp,
  Clock3,
  Code2,
  FileText,
  Layers3,
  LoaderCircle,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  ScanEye,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  WifiOff,
  Plus,
  Pencil,
  Trash2,
  GitCompareArrows,
  FlaskConical,
} from 'lucide-react';
import { DEFAULT_PROMPT } from '@/lib/seeds';
import type { ContextSource } from '@/lib/context';
import type { ContextSnapshot, GenerationRun, HealthStatus, HistoryPage, SavedComparison } from '@/lib/types';
import { ComparisonWorkspace } from './comparison-workspace';
import { MemoryEditor } from './memory-editor';
import { ConflictPanel, ResolutionRecord } from './conflict-panel';
import { excludedByChoices, findConflicts, validChoice, type ConflictChoice, type StructuredFact } from '@/lib/conflicts';
import { ContextMap } from './context-map';
import { ExperimentRunner } from './experiment-runner';
import { EXPERIMENTS, type ExperimentId } from '@/lib/experiments';
import { ContextXRay } from './context-xray';
import { DocumentLibrary, type ImportedDocument } from './document-library';
import type { DocumentSummary } from '@/lib/documents';

type View = 'xray' | 'documents' | 'workbench' | 'comparisons';
const VIEWS = {
  xray: { hash: '#xray-scan', title: 'Context X-Ray', description: 'Discover which source changes the answer.' },
  documents: { hash: '#documents', title: 'Documents', description: 'A private library. An inspectable source for every answer.' },
  workbench: { hash: '#workspace', title: 'Workbench', description: 'Shape the context. Ask a question. Inspect the result.' },
  comparisons: { hash: '#comparison-workspace', title: 'Comparisons', description: 'See exactly what changed between two answers.' },
} as const;
function viewFromHash(hash: string): View {
  if (hash === '#documents') return 'documents';
  if (['#comparison-workspace', '#comparison-heading'].includes(hash)) return 'comparisons';
  if (['#workspace', '#question', '#demo-scenarios', '#live-context', '#context-heading'].includes(hash)) return 'workbench';
  return 'xray';
}

type BusyState = 'preview' | 'generation' | 'memory' | 'scenario' | 'experiment' | 'scan' | 'document' | null;
type Notice = { kind: 'error' | 'info'; message: string } | null;

const SOURCE_PRESENTATION = {
  memory: { label: 'Saved memory', icon: BookOpen, className: 'memory' },
  conversation: { label: 'Conversation', icon: MessageSquare, className: 'conversation' },
  document: { label: 'Document passage', icon: FileText, className: 'document' },
};

async function readResponse<T>(response: Response): Promise<T> {
  let data: T & { error?: { message?: string } };
  try {
    data = await response.json();
  } catch {
    throw new Error('The local app returned an unreadable response. Please try again.');
  }
  if (!response.ok) {
    throw new Error(data.error?.message || 'Something went wrong. Please try again.');
  }
  return data;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}

function displayTime(value: string): string {
  return new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function RequestDetails({ snapshot, historical = false }: {
  snapshot: ContextSnapshot;
  historical?: boolean;
}) {
  return (
    <><ResolutionRecord resolutions={snapshot.conflictResolutions} /><details className="cl-request-details" open={!historical}>
      <summary>
        <span><Code2 size={15} aria-hidden="true" />{historical ? 'View the request sent with this answer' : 'Exact request to Ollama'}</span>
        <ChevronDown size={15} className="cl-disclosure-chevron" aria-hidden="true" />
      </summary>
      <div className="cl-request-body">
        <p className="cl-request-explanation">
          This includes the application instructions, selected source text, question, and generation settings.
          Ollama applies the model’s own chat template afterward. Input size is measured in bytes, not tokens.
        </p>
        <pre className="cl-request-code" tabIndex={0} aria-label={historical ? 'Saved request JSON' : 'Preview request JSON'}>{JSON.stringify(snapshot.request, null, 2)}</pre>
        <dl className="cl-request-metadata">
          <div><dt>Model</dt><dd>{snapshot.model.name}</dd></div>
          <div><dt>Input size</dt><dd>{snapshot.inputBytes.toLocaleString()} / {snapshot.maxInputBytes.toLocaleString()} bytes</dd></div>
          <div><dt>Model digest</dt><dd className="cl-mono">{snapshot.model.digest || 'Available after connecting to Ollama'}</dd></div>
          <div><dt>Ollama version</dt><dd>{snapshot.model.version || 'Not connected'}</dd></div>
          <div><dt>Request hash</dt><dd className="cl-mono">{snapshot.requestHash}</dd></div>
        </dl>
      </div>
    </details></>
  );
}

export function Workbench() {
  const [view, setView] = useState<View>('xray');
  const [prompt, setPrompt] = useState(DEFAULT_PROMPT);
  const [sources, setSources] = useState<readonly ContextSource[]>([]);
  const [documents, setDocuments] = useState<readonly DocumentSummary[]>([]);
  const [documentDraftIds, setDocumentDraftIds] = useState<string[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [conflictChoices, setConflictChoices] = useState<ConflictChoice[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [dataError, setDataError] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ source?: ContextSource; deleting?: boolean } | null>(null);
  const [historyCursor, setHistoryCursor] = useState<number | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(true);
  const [snapshot, setSnapshot] = useState<ContextSnapshot | null>(null);
  const [previewWasEdited, setPreviewWasEdited] = useState(false);
  const [runs, setRuns] = useState<GenerationRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<GenerationRun | null>(null);
  const [busy, setBusy] = useState<BusyState>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [activeExperiment, setActiveExperiment] = useState<ExperimentId | null>(null);
  const [experimentGenerating, setExperimentGenerating] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const actionLockedRef = useRef(false);
  const mountedRef = useRef(true);
  const previewRef = useRef<HTMLDivElement>(null);
  const answerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const syncView = () => { if (window.location.hash !== '#view-heading') setView(viewFromHash(window.location.hash)); };
    syncView();
    window.addEventListener('hashchange', syncView);
    window.addEventListener('popstate', syncView);
    return () => {
      window.removeEventListener('hashchange', syncView);
      window.removeEventListener('popstate', syncView);
    };
  }, []);

  function navigate(next: View) {
    setView(next);
    if (window.location.hash !== VIEWS[next].hash) window.history.pushState(null, '', VIEWS[next].hash);
    requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: 'instant' });
      document.getElementById('view-heading')?.focus({ preventScroll: true });
    });
  }

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    fetch('/api/health', { signal: controller.signal, cache: 'no-store' })
      .then(response => readResponse<HealthStatus>(response))
      .then(setHealth)
      .catch(error => {
        if (!controller.signal.aborted) {
          setHealth({ status: 'error', model: 'gemma3:4b', digest: null, version: null, message: errorMessage(error) });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setCheckingHealth(false);
      });
    Promise.all([
      fetch('/api/sources', { signal: controller.signal, cache: 'no-store' }).then(response => readResponse<{ sources: ContextSource[] }>(response)),
      fetch('/api/history', { signal: controller.signal, cache: 'no-store' }).then(response => readResponse<HistoryPage>(response)),
      fetch('/api/documents', { signal: controller.signal, cache: 'no-store' }).then(response => readResponse<{ documents: DocumentSummary[] }>(response)),
    ]).then(([data, history, library]) => {
      if (controller.signal.aborted) return;
      setSources(data.sources);
      setSelectedIds(data.sources.filter(source => !source.document).map(source => source.id));
      setDocuments(library.documents);
      setRuns([...history.runs].sort((a, b) => a.sequence - b.sequence));
      setSelectedRunId(history.runs[0]?.id || null);
      setHistoryCursor(history.nextCursor);
      setDataError(null);
    }).catch(error => {
      if (!controller.signal.aborted) setDataError(errorMessage(error));
    }).finally(() => { if (!controller.signal.aborted) setLoadingData(false); });
    return () => {
      mountedRef.current = false;
      controller.abort();
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (busy !== 'generation') return;
    const started = Date.now();
    const interval = setInterval(() => setElapsedSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(interval);
  }, [busy]);

  const selectedRun = runs.find(run => run.id === selectedRunId) || null;
  const conflicts = findConflicts(sources.filter(source => selectedIds.includes(source.id)));
  const excludedByResolution = excludedByChoices(conflicts, conflictChoices);
  const effectiveIds = selectedIds.filter(id => !excludedByResolution.has(id));
  const visibleSources = sources.filter(source => !source.document || documentDraftIds.includes(source.id));
  const unresolved = conflicts.some(conflict => !validChoice(conflict, conflictChoices.find(choice => choice.key === conflict.key)));
  const locked = busy !== null || loadingData || Boolean(dataError) || editor !== null;
  const connected = health?.status === 'ready';
  const canGenerate = Boolean(snapshot?.model.digest && connected && !locked && !checkingHealth && !unresolved);
  const healthLabel = checkingHealth ? 'Checking Ollama' : connected ? 'Ollama connected' : 'Ollama unavailable';

  function invalidatePreview() {
    if (snapshot) setPreviewWasEdited(true);
    setSnapshot(null);
    setNotice(null);
  }

  function changeSelection(id: string) {
    if (locked) return;
    // Editing the effective selection begins a new selection; rejected alternatives
    // stay excluded unless explicitly included again.
    setSelectedIds(effectiveIds.includes(id) ? effectiveIds.filter(value => value !== id) : [...effectiveIds, id]);
    setConflictChoices([]);
    invalidatePreview();
  }

  function resetDraft() {
    if (locked) return;
    setPrompt(DEFAULT_PROMPT);
    setSelectedIds(sources.filter(source => !source.document).map(source => source.id));
    setDocumentDraftIds([]);
    setConflictChoices([]);
    setActiveExperiment(null);
    invalidatePreview();
  }

  async function loadExperiment(experiment: ExperimentId) {
    if (locked || actionLockedRef.current) return;
    actionLockedRef.current = true;
    setBusy('scenario'); setNotice(null);
    try {
      const data = await readResponse<{ sources: ContextSource[]; selectedSourceIds: string[]; prompt: string; created: number }>(await fetch('/api/experiments', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ experiment }),
      }));
      if (!mountedRef.current) return;
      setSources(data.sources); setSelectedIds(data.selectedSourceIds); setPrompt(data.prompt);
      setConflictChoices([]); setBaseline(null); setActiveExperiment(experiment === 'xray' ? null : experiment); invalidatePreview();
      setNotice({ kind: 'info', message: `${EXPERIMENTS[experiment].title} is ready. ${data.created ? `${data.created} fictional demo ${data.created === 1 ? 'memory added' : 'memories added'}.` : 'Existing matching demo memories reused.'} Only this scenario’s sources are selected.` });
    } catch (error) { if (mountedRef.current) setNotice({ kind: 'error', message: errorMessage(error) }); }
    finally { actionLockedRef.current = false; if (mountedRef.current) setBusy(null); }
  }

  function openComparison() {
    navigate('comparisons');
  }

  function prepareVariation(run: GenerationRun) {
    if (locked) return;
    const current = new Map(sources.map(source => [source.id, source]));
    const missing = run.snapshot.sources.filter(source => !current.has(source.id)).length;
    const updated = run.snapshot.sources.filter(source => current.has(source.id) && current.get(source.id)!.version !== source.version).length;
    setBaseline(run);
    setSelectedRunId(run.id);
    setPrompt(run.snapshot.prompt);
    setSelectedIds(run.snapshot.sources.filter(source => current.has(source.id)).map(source => source.id));
    setDocumentDraftIds(run.snapshot.sources.filter(source => source.document && current.has(source.id)).map(source => source.id));
    setConflictChoices([]);
    invalidatePreview();
    setNotice({ kind: 'info', message: `Baseline pinned. Change the context, then preview and generate your variation.${updated ? ` ${updated} source(s) have newer versions; the draft uses their current versions.` : ''}${missing ? ` ${missing} source(s) are no longer available and were left out of the draft.` : ''}` });
    navigate('workbench');
    requestAnimationFrame(() => document.getElementById('question')?.focus());
  }

  function restoreComparison(comparison: SavedComparison) {
    setBaseline(comparison.baseline);
    setRuns(current => [...new Map([...current, comparison.baseline, comparison.variation].map(run => [run.id, run])).values()].sort((a, b) => a.sequence - b.sequence));
    setSelectedRunId(comparison.variation.id);
  }

  function importedDocument(result: ImportedDocument) {
    setDocuments(items => [result.document, ...items.filter(item => item.id !== result.document.id)]);
    setSources(items => [...new Map([...items, ...result.passages].map(source => [source.id, source])).values()]);
    invalidatePreview();
  }

  function deletedDocument(id: string) {
    const removed = new Set(sources.filter(source => source.document?.id === id).map(source => source.id));
    setDocuments(items => items.filter(item => item.id !== id));
    setSources(items => items.filter(source => !removed.has(source.id)));
    setSelectedIds(ids => ids.filter(sourceId => !removed.has(sourceId)));
    setDocumentDraftIds(ids => ids.filter(sourceId => !removed.has(sourceId)));
    setConflictChoices([]);
    invalidatePreview();
  }

  function usePassages(ids: string[]) {
    if (locked) return;
    setSelectedIds(ids); setDocumentDraftIds(ids); setConflictChoices([]); setActiveExperiment(null);
    invalidatePreview();
    setNotice({ kind: 'info', message: `${ids.length} document ${ids.length === 1 ? 'passage selected' : 'passages selected'}. Ask a question, inspect the request, and generate. You can include additional memory cards below.` });
    navigate('workbench');
    requestAnimationFrame(() => document.getElementById('question')?.focus());
  }

  async function reloadSources() {
    if (busy || editor || loadingData) return;
    setLoadingData(true);
    try {
      const [data, library] = await Promise.all([
        fetch('/api/sources', { cache: 'no-store' }).then(response => readResponse<{ sources: ContextSource[] }>(response)),
        fetch('/api/documents', { cache: 'no-store' }).then(response => readResponse<{ documents: DocumentSummary[] }>(response)),
      ]);
      if (!mountedRef.current) return;
      setSources(data.sources);
      setDocuments(library.documents);
      setConflictChoices([]);
      setSelectedIds(current => current.filter(id => data.sources.some(source => source.id === id)));
      invalidatePreview();
      setDataError(null);
      setNotice({ kind: 'info', message: 'Sources reloaded. Preview again to use their latest versions.' });
    } catch (error) { if (mountedRef.current) setDataError(errorMessage(error)); }
    finally { if (mountedRef.current) setLoadingData(false); }
  }

  async function reloadHistory(older = false) {
    if (loadingHistory) return;
    setLoadingHistory(true);
    try {
      const page = await readResponse<HistoryPage>(await fetch(`/api/history${older && historyCursor ? `?before=${historyCursor}` : ''}`, { cache: 'no-store' }));
      if (!mountedRef.current) return;
      setRuns(current => [...new Map([...(older ? current : []), ...page.runs].map(run => [run.id, run])).values()].sort((a, b) => a.sequence - b.sequence));
      setHistoryCursor(page.nextCursor);
      if (!older && page.runs[0]) setSelectedRunId(page.runs[0].id);
    } catch (error) { if (mountedRef.current) setNotice({ kind: 'error', message: errorMessage(error) }); }
    finally { if (mountedRef.current) setLoadingHistory(false); }
  }

  async function saveMemory(fields?: { title: string; content: string; fact: StructuredFact | null }) {
    if (!editor || actionLockedRef.current) return;
    actionLockedRef.current = true;
    setBusy('memory');
    setNotice(null);
    const source = editor.source;
    try {
      const result = await readResponse<{ source?: ContextSource }>(await fetch(source ? `/api/sources/${source.id}` : '/api/sources', {
        method: editor.deleting ? 'DELETE' : source ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editor.deleting ? { expectedVersion: source!.version } : { ...fields, ...(source ? { expectedVersion: source.version } : {}) }),
      }));
      if (!mountedRef.current) return;
      if (editor.deleting) {
        setSources(current => current.filter(item => item.id !== source!.id));
        setSelectedIds(current => current.filter(id => id !== source!.id));
      } else if (result.source) {
        const saved = result.source;
        setSources(current => source ? current.map(item => item.id === saved.id ? saved : item) : [...current, saved]);
        if (!source) setSelectedIds(current => [...current, saved.id]);
      }
      invalidatePreview();
      setConflictChoices([]);
      setEditor(null);
      setNotice({ kind: 'info', message: editor.deleting ? 'Memory deleted from future requests. Earlier answer records are unchanged.' : `Memory saved${result.source ? ` as version ${result.source.version}` : ''}. Earlier answer records are unchanged.` });
    } finally {
      actionLockedRef.current = false;
      if (mountedRef.current) setBusy(null);
    }
  }

  async function reloadConnection() {
    if (checkingHealth || locked) return;
    setCheckingHealth(true);
    try {
      const nextHealth = await readResponse<HealthStatus>(await fetch('/api/health', { cache: 'no-store' }));
      if (!mountedRef.current) return;
      setHealth(nextHealth);
      if (snapshot && (nextHealth.digest !== snapshot.model.digest || nextHealth.version !== snapshot.model.version)) {
        setSnapshot(null);
        setPreviewWasEdited(true);
        setNotice({ kind: 'info', message: 'The model connection changed. Preview your request again to use the connected model.' });
      }
    } catch (error) {
      if (mountedRef.current) setHealth({ status: 'error', model: 'gemma3:4b', digest: null, version: null, message: errorMessage(error) });
    } finally {
      if (mountedRef.current) setCheckingHealth(false);
    }
  }

  async function previewRequest() {
    if (actionLockedRef.current || !prompt.trim() || unresolved) return;
    actionLockedRef.current = true;
    setBusy('preview');
    setNotice(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const result = await readResponse<{ snapshot: ContextSnapshot }>(await fetch('/api/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, selectedSourceIds: selectedIds, resolutions: conflictChoices }),
        signal: controller.signal,
      }));
      if (!mountedRef.current || controller.signal.aborted) return;
      setSnapshot(result.snapshot);
      if (result.snapshot.model.digest && result.snapshot.model.version) {
        setHealth({ status: 'ready', model: result.snapshot.model.name, digest: result.snapshot.model.digest,
          version: result.snapshot.model.version, message: 'Ollama is ready on this Mac.' });
      }
      setPreviewWasEdited(false);
      requestAnimationFrame(() => previewRef.current?.focus({ preventScroll: true }));
    } catch (error) {
      if (mountedRef.current && !controller.signal.aborted) {
        setSnapshot(null);
        setNotice({ kind: 'error', message: errorMessage(error) });
      }
    } finally {
      actionLockedRef.current = false;
      if (mountedRef.current) setBusy(null);
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  async function generateAnswer() {
    if (actionLockedRef.current || !snapshot || !canGenerate) return;
    actionLockedRef.current = true;
    setBusy('generation');
    setNotice(null);
    setElapsedSeconds(0);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const result = await readResponse<{ run: GenerationRun }>(await fetch('/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ snapshotId: snapshot.id }),
        signal: controller.signal,
      }));
      if (!mountedRef.current || controller.signal.aborted) return;
      setRuns(current => current.some(run => run.id === result.run.id) ? current : [...current, result.run]);
      setSelectedRunId(result.run.id);
      setSnapshot(null);
      setPreviewWasEdited(false);
      requestAnimationFrame(() => answerRef.current?.focus({ preventScroll: true }));
    } catch (error) {
      if (!mountedRef.current) return;
      setNotice(controller.signal.aborted
        ? { kind: 'info', message: 'Generation canceled. Your preview and previous answers are still available.' }
        : { kind: 'error', message: errorMessage(error) });
    } finally {
      actionLockedRef.current = false;
      if (mountedRef.current) setBusy(null);
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  return (
    <div className="cl-app">
      <a className="cl-skip-link" href="#view-heading">Skip to content</a>
      <aside className="cl-studio-sidebar" aria-label="Workspace sidebar"><div className="cl-studio-brand"><span><ScanEye size={25} strokeWidth={1.5} aria-hidden="true" /></span><strong>Context<span>Lens</span></strong><small>LOCAL AI STUDIO</small></div><div className="cl-sidebar-caption">YOUR WORKSPACE</div><nav className="cl-side-nav" aria-label="Main navigation">{(Object.keys(VIEWS) as View[]).map((item, index) => { const Icon = item === 'xray' ? ScanEye : item === 'documents' ? FileText : item === 'workbench' ? Layers3 : GitCompareArrows; return <a key={item} href={VIEWS[item].hash} aria-label={VIEWS[item].title} aria-current={view === item ? 'page' : undefined} aria-disabled={busy !== null || undefined} onClick={event => { if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); if (!busy) navigate(item); }}><Icon size={18} strokeWidth={1.5} aria-hidden="true" /><span>{VIEWS[item].title}</span><small>{item === 'documents' ? documents.length : `0${index + 1}`}</small></a>; })}</nav><button className="cl-sidebar-upload" type="button" disabled={locked} onClick={() => navigate('documents')}><Plus size={16} aria-hidden="true" />Upload document</button><div className="cl-sidebar-note"><ShieldCheck size={21} strokeWidth={1.4} aria-hidden="true" /><strong>Curiosity, kept local.</strong><p>Your documents and model run on this Mac.</p><span><i />{connected ? 'Local inference ready' : 'Awaiting local model'}</span></div><div className="cl-sidebar-footer"><span>CL</span><div><strong>Personal workspace</strong><small>No cloud account required</small></div></div></aside>
      <header className="cl-header">
        <div className="cl-header-inner">
          <Link href="/" className="cl-brand" aria-label="ContextLens home">
            <span className="cl-brand-mark"><ScanEye size={24} strokeWidth={1.7} aria-hidden="true" /></span>
            <span>Context<span className="cl-brand-light">Lens</span><span className="cl-prototype">LOCAL AI LAB</span></span>
          </Link>
          <div className="cl-header-location" aria-hidden="true"><span>Workspace</span><span>/</span><strong>{VIEWS[view].title}</strong></div>
          <nav className="cl-header-nav" aria-label="Main navigation">{(Object.keys(VIEWS) as View[]).map(item => <a key={item} href={VIEWS[item].hash} aria-label={VIEWS[item].title} aria-current={view === item ? 'page' : undefined} aria-disabled={busy !== null || undefined} onClick={event => { if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); if (!busy) navigate(item); }}>{VIEWS[item].title}</a>)}</nav>
          <div className="cl-header-status">

            <span className={`cl-connection ${connected && !checkingHealth ? 'is-ready' : ''}`} role="status">
              {checkingHealth ? <LoaderCircle size={13} className="cl-spin" aria-hidden="true" /> : <span className="cl-status-dot" />}
              {healthLabel}
            </span>
            <button className="cl-icon-button" type="button" onClick={reloadConnection} disabled={checkingHealth || locked} aria-label="Recheck Ollama connection" title="Recheck connection"><RefreshCw size={14} className={checkingHealth ? 'cl-spin' : ''} aria-hidden="true" /></button>
          </div>
        </div>
      </header>

      <main className="cl-main">
        <header className="cl-view-heading"><div><span className="cl-studio-eyebrow">{view === 'documents' ? 'KNOWLEDGE LIBRARY' : view === 'xray' ? 'INSPECT · EXPERIMENT · UNDERSTAND' : view === 'workbench' ? 'MAKE EVERY SOURCE INTENTIONAL' : 'FOLLOW THE EVIDENCE'}</span><h1 id="view-heading" tabIndex={-1}>{VIEWS[view].title}</h1><p>{VIEWS[view].description}</p></div><div className="cl-view-heading-right"><span className="cl-view-model"><ShieldCheck size={13} aria-hidden="true" />{health?.model || 'gemma3:4b'} · Local</span>{view !== 'documents' && <button type="button" className="cl-button cl-button-secondary" disabled={locked} onClick={() => navigate('documents')}><Plus size={14} aria-hidden="true" />Add a document</button>}</div></header>

        {!checkingHealth && !connected && (
          <div className="cl-offline-notice" role="status">
            <WifiOff size={19} aria-hidden="true" />
            <div><strong>{health?.status === 'missing_model' ? 'Download the model to generate answers.' : 'Connect Ollama to generate answers.'}</strong><p>{health?.message || 'Start your local Ollama server, then recheck the connection.'} You can still select context and preview requests.</p></div>
            <button type="button" className="cl-button cl-button-small cl-button-secondary" onClick={reloadConnection} disabled={checkingHealth || locked}>Recheck connection</button>
          </div>
        )}

        {dataError && <div className="cl-notice cl-notice-error" role="alert"><p>Saved data could not be loaded: {dataError}</p><button className="cl-button cl-button-secondary" onClick={() => window.location.reload()}>Reload app</button></div>}
        {notice && <div className={`cl-notice cl-notice-${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}><CircleHelp size={17} aria-hidden="true" /><p>{notice.message}</p></div>}
        <div hidden={view !== 'documents'} className="cl-focused-view"><DocumentLibrary documents={documents} sources={sources} selectedIds={effectiveIds} prompt={prompt} active={view === 'documents'} disabled={locked && busy !== 'document'} onBusy={value => { actionLockedRef.current = value; setBusy(value ? 'document' : null); }} onImported={importedDocument} onDeleted={deletedDocument} onUse={usePassages} /></div>
        <div hidden={view !== 'xray'} className="cl-focused-view">
        <ContextXRay key={JSON.stringify({ prompt, effectiveIds, sources, conflictChoices })} prompt={prompt} sources={sources} selectedIds={effectiveIds} disabled={locked && busy !== 'scan'} blocked={conflicts.length > 0} connected={connected && !checkingHealth} onBusy={(value, generating = false) => { actionLockedRef.current = value; setBusy(value ? 'scan' : null); setExperimentGenerating(value && generating); }} onRun={run => { setRuns(current => current.some(item => item.id === run.id) ? current : [...current, run]); setSelectedRunId(run.id); }} onLoadDemo={() => loadExperiment('xray')} onEditContext={() => navigate('workbench')} onCompare={(base, trial) => { setRuns(current => [...new Map([...current, base, trial].map(run => [run.id, run])).values()].sort((a, b) => a.sequence - b.sequence)); setBaseline(base); setSelectedRunId(trial.id); openComparison(); }} />

        </div>
        <div id="workspace" hidden={view !== 'workbench'} className="cl-focused-view">
          <div className="cl-workbench-tools">
            <details className="cl-tool-disclosure" id="demo-scenarios"><summary>Load an example</summary><div className="cl-example-options">{(['memory', 'conflict'] as const).map(id => <button key={id} className="cl-button cl-button-secondary" type="button" disabled={locked} onClick={() => loadExperiment(id)} aria-label={`Load ${id} experiment`}>{id === 'memory' ? <BookOpen size={15} aria-hidden="true" /> : <FlaskConical size={15} aria-hidden="true" />}{EXPERIMENTS[id].title}</button>)}<p>Examples use fictional memories.</p></div></details>
            <span>{effectiveIds.length} sources selected · {runs.length} saved answers</span>
          </div>
          {activeExperiment && <p className="cl-example-hint">{activeExperiment === 'memory' ? 'Open the A/B experiment to compare answers with and without the memory.' : 'Choose a launch date below, then preview the request.'}</p>}
        <div className="cl-workspace">
          <aside className="cl-context-panel" aria-labelledby="context-heading">
            <div className="cl-panel-heading"><div><span className="cl-step">01</span><h2 id="context-heading">Your context</h2></div><span className="cl-count-pill">{effectiveIds.length} / {visibleSources.length} included</span></div>
            <p className="cl-panel-description">Included sources go into your next request. Excluded sources stay out.</p>
            <div className="cl-source-actions"><button type="button" className="cl-button cl-button-secondary" disabled={locked} onClick={() => { invalidatePreview(); setEditor({}); }}><Plus size={14} aria-hidden="true" />Add memory</button><button type="button" className="cl-text-button" disabled={busy !== null || loadingData || editor !== null} onClick={reloadSources}><RefreshCw size={13} aria-hidden="true" />Reload sources</button></div>
            {loadingData && <p role="status">Loading saved sources and answers…</p>}
            {editor && <MemoryEditor key={`${editor.source?.id || 'new'}-${editor.deleting ? 'delete' : 'edit'}`} source={editor.source} deleting={editor.deleting} busy={busy === 'memory'} onSave={saveMemory} onDelete={() => saveMemory()} onCancel={() => setEditor(null)} />}
            <div className="cl-source-list">
              {visibleSources.map(source => {
                const presentation = SOURCE_PRESENTATION[source.kind];
                const SourceIcon = presentation.icon;
                const included = effectiveIds.includes(source.id);
                return (
                  <article key={source.id} className={`cl-source-card ${presentation.className} ${included ? 'is-included' : 'is-excluded'}`}>
                    <div className="cl-source-topline"><span className="cl-source-kind"><SourceIcon size={14} aria-hidden="true" />{presentation.label}</span><span className="cl-demo-label">VERSION {source.version}</span></div>
                    <h3>{source.title}</h3>
                    <p className="cl-source-text">{source.content}</p>
                    <details className="cl-source-details"><summary>Source details</summary><div className="cl-source-provenance"><span>{source.provenance.origin}</span><span>{source.provenance.location}</span><span>{source.fact ? 'Single-value fact · checked for conflicts' : 'Free text · not checked for conflicts'}</span></div></details>
                    {excludedByResolution.has(source.id) && <p className="cl-resolution-excluded">Excluded by your conflict choice</p>}
                    {source.kind === 'memory' && <div className="cl-memory-actions"><button type="button" className="cl-text-button" disabled={locked} aria-label={`Edit ${source.title}`} onClick={() => { invalidatePreview(); setEditor({ source }); }}><Pencil size={12} aria-hidden="true" />Edit</button><button type="button" className="cl-text-button" disabled={locked} aria-label={`Delete ${source.title}`} onClick={() => { invalidatePreview(); setEditor({ source, deleting: true }); }}><Trash2 size={12} aria-hidden="true" />Delete</button></div>}
                    <div className="cl-source-footer"><span className={`cl-inclusion-state ${included ? 'is-included' : ''}`}>{included ? <Check size={13} aria-hidden="true" /> : <span className="cl-excluded-dash" />} {included ? 'Included in next request' : 'Excluded from next request'}</span><label className="cl-toggle"><input type="checkbox" checked={included} onChange={() => changeSelection(source.id)} disabled={locked} aria-label={`Include ${source.title}`} /><span className="cl-toggle-track" aria-hidden="true"><span /></span></label></div>
                  </article>
                );
              })}
            </div>
          </aside>

          <div className="cl-main-column">
            {conflicts.length === 0 && <details className="cl-tool-disclosure cl-ab-disclosure"><summary>Run an A/B experiment</summary><ExperimentRunner key={JSON.stringify({ prompt, effectiveIds, sources })} prompt={prompt} sources={sources} selectedIds={effectiveIds} disabled={locked && busy !== 'experiment'} connected={connected && !checkingHealth} onBusy={(value, generating = false) => { actionLockedRef.current = value; setBusy(value ? 'experiment' : null); setExperimentGenerating(value && generating); }} onRun={(run, side) => { setRuns(current => current.some(item => item.id === run.id) ? current : [...current, run]); setSelectedRunId(run.id); if (side === 'baseline') setBaseline(run); }} onCompare={openComparison} /></details>}
            <details className="cl-conflict-scope"><summary>How are conflicting facts checked?</summary><p>Conflict checks compare selected single-value facts with the same subject and field. Free-text notes are not checked. Values are compared as text, so use consistent units and date formats.</p></details>
            <ConflictPanel conflicts={conflicts} choices={conflictChoices} disabled={locked} onChoose={choice => { setConflictChoices(current => [...current.filter(item => item.key !== choice.key), choice]); invalidatePreview(); }} onUndo={key => { setConflictChoices(current => current.filter(item => item.key !== key)); invalidatePreview(); }} />
            <section className="cl-composer cl-surface" aria-labelledby="question-heading">
              <div className="cl-panel-heading"><div><span className="cl-step">02</span><h2 id="question-heading">Ask a question</h2></div><button type="button" className="cl-text-button" onClick={resetDraft} disabled={locked}><RotateCcw size={13} aria-hidden="true" />Reset draft</button></div>
              <label className="cl-visually-hidden" htmlFor="question">Your question</label>
              <textarea id="question" className="cl-prompt" value={prompt} onChange={event => { setPrompt(event.target.value); invalidatePreview(); }} rows={3} disabled={locked} placeholder="What would you like to ask?" aria-describedby="question-help" />
              <div className="cl-composer-footer"><p id="question-help"><Layers3 size={13} aria-hidden="true" />{plural(effectiveIds.length, 'source')} selected<span className="cl-footer-separator">·</span>Fresh request every time</p><button type="button" className="cl-button cl-button-secondary" onClick={previewRequest} disabled={locked || !prompt.trim() || unresolved}>{busy === 'preview' ? <LoaderCircle size={15} className="cl-spin" aria-hidden="true" /> : <ScanEye size={16} aria-hidden="true" />}{busy === 'preview' ? 'Preparing preview…' : 'Preview request'}{busy !== 'preview' && <ArrowRight size={14} aria-hidden="true" />}</button></div>
              {unresolved && <p className="cl-draft-note" role="status">Resolve the conflicting facts above before previewing.</p>}
              {previewWasEdited && !snapshot && <p className="cl-draft-note" role="status">Your question or context changed. Preview the updated request before generating.</p>}
            </section>



            {snapshot && (
              <div className="cl-preview cl-surface" ref={previewRef} tabIndex={-1} aria-label="Request preview ready">
                <div className="cl-preview-heading"><div><span className="cl-preview-check"><Check size={14} aria-hidden="true" /></span><h2>Ready for your review</h2></div><span className="cl-preview-label">NEXT REQUEST</span></div>
                <p className="cl-preview-description">{plural(snapshot.sources.length, 'source')} included. This is the request your next answer will use.</p>
                <div className="cl-preview-source-tags">{snapshot.sources.length ? snapshot.sources.map(source => <span key={source.id}><Check size={11} aria-hidden="true" />{source.title}</span>) : <span>No context sources selected</span>}</div>
                <RequestDetails key={snapshot.id} snapshot={snapshot} />
                <div className="cl-generate-row"><p>{!snapshot.model.digest ? 'Connect Ollama, then create a new preview to generate.' : busy === 'generation' ? 'The model is answering on your Mac.' : 'Changing your selections will require a new preview.'}</p>{busy === 'generation' ? <button type="button" className="cl-button cl-button-secondary" onClick={() => abortRef.current?.abort()}><Square size={12} aria-hidden="true" />Cancel generation</button> : <button type="button" className="cl-button cl-button-primary" disabled={!canGenerate} onClick={generateAnswer}><Sparkles size={15} aria-hidden="true" />Generate answer<ArrowRight size={14} aria-hidden="true" /></button>}</div>
              </div>
            )}

            <section className="cl-answer-section cl-surface" aria-labelledby="answer-heading" ref={answerRef} tabIndex={-1}>
              <div className="cl-answer-heading"><div className="cl-panel-heading"><div><span className="cl-step">03</span><h2 id="answer-heading">Your answers</h2></div><span className="cl-answer-count">{runs.length ? plural(runs.length, 'version') : 'A clean starting point'}</span></div></div>
              <div className="cl-history-actions"><span>Saved on this Mac</span><button className="cl-text-button" type="button" onClick={() => reloadHistory()} disabled={loadingData || loadingHistory || busy !== null}><RefreshCw size={12} aria-hidden="true" />Refresh history</button>{historyCursor !== null && <button className="cl-text-button" type="button" onClick={() => reloadHistory(true)} disabled={loadingHistory || busy !== null}>{loadingHistory ? 'Loading…' : 'Load older answers'}</button>}</div>
              {selectedRun && <div className="cl-answer-experiment"><p>{baseline ? `Baseline: Answer ${String(baseline.sequence).padStart(2, '0')}` : 'Keep this answer as a baseline and test a context change.'}</p><button type="button" className="cl-button cl-button-secondary" disabled={locked} onClick={() => prepareVariation(selectedRun)}><FlaskConical size={14} aria-hidden="true" />Create variation</button><button type="button" className="cl-text-button" disabled={locked} onClick={() => { if (!baseline) setBaseline(selectedRun); openComparison(); }}><GitCompareArrows size={14} aria-hidden="true" />Compare answers</button></div>}
              {busy === 'generation' && <div className="cl-generation-progress" role="status"><LoaderCircle size={17} className="cl-spin" aria-hidden="true" /><div><strong>Generating your answer…</strong><p>{elapsedSeconds < 10 ? 'Using only the request you just reviewed.' : 'Loading a local model can take a little longer. Your earlier answers remain available.'}</p></div><span>{elapsedSeconds}s</span></div>}
              {runs.length > 0 ? (
                <>
                  <div className="cl-answer-tabs" aria-label="Choose an answer version">{runs.map(run => <button type="button" key={run.id} onClick={() => setSelectedRunId(run.id)} aria-pressed={run.id === selectedRunId} className={run.id === selectedRunId ? 'is-active' : ''}><MessageSquare size={13} aria-hidden="true" />Answer {String(run.sequence).padStart(2, '0')}<span>{displayTime(run.createdAt)}</span></button>)}</div>
                  {selectedRun && <div className="cl-answer-content"><div className="cl-answer-question"><span>QUESTION FOR THIS ANSWER</span><p>{selectedRun.snapshot.prompt}</p></div><div className="cl-answer-text">{selectedRun.answer}</div><div className="cl-answer-metrics"><span><Clock3 size={12} aria-hidden="true" />{(selectedRun.durationMs / 1000).toFixed(2)}s</span>{selectedRun.metrics.outputTokens !== null && <span>{plural(selectedRun.metrics.outputTokens, 'output token')}</span>}<span>{plural(selectedRun.snapshot.sources.length, 'source')} sent</span></div><div className="cl-snapshot-heading"><ShieldCheck size={14} aria-hidden="true" /><p>Saved with this answer. Current selections do not change this record.</p></div><div className="cl-saved-sources">{selectedRun.snapshot.sources.map(source => <details key={source.id}><summary><span>{source.title}</span><ChevronDown size={13} aria-hidden="true" /></summary><p>{source.content}</p><small>{source.provenance.origin} · {source.provenance.location}</small></details>)}{selectedRun.snapshot.sources.length === 0 && <p className="cl-no-sources">No context sources were sent with this answer.</p>}</div><RequestDetails historical snapshot={selectedRun.snapshot} /></div>}
                </>
              ) : (
                <div className="cl-empty-answer"><div className="cl-empty-illustration" aria-hidden="true"><span className="cl-empty-source"><FileText size={17} /></span><span className="cl-empty-connector" /><span className="cl-empty-center"><ScanEye size={28} strokeWidth={1.3} /></span><span className="cl-empty-connector" /><span className="cl-empty-output"><MessageSquare size={17} /></span></div><h3>Your first answer starts with context.</h3><p>Choose your sources and preview the request.<br />Each answer will keep a record of exactly what was sent.</p><span className="cl-empty-hint"><Terminal size={12} aria-hidden="true" />Powered by your local Ollama model</span></div>
              )}
            </section>
            <p className="cl-workspace-note"><ShieldCheck size={13} aria-hidden="true" />Sources and questions go to Ollama on this device. A request record shows what was sent; it does not prove which source influenced an answer.</p>
          </div>
        </div>
          <details className="cl-tool-disclosure cl-map-disclosure"><summary>Inspect context map</summary><ContextMap sources={sources} selectedIds={effectiveIds} prompt={prompt} unresolved={unresolved} disabled={locked} generating={busy === 'generation' || experimentGenerating} onToggle={changeSelection} /></details>
        </div>
        <div hidden={view !== 'comparisons'} className="cl-focused-view">
        <ComparisonWorkspace runs={runs} baseline={baseline} variation={selectedRun} disabled={locked} onBaseline={setBaseline} onVariation={run => setSelectedRunId(run.id)} onRestore={restoreComparison} onPrepareVariation={prepareVariation} />
        </div>
      </main>
      <footer className="cl-page-footer"><span>ContextLens</span><span><ShieldCheck size={13} aria-hidden="true" />Private. Local. Traceable.</span></footer>
    </div>
  );
}
