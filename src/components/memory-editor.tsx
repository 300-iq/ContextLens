'use client';

import { useState } from 'react';
import type { ContextSource } from '@/lib/context';
import { MAX_MEMORY_BYTES, MAX_MEMORY_TITLE_LENGTH } from '@/lib/memory';
import { FACT_LABEL_LIMIT, FACT_VALUE_LIMIT, factContent, type StructuredFact } from '@/lib/conflicts';

export function MemoryEditor({ source, deleting = false, busy, onSave, onDelete, onCancel }: {
  source?: ContextSource;
  deleting?: boolean;
  busy: boolean;
  onSave: (fields: { title: string; content: string; fact: StructuredFact | null }) => Promise<void>;
  onDelete: () => Promise<void>;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(source?.title || '');
  const [content, setContent] = useState(source?.content || '');
  const [structured, setStructured] = useState(Boolean(source?.fact));
  const [subject, setSubject] = useState(source?.fact?.subject || '');
  const [field, setField] = useState(source?.fact?.field || '');
  const [value, setValue] = useState(source?.fact?.value || '');
  const [error, setError] = useState<string | null>(null);
  const fact = structured ? { subject, field, value } : null;
  const savedContent = fact ? factContent(fact) : content;
  const bytes = new TextEncoder().encode(savedContent.trim()).byteLength;
  const invalid = !title.trim() || (structured ? !subject.trim() || !field.trim() || !value.trim() : !content.trim()) || bytes > MAX_MEMORY_BYTES;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    try { if (deleting) await onDelete(); else await onSave({ title, content: savedContent, fact }); }
    catch (error) { setError(error instanceof Error ? error.message : 'Could not save this change. Try again.'); }
  }

  return (
    <form className="cl-memory-editor" onSubmit={submit} aria-labelledby="memory-editor-heading">
      <h3 id="memory-editor-heading">{deleting ? 'Delete memory?' : source ? `Edit memory · v${source.version}` : 'Add a memory'}</h3>
      {deleting ? <p><strong>{source?.title}</strong> will be removed from future requests. Earlier answers keep the memory text in their saved records.</p> : <>
        <label htmlFor="memory-title">Memory title</label>
        <input id="memory-title" value={title} onChange={event => setTitle(event.target.value)} maxLength={MAX_MEMORY_TITLE_LENGTH} disabled={busy} required />
        <fieldset className="cl-memory-format" disabled={busy}>
          <legend>Memory format</legend>
          <label><input type="radio" name="memory-format" checked={!structured} onChange={() => setStructured(false)} />Free-text note</label>
          <label><input type="radio" name="memory-format" checked={structured} onChange={() => setStructured(true)} />Single-value fact</label>
        </fieldset>
        {structured ? <>
          <p>Use one value for a field that should have a single answer. Include scope in the subject, such as “Project Lark · release 1”.</p>
          <label htmlFor="fact-subject">Fact subject</label>
          <input id="fact-subject" placeholder="Project Lark" value={subject} onChange={event => setSubject(event.target.value)} maxLength={FACT_LABEL_LIMIT} disabled={busy} required />
          <label htmlFor="fact-field">Fact field</label>
          <input id="fact-field" placeholder="Launch date" value={field} onChange={event => setField(event.target.value)} maxLength={FACT_LABEL_LIMIT} disabled={busy} required />
          <label htmlFor="fact-value">Fact value</label>
          <input id="fact-value" placeholder="2030-05-19" value={value} onChange={event => setValue(event.target.value)} maxLength={FACT_VALUE_LIMIT} disabled={busy} required />
          <p>Generated memory text: {savedContent}</p>
        </> : <>
        <label htmlFor="memory-content">Memory text</label>
        <textarea id="memory-content" value={content} onChange={event => setContent(event.target.value)} rows={4} disabled={busy} required aria-describedby="memory-size" />
        <p>Free-text notes are not checked for contradictions. Use a single-value fact to enable conflict checks.</p>
        </>}
        <p id="memory-size">{bytes.toLocaleString()} / {MAX_MEMORY_BYTES.toLocaleString()} bytes. {source ? 'Saving changed text creates a new version.' : 'Use a short factual note. New memories are included in your draft.'}</p>
      </>}
      {error && <p className="cl-editor-error" role="alert">{error}</p>}
      <div className="cl-editor-actions">
        <button type="button" className="cl-button cl-button-secondary" onClick={onCancel} disabled={busy}>Cancel</button>
        <button type="submit" className={`cl-button ${deleting ? 'cl-button-danger' : 'cl-button-primary'}`} disabled={busy || (!deleting && invalid)}>{busy ? 'Saving…' : deleting ? 'Delete memory' : 'Save memory'}</button>
      </div>
    </form>
  );
}
