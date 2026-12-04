import { getDatabase } from '@/lib/database';
import { parseDocument } from '@/lib/document-parser';
import { readUpload } from '@/lib/document-upload';
import { errorResponse, json, readBody } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try { return json({ documents: getDatabase().listDocuments() }); }
  catch (error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  try {
    const file = await readUpload(request);
    const parsed = await parseDocument(file.name, new Uint8Array(await file.arrayBuffer()), request.signal);
    const result = getDatabase().createDocument(parsed);
    return json(result, result.duplicate ? 200 : 201);
  } catch (error) { return errorResponse(error); }
}

export async function DELETE(request: Request) {
  try {
    const body = await readBody(request, ['id']);
    if (typeof body.id !== 'string' || !body.id || body.id.length > 100) return json({ error: { code: 'INVALID_DOCUMENT', message: 'Choose a document to remove.' } }, 400);
    return json(getDatabase().deleteDocument(body.id));
  } catch (error) { return errorResponse(error); }
}
