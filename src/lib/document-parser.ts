import 'server-only';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { WorkbenchError } from './errors';
import { MAX_UPLOAD_BYTES, documentFormat, preparePassages, safeFilename, type ParsedDocument } from './documents';

export async function parseDocument(filename: string, bytes: Uint8Array, signal?: AbortSignal): Promise<ParsedDocument> {
  filename = safeFilename(filename);
  const format = documentFormat(filename);
  if (!bytes.length) throw new WorkbenchError('EMPTY_DOCUMENT', 'This file is empty. Choose a document with text.', 422);
  if (bytes.length > MAX_UPLOAD_BYTES) throw new WorkbenchError('UPLOAD_LIMIT', 'Choose a file smaller than 4 MB.', 413);
  let pages: string[];
  if (format === 'pdf') {
    if (new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-') throw new WorkbenchError('INVALID_PDF', 'This file is not a valid PDF. Try exporting it as a new PDF.', 422);
    pages = await new Promise<string[]>((resolvePages, reject) => {
      const child = execFile(process.execPath, ['--max-old-space-size=192', resolve(process.cwd(), 'scripts/extract-pdf.mjs')], { timeout: 15_000, maxBuffer: 600_000, signal }, (error, stdout) => {
        if (signal?.aborted) return reject(new WorkbenchError('CANCELLED', 'Document import was canceled.', 499));
        if (error) return reject(new WorkbenchError('PDF_EXTRACTION_FAILED', 'This PDF could not be processed within the local limits. Try a smaller PDF or upload its text.', 422));
        try {
          const result = JSON.parse(stdout);
          if (result.error) {
            const messages: Record<string, string> = { PASSWORD: 'This PDF is password-protected. Upload an unlocked copy.', PAGE_LIMIT: 'Import a PDF with up to 40 pages.', TEXT_LIMIT: 'Import a shorter document with up to 100 KB of extracted text.', INVALID_PDF: 'This PDF could not be read. Try exporting it as a new PDF.' };
            return reject(new WorkbenchError(result.error === 'PASSWORD' ? 'PDF_PASSWORD' : 'INVALID_PDF', messages[result.error] ?? 'This PDF could not be imported.', 422));
          }
          if (!Array.isArray(result.pages) || result.pages.some((page: unknown) => typeof page !== 'string')) throw new Error('Invalid extraction output');
          resolvePages(result.pages);
        } catch { reject(new WorkbenchError('INVALID_PDF', 'This PDF could not be read. Try exporting it as a new PDF.', 422)); }
      });
      child.stdin?.on('error', () => { /* A terminated parser can close stdin early. */ });
      child.stdin?.end(bytes);
    });
  } else {
    try { const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); if (text.includes('\0')) throw new Error('Binary data'); pages = [text]; }
    catch { throw new WorkbenchError('INVALID_TEXT', 'Use a UTF-8 text or Markdown file. This file appears to contain binary or unsupported text.', 422); }
  }
  const document = { filename, format, byteCount: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), pages };
  preparePassages(document);
  return document;
}
