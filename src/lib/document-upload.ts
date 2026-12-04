import { assertLocalOrigin } from './http';
import { MAX_UPLOAD_BYTES } from './documents';
import { WorkbenchError } from './errors';

export async function readUpload(request: Request): Promise<File> {
  assertLocalOrigin(request);
  if (!request.headers.get('content-type')?.startsWith('multipart/form-data;')) throw new WorkbenchError('INVALID_UPLOAD', 'Upload a file using the document picker.', 415);
  const maximum = MAX_UPLOAD_BYTES + 65_536;
  const declared = Number(request.headers.get('content-length'));
  if (declared > maximum) throw new WorkbenchError('UPLOAD_LIMIT', 'Choose a file smaller than 4 MB.', 413);
  if (!request.body) throw new WorkbenchError('INVALID_UPLOAD', 'Choose a document to upload.', 400);
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) { await reader.cancel(); throw new WorkbenchError('UPLOAD_LIMIT', 'Choose a file smaller than 4 MB.', 413); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  let form: FormData;
  try { form = await new Response(bytes.buffer, { headers: { 'Content-Type': request.headers.get('content-type')! } }).formData(); }
  catch { throw new WorkbenchError('INVALID_UPLOAD', 'The upload could not be read. Choose the file again.', 400); }
  const values = [...form.entries()];
  if (values.length !== 1 || values[0][0] !== 'file' || !(values[0][1] instanceof File)) throw new WorkbenchError('INVALID_UPLOAD', 'Upload one document at a time.', 400);
  const file = values[0][1];
  if (file.size > MAX_UPLOAD_BYTES) throw new WorkbenchError('UPLOAD_LIMIT', 'Choose a file smaller than 4 MB.', 413);
  return file;
}
