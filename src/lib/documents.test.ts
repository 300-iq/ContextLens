import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { preparePassages, MAX_PASSAGE_BYTES, safeFilename, type ParsedDocument } from './documents';
import { parseDocument } from './document-parser';
import { readUpload } from './document-upload';
import { pdfFixture } from '../../tests/pdf-fixture';

function document(text: string): ParsedDocument { return { filename: 'brief.md', format: 'md', byteCount: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex'), pages: [text] }; }

describe('document extraction and request boundaries', () => {
  it('chunks Unicode text without losing non-whitespace text or exceeding byte bounds', () => {
    const text = ('Project Lark — 你好 🌿.\n\n' + '😀'.repeat(200) + '\n').repeat(8);
    const passages = preparePassages(document(text));
    expect(passages.length).toBeGreaterThan(2);
    expect(passages.every(passage => Buffer.byteLength(passage.content) <= MAX_PASSAGE_BYTES)).toBe(true);
    expect(passages.map(passage => passage.content).join('').replace(/\s/gu, '')).toBe(text.replace(/\s/gu, ''));
    expect(passages.every(passage => passage.page === 1)).toBe(true);
  });
  it('extracts actual PDF pages in the isolated parser and preserves page references', async () => {
    const parsed = await parseDocument('brief.pdf', pdfFixture([['Project Lark access phrase: CEDAR-731.'], ['The launch date is 2030-05-19.']]));
    expect(parsed.pages).toHaveLength(2);
    expect(parsed.pages[0]).toContain('CEDAR-731');
    expect(preparePassages(parsed).map(passage => passage.page)).toEqual([1, 2]);
  });
  it('rejects PDFs with no selectable text, too many pages, and invalid PDF data', async () => {
    await expect(parseDocument('empty.pdf', pdfFixture([[]]))).rejects.toMatchObject({ code: 'EMPTY_DOCUMENT' });
    await expect(parseDocument('large.pdf', pdfFixture(Array.from({ length: 41 }, () => ['Text'])))).rejects.toThrow(/40 pages/);
    await expect(parseDocument('spoof.pdf', Buffer.from('This is plain text'))).rejects.toMatchObject({ code: 'INVALID_PDF' });
  });
  it('accepts UTF-8 Markdown and rejects unsupported, binary, empty or oversized input', async () => {
    expect((await parseDocument('Résumé.md', Buffer.from('# Résumé\r\n\nHello 🌿'))).pages[0]).toContain('Hello 🌿');
    await expect(parseDocument('note.exe', Buffer.from('text'))).rejects.toMatchObject({ status: 415 });
    await expect(parseDocument('note.txt', new Uint8Array([255, 254, 253]))).rejects.toMatchObject({ code: 'INVALID_TEXT' });
    await expect(parseDocument('note.txt', Buffer.from('binary\0data'))).rejects.toMatchObject({ code: 'INVALID_TEXT' });
    await expect(parseDocument('note.txt', Buffer.from(''))).rejects.toMatchObject({ code: 'EMPTY_DOCUMENT' });
    await expect(parseDocument('note.txt', new Uint8Array(4 * 1024 * 1024 + 1))).rejects.toMatchObject({ status: 413 });
    await expect(parseDocument('note.txt', Buffer.from('a'.repeat(100_001)))).rejects.toMatchObject({ code: 'DOCUMENT_TEXT_LIMIT' });
    expect(safeFilename('../../notes.txt')).toBe('notes.txt');
  });
  it('bounds multipart uploads, checks origin, and accepts exactly one file', async () => {
    const form = new FormData(); form.append('file', new File(['A local note'], 'note.txt'));
    const make = (data: FormData, headers?: Record<string, string>) => new Request('http://127.0.0.1:3000/api/documents', { method: 'POST', body: data, headers });
    expect((await readUpload(make(form))).name).toBe('note.txt');
    await expect(readUpload(make(form, { origin: 'https://unrelated.example' }))).rejects.toMatchObject({ status: 403 });
    form.append('another', 'unsupported');
    await expect(readUpload(make(form))).rejects.toMatchObject({ code: 'INVALID_UPLOAD' });
    const large = new FormData(); large.append('file', new File([new Uint8Array(4 * 1024 * 1024 + 100_000)], 'large.pdf'));
    const serialized = make(large);
    const bytes = await serialized.arrayBuffer();
    const oversized = new Request(serialized.url, { method: 'POST', body: bytes, headers: { 'content-type': serialized.headers.get('content-type')!, 'content-length': '2' } });
    await expect(readUpload(oversized)).rejects.toMatchObject({ status: 413 });
  });
});
