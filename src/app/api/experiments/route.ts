import { getDatabase } from '@/lib/database';
import { errorResponse, json, readBody } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const body = await readBody(request, ['experiment']);
    return json(getDatabase().loadExperiment(body.experiment));
  } catch (error) { return errorResponse(error); }
}
