'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, FileText, FolderOpen, HardDrive, LoaderCircle, Search, ShieldCheck, Trash2, UploadCloud, X } from 'lucide-react';
import { buildContextRequest, MAX_INPUT_BYTES, type ContextSource } from '@/lib/context';
import { MAX_UPLOAD_BYTES, documentFormat, type DocumentSummary } from '@/lib/documents';

export type ImportedDocument = { document: DocumentSummary; passages: ContextSource[]; duplicate: boolean };

function Highlight({ text, query }: { text: string; query: string }) {
  if (!query.trim()) return <>{text}</>;
  const parts: React.ReactNode[] = [], needle = query.toLocaleLowerCase();
  let start = 0, match = text.toLocaleLowerCase().indexOf(needle);
  while (match !== -1) { parts.push(text.slice(start, match), <mark key={match}>{text.slice(match, match + query.length)}</mark>); start = match + query.length; match = text.toLocaleLowerCase().indexOf(needle, start); }
  parts.push(text.slice(start));
  return <>{parts}</>;
}

export function DocumentLibrary({ documents, sources, selectedIds, prompt, active, disabled, onBusy, onImported, onDeleted, onUse }: {
  documents: readonly DocumentSummary[]; sources: readonly ContextSource[]; selectedIds: readonly string[]; prompt: string;
  active: boolean; disabled: boolean; onBusy: (busy: boolean) => void; onImported: (result: ImportedDocument) => void;
  onDeleted: (id: string) => void; onUse: (ids: string[]) => void;
}) {
  const [activeId, setActiveId] = useState('');
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState('all');
  const [chosen, setChosen] = useState<string[]>([]);
  const [operation, setOperation] = useState<'upload' | 'delete' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const operationRef = useRef(false);
  const wasActive = useRef(false);
  const current = documents.find(document => document.id === activeId) ?? documents[0];
  const passages = sources.filter(source => source.document?.id === current?.id);
  const filtered = passages.filter(source => (page === 'all' || source.document?.page === Number(page)) && source.content.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const locked = disabled || operation !== null;
  let bytes = 0, budgetError = '';
  if (chosen.length) {
    try { bytes = buildContextRequest({ prompt: prompt.trim() || 'What does the document say?', selectedSourceIds: chosen }, sources).inputBytes; }
    catch (error) { budgetError = error instanceof Error ? error.message : 'Choose fewer passages.'; }
  }

  useEffect(() => {
    if (active && !wasActive.current) setChosen(selectedIds.filter(id => sources.some(source => source.id === id && source.document)));
    wasActive.current = active;
  }, [active, selectedIds, sources]);

  async function upload(files: FileList | File[]) {
    if (locked || operationRef.current) return;
    setDragging(false); setError(null); setMessage(null);
    if (files.length !== 1) { setError('Choose one document at a time.'); return; }
    const file = files[0];
    try { documentFormat(file.name); if (file.size > MAX_UPLOAD_BYTES) throw new Error('Choose a file smaller than 4 MB.'); if (!file.size) throw new Error('This file is empty. Choose a document with text.'); }
    catch (error) { setError(error instanceof Error ? error.message : 'Choose a PDF, text, or Markdown file.'); return; }
    operationRef.current = true; setOperation('upload'); onBusy(true);
    const abort = new AbortController(); controller.current = abort;
    try {
      const form = new FormData(); form.append('file', file);
      const response = await fetch('/api/documents', { method: 'POST', body: form, signal: abort.signal });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || 'The document could not be imported.');
      onImported(body);
      setActiveId(body.document.id); setQuery(''); setPage('all'); setConfirmDelete(false);
      setMessage(body.duplicate ? 'This document is already in your library. Its existing passages are ready to inspect.' : `${body.document.filename} imported. Select the passages you want the model to see.`);
    } catch (error) { setError(abort.signal.aborted ? 'Import canceled. You can choose the file again.' : error instanceof Error ? error.message : 'The document could not be imported.'); }
    finally { operationRef.current = false; setOperation(null); onBusy(false); controller.current = null; if (input.current) input.current.value = ''; }
  }

  async function remove() {
    if (!current || locked || operationRef.current) return;
    operationRef.current = true; setOperation('delete'); onBusy(true); setError(null); setMessage(null);
    const id = current.id;
    try {
      const response = await fetch('/api/documents', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || 'Could not remove this document.');
      setChosen(ids => ids.filter(sourceId => !sources.some(source => source.id === sourceId && source.document?.id === id)));
      onDeleted(id); setActiveId(''); setConfirmDelete(false); setQuery(''); setPage('all');
      setMessage('Document removed from the library and future requests. Earlier answer records retain the passages they used.');
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not remove this document.'); }
    finally { operationRef.current = false; setOperation(null); onBusy(false); }
  }

  return <section className="cl-documents" aria-label="Document library">
    <div className="cl-doc-hero"><div><span className="cl-studio-eyebrow"><span />YOUR KNOWLEDGE, IN VIEW</span><h2>Your documents.<br /><em>Under your control.</em></h2><p>Bring a document into the conversation.<br />Choose the passages. Inspect the evidence. See what changes.</p><div className="cl-doc-trust"><span><HardDrive size={13} aria-hidden="true" />Stored on this Mac</span><span><ShieldCheck size={13} aria-hidden="true" />No paid API</span></div></div><div className="cl-doc-illustration" aria-hidden="true"><span className="cl-doc-orbit one" /><span className="cl-doc-orbit two" /><div className="cl-paper-stack back" /><div className="cl-paper-stack front"><span className="cl-paper-file">DOCUMENT / 01</span><FileText size={36} strokeWidth={1.2} /><i /><i /><i /><span className="cl-paper-highlight">A passage worth keeping.</span><i /><i /><span className="cl-paper-stamp"><Check size={12} />YOU CHOOSE THE CONTEXT</span></div><span className="cl-doc-float"><ShieldCheck size={15} />Local extraction</span></div></div>
    <div className="cl-doc-stats"><div><FolderOpen size={18} aria-hidden="true" /><span><strong>{documents.length}</strong>{documents.length === 1 ? 'document' : 'documents'} in your library</span></div><div><FileText size={18} aria-hidden="true" /><span><strong>{documents.reduce((sum, document) => sum + document.passageCount, 0)}</strong>inspectable passages</span></div><div><Check size={18} aria-hidden="true" /><span><strong>{chosen.length}</strong>{chosen.length === 1 ? 'passage' : 'passages'} selected</span></div><span className="cl-doc-local"><span />PRIVATE BY DESIGN</span></div>
    <div className={`cl-upload-zone ${dragging ? 'is-dragging' : ''} ${operation === 'upload' ? 'is-uploading' : ''}`} onDragOver={event => { event.preventDefault(); if (!locked) setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={event => { event.preventDefault(); if (!locked) void upload(event.dataTransfer.files); }} role="region" aria-label="Document upload">
      <span className="cl-upload-icon">{operation === 'upload' ? <LoaderCircle size={26} className="cl-spin" aria-hidden="true" /> : <UploadCloud size={26} aria-hidden="true" />}</span><div><h3>{operation === 'upload' ? 'Extracting your document…' : 'Drop a document. Find the useful parts.'}</h3><p>{operation === 'upload' ? 'Reading text locally and organizing passages by page.' : 'PDF, TXT, or Markdown · Up to 4 MB · Text-based PDFs up to 40 pages'}</p></div><input ref={input} type="file" className="cl-visually-hidden" accept=".pdf,.txt,.md" aria-label="Upload document" disabled={locked} onChange={event => { if (event.target.files?.length) void upload(event.target.files); }} />{operation === 'upload' ? <button className="cl-button cl-button-secondary" type="button" onClick={() => controller.current?.abort()}><X size={14} aria-hidden="true" />Cancel import</button> : <button className="cl-button cl-button-primary" type="button" disabled={locked} onClick={() => input.current?.click()}>Choose file<ArrowRight size={15} aria-hidden="true" /></button>}
    </div>
    {error && <p className="cl-doc-notice is-error" role="alert">{error}</p>}{message && <p className="cl-doc-notice" role="status">{message}</p>}
    <div className="cl-document-desk"><aside className="cl-document-index" aria-label="Uploaded documents"><div className="cl-document-index-heading"><h3>Your library</h3><span>{documents.length} / 20</span></div><div className="cl-doc-search"><Search size={15} aria-hidden="true" /><input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Find a document" aria-label="Filter documents" /></div><div className="cl-document-files">{documents.filter(document => document.filename.toLocaleLowerCase().includes(filter.toLocaleLowerCase())).map(document => <button type="button" key={document.id} className={`cl-document-file ${document.id === current?.id ? 'is-active' : ''}`} disabled={locked} aria-pressed={document.id === current?.id} onClick={() => { setActiveId(document.id); setQuery(''); setPage('all'); setConfirmDelete(false); }}><span className={`cl-file-format ${document.format}`}>{document.format.toUpperCase()}</span><span><strong>{document.filename}</strong><small>{document.pageCount} {document.format === 'pdf' ? (document.pageCount === 1 ? 'page' : 'pages') : 'text file'} · {document.passageCount} {document.passageCount === 1 ? 'passage' : 'passages'}</small></span><ArrowRight size={13} aria-hidden="true" /></button>)}{!documents.length && <div className="cl-library-empty"><FolderOpen size={27} aria-hidden="true" /><p>Your first document<br />starts here.</p><small>Upload a file above to explore its passages.</small></div>}{documents.length > 0 && !documents.some(document => document.filename.toLocaleLowerCase().includes(filter.toLocaleLowerCase())) && <p className="cl-library-no-match">No matching documents.</p>}</div><p className="cl-library-storage"><HardDrive size={12} aria-hidden="true" />Extracted text is saved locally.<br />Original files are not retained.</p></aside>
    <div className="cl-document-reader">{current ? <><header className="cl-reader-header"><div><span className="cl-studio-eyebrow">DOCUMENT READER</span><h3>{current.filename}</h3><p>{current.passageCount} {current.passageCount === 1 ? 'passage' : 'passages'} · {(current.byteCount / 1024).toFixed(1)} KB · {current.format.toUpperCase()}</p></div><button type="button" className="cl-icon-button" disabled={locked} aria-label={`Remove ${current.filename}`} onClick={() => setConfirmDelete(true)}><Trash2 size={17} aria-hidden="true" /></button></header>
      {confirmDelete && <div className="cl-document-confirm" role="group" aria-label="Confirm document removal"><p>Remove this document from the library and future requests? Earlier answer records keep their original passages.</p><button className="cl-button cl-button-danger" type="button" disabled={locked} onClick={remove}>Remove document</button><button className="cl-text-button" type="button" onClick={() => setConfirmDelete(false)}>Keep document</button></div>}
      <div className="cl-reader-tools"><div className="cl-doc-search"><Search size={15} aria-hidden="true" /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search the extracted text" aria-label="Search passages" /></div><label className="cl-reader-page">Page<select value={page} onChange={event => setPage(event.target.value)} aria-label="Filter by page"><option value="all">All pages</option>{Array.from({ length: current.pageCount }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}</select></label></div>
      {current.emptyPages > 0 && <p className="cl-reader-hint">{current.emptyPages} page(s) had no selectable text and produced no passages. Image-only content requires OCR.</p>}
      <div className="cl-reader-caption"><span>{filtered.length} {filtered.length === 1 ? 'passage' : 'passages'}{query && ' matching your search'}</span><span>Select only what the answer needs</span></div><div className="cl-document-passages" tabIndex={0} aria-label="Extracted passages">{filtered.map(source => <article key={source.id} className={`cl-passage ${chosen.includes(source.id) ? 'is-selected' : ''}`}><header><span><FileText size={13} aria-hidden="true" />{current.format === 'pdf' ? `PAGE ${source.document?.page} / ` : ''}PASSAGE {source.document?.passage}</span><label><input type="checkbox" checked={chosen.includes(source.id)} disabled={locked} aria-label={`Select passage ${source.document?.passage} from ${current.filename}`} onChange={() => setChosen(ids => ids.includes(source.id) ? ids.filter(id => id !== source.id) : [...ids, source.id])} /><span>{chosen.includes(source.id) ? 'Selected' : 'Select passage'}</span></label></header><p><Highlight text={source.content} query={query} /></p></article>)}{!filtered.length && <p className="cl-reader-hint">No passages match this search or page.</p>}</div>
    </> : <div className="cl-reader-empty"><span><FileText size={38} strokeWidth={1.2} aria-hidden="true" /></span><h3>A clearer view of your documents.</h3><p>Your extracted text will appear here, organized into passages you can inspect, search, and include in a request.</p><div><span>01 · Upload</span><span>02 · Inspect</span><span>03 · Choose context</span></div></div>}</div></div>
    <div className={`cl-document-selection ${chosen.length ? 'has-selection' : ''} ${budgetError ? 'is-over-budget' : ''}`}><div><span className="cl-studio-eyebrow">YOUR NEXT REQUEST</span><strong>{chosen.length} {chosen.length === 1 ? 'passage' : 'passages'} selected</strong><p>{budgetError || (chosen.length ? `${bytes.toLocaleString()} / ${MAX_INPUT_BYTES.toLocaleString()} input bytes, including your current question and instructions.` : 'Select a passage to start a request with document context.')}</p>{chosen.length > 0 && <div className="cl-doc-budget" aria-hidden="true"><span style={{ width: `${budgetError ? 100 : Math.min(100, bytes / MAX_INPUT_BYTES * 100)}%` }} /></div>}</div><button className="cl-button cl-button-primary" type="button" disabled={locked || !chosen.length || Boolean(budgetError)} onClick={() => onUse(chosen)}>Use {chosen.length || ''} {chosen.length === 1 ? 'passage' : 'passages'}<ArrowRight size={16} aria-hidden="true" /></button></div>
    <p className="cl-doc-footnote"><ShieldCheck size={13} aria-hidden="true" />Only selected passages are sent to your local model. Document text is treated as source material. Free-text contradictions are not checked automatically.</p>
  </section>;
}
