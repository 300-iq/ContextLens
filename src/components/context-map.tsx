'use client';

import { ArrowRight, BookOpen, Cpu, FileText, MessageSquare, ScanEye, ShieldAlert } from 'lucide-react';
import { buildContextRequest, MAX_INPUT_BYTES, type ContextSource } from '@/lib/context';

export function ContextMap({ sources, selectedIds, prompt, unresolved, disabled, generating, onToggle }: {
  sources: readonly ContextSource[]; selectedIds: readonly string[]; prompt: string;
  unresolved: boolean; disabled: boolean; generating: boolean; onToggle: (id: string) => void;
}) {
  let bytes: number | null = null;
  let overLimit = false;
  try { if (!unresolved) bytes = buildContextRequest({ prompt, selectedSourceIds: selectedIds }, sources).inputBytes; }
  catch (error) { overLimit = error instanceof Error && 'code' in error && error.code === 'INPUT_TOO_LARGE'; }
  const kinds = [
    { kind: 'conversation', label: 'Conversation', icon: MessageSquare },
    { kind: 'memory', label: 'Memory', icon: BookOpen },
    { kind: 'document', label: 'Documents', icon: FileText },
  ] as const;
  return <section id="live-context" className={`cl-context-map ${generating ? 'is-generating' : ''}`} aria-label="Live context map">
    <div className="cl-map-heading"><span><span className="cl-signal-dot" />LIVE CONTEXT MAP</span><span><span className="cl-map-step">01 INPUTS</span><span>→</span><span className="cl-map-step">02 REQUEST</span><span>→</span><span className="cl-map-step">03 INFERENCE</span></span></div>
    <div className="cl-map-flow">
      <div className="cl-map-inputs">{kinds.map(({ kind, label, icon: Icon }) => {
        const group = sources.filter(source => source.kind === kind);
        const included = group.filter(source => selectedIds.includes(source.id)).length;
        return <div className={`cl-map-lane ${kind} ${included ? 'is-active' : ''}`} key={kind}>
          <Icon size={16} aria-hidden="true" /><span>{label}</span><strong>{included}<small> / {group.length}</small></strong>
        </div>;
      })}</div>
      <div className="cl-map-wires" aria-hidden="true"><svg viewBox="0 0 100 130" preserveAspectRatio="none"><path d="M0 18 C55 18 45 65 100 65 M0 65 H100 M0 112 C55 112 45 65 100 65" /></svg></div>
      <div className={`cl-map-request ${unresolved || overLimit ? 'is-blocked' : ''}`}>
        {unresolved ? <ShieldAlert size={22} aria-hidden="true" /> : <ScanEye size={22} aria-hidden="true" />}
        <strong>{unresolved ? 'Review needed' : 'Your next request'}</strong><span>{unresolved ? 'Conflicting facts blocked' : `${selectedIds.length} ${selectedIds.length === 1 ? 'source' : 'sources'} included`}</span>
        <div className="cl-map-budget" role="meter" aria-label="Request input bytes" aria-valuemin={0} aria-valuemax={MAX_INPUT_BYTES} aria-valuenow={bytes ?? (overLimit ? MAX_INPUT_BYTES : 0)} aria-valuetext={unresolved ? 'Resolve conflicts to calculate input size' : bytes === null ? overLimit ? 'Over input limit' : 'Enter a question to calculate input size' : `${bytes} of ${MAX_INPUT_BYTES} bytes`}><span style={{ width: `${bytes === null ? overLimit ? 100 : 0 : Math.min(100, bytes / MAX_INPUT_BYTES * 100)}%` }} /></div>
        <small>{bytes !== null ? `${bytes.toLocaleString()} / 3,000 bytes` : unresolved ? 'Resolve facts to continue' : overLimit ? 'Over 3,000-byte limit' : 'Awaiting a valid question'}</small>
      </div>
      <ArrowRight className="cl-map-arrow" size={23} aria-hidden="true" />
      <div className="cl-map-model"><div className="cl-map-orbit"><Cpu size={30} strokeWidth={1.3} aria-hidden="true" /></div><strong>Gemma 3</strong><span>{generating ? 'Generating locally…' : '4B · on your device'}</span></div>
    </div>
    <div className="cl-map-source-chips" aria-label="Toggle sources on the map">{sources.length ? sources.map(source => <button key={source.id} type="button" disabled={disabled} aria-pressed={selectedIds.includes(source.id)} onClick={() => onToggle(source.id)}><span />{source.title}<small>v{source.version}</small></button>) : <span>Load a scenario or add a memory to begin.</span>}</div>
  </section>;
}
