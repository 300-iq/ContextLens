import { WorkbenchError } from './errors';

export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
export const MAX_DOCUMENT_PAGES = 40;
export const MAX_DOCUMENT_TEXT_BYTES = 100_000;
export const MAX_PASSAGE_BYTES = 700;
export const MAX_DOCUMENT_PASSAGES = 200;
export const MAX_ACTIVE_DOCUMENTS = 20;
export const MAX_ACTIVE_PASSAGES = 600;

export type DocumentSummary = Readonly<{
  id: string; filename: string; format: 'pdf' | 'txt' | 'md'; byteCount: number;
  pageCount: number; passageCount: number; emptyPages: number; sha256: string; createdAt: string;
}>;
export type ParsedDocument = Readonly<{
  filename: string; format: DocumentSummary['format']; byteCount: number; sha256: string; pages: readonly string[];
}>;
export type DocumentPassage = Readonly<{ page: number; index: number; content: string }>;

export function documentFormat(filename: string): DocumentSummary['format'] {
  const extension = filename.split('.').at(-1)?.toLowerCase();
  if (extension !== 'pdf' && extension !== 'txt' && extension !== 'md') throw new WorkbenchError('UNSUPPORTED_DOCUMENT', 'Choose a PDF, .txt, or .md file.', 415);
  return extension;
}

export function safeFilename(name: string): string {
  const filename = name.split(/[\\/]/u).at(-1)?.replace(/[\u0000-\u001f\u007f]/gu, '').trim();
  if (!filename || Array.from(filename).length > 160) throw new WorkbenchError('INVALID_DOCUMENT', 'Use a filename containing 1–160 characters.', 400);
  return filename;
}

export function preparePassages(input: ParsedDocument): readonly DocumentPassage[] {
  if (!input || safeFilename(input.filename) !== input.filename || documentFormat(input.filename) !== input.format || !Number.isSafeInteger(input.byteCount) || input.byteCount < 1 || input.byteCount > MAX_UPLOAD_BYTES || !/^[a-f0-9]{64}$/u.test(input.sha256) || !Array.isArray(input.pages) || !input.pages.length || input.pages.length > MAX_DOCUMENT_PAGES || input.pages.some(page => typeof page !== 'string')) throw new WorkbenchError('INVALID_DOCUMENT', 'The document could not be imported. Choose a valid file and try again.', 400);
  const encoder = new TextEncoder();
  if (input.pages.reduce((sum, page) => sum + encoder.encode(page).byteLength, 0) > MAX_DOCUMENT_TEXT_BYTES) throw new WorkbenchError('DOCUMENT_TEXT_LIMIT', 'The extracted document is too large. Import a shorter document with up to 100 KB of text.', 413);
  const passages: DocumentPassage[] = [];
  input.pages.forEach((raw, page) => {
    const text = raw.replace(/\r\n?/gu, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, ' ').trim();
    let current = '', bytes = 0, index = 1;
    const flush = () => { if (current.trim()) passages.push({ page: page + 1, index: index++, content: current.trim() }); current = ''; bytes = 0; };
    for (const token of text.match(/\S+\s*/gu) ?? []) {
      const size = encoder.encode(token).byteLength;
      if (bytes + size > MAX_PASSAGE_BYTES) flush();
      if (size <= MAX_PASSAGE_BYTES) { current += token; bytes += size; }
      else for (const point of token) { const length = encoder.encode(point).byteLength; if (bytes + length > MAX_PASSAGE_BYTES) flush(); current += point; bytes += length; }
    }
    flush();
  });
  if (!passages.length) throw new WorkbenchError('EMPTY_DOCUMENT', 'No selectable text was found. For scanned PDFs, run OCR first and upload the text-enabled PDF.', 422);
  if (passages.length > MAX_DOCUMENT_PASSAGES) throw new WorkbenchError('DOCUMENT_TEXT_LIMIT', 'This document creates too many passages. Import a shorter document.', 413);
  return passages;
}
