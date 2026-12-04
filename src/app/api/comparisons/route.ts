import { getDatabase } from '@/lib/database';
import { errorResponse, json, readBody } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try { return json({ comparisons: getDatabase().listComparisons() }); }
  catch (error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  try {
    const body = await readBody(request, ['title', 'baselineRunId', 'variationRunId']);
    return json({ comparison: getDatabase().saveComparison({ title: body.title, baselineRunId: body.baselineRunId, variationRunId: body.variationRunId }) }, 201);
  } catch (error) { return errorResponse(error); }
}

export async function DELETE(request: Request) {
  try {
    const body = await readBody(request, ['id']);
    if (typeof body.id !== 'string' || !body.id || body.id.length > 100) return json({ error: { code: 'INVALID_COMPARISON', message: 'Choose a saved comparison to remove.' } }, 400);
    getDatabase().deleteComparison(body.id);
    return json({ deleted: true });
  } catch (error) { return errorResponse(error); }
}
