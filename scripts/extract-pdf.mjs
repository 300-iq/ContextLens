import { getDocumentProxy } from 'unpdf';

// Run PDF parsing in an isolated, memory-limited process. The parent enforces
// input/output bounds and a hard timeout; no user filenames become shell code.
console.log = (...values) => process.stderr.write(`${values.join(' ')}\n`);
let pdf;
try {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) { size += chunk.length; if (size > 4 * 1024 * 1024) throw new Error('UPLOAD_LIMIT'); chunks.push(chunk); }
  pdf = await getDocumentProxy(new Uint8Array(Buffer.concat(chunks)), { isEvalSupported: false, useSystemFonts: false, useWorkerFetch: false, stopAtErrors: true });
  if (pdf.numPages > 40) throw new Error('PAGE_LIMIT');
  const pages = [];
  let textBytes = 0;
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const content = await page.getTextContent();
    const text = content.items.filter(item => 'str' in item).map(item => item.str + (item.hasEOL ? '\n' : ' ')).join('').trim();
    textBytes += Buffer.byteLength(text);
    if (textBytes > 100_000) throw new Error('TEXT_LIMIT');
    pages.push(text);
    page.cleanup();
  }
  process.stdout.write(JSON.stringify({ pages }));
} catch (error) {
  process.stdout.write(JSON.stringify({ error: error?.name === 'PasswordException' ? 'PASSWORD' : ['PAGE_LIMIT', 'TEXT_LIMIT', 'UPLOAD_LIMIT'].includes(error?.message) ? error.message : 'INVALID_PDF' }));
} finally {
  // Newer PDF.js releases expose teardown on the loading task rather than
  // PDFDocumentProxy itself. The process also releases all resources on exit.
  try { await pdf?.loadingTask?.destroy?.(); } catch { /* Extraction result is already complete. */ }
}
