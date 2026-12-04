import { getDatabase } from "@/lib/database";
import { errorResponse, json, readBody } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const body = await readBody(request, ["title", "content", "fact", "expectedVersion"]);
    return json({ source: getDatabase().updateMemory(id, { title: body.title, content: body.content, fact: body.fact, expectedVersion: body.expectedVersion }) });
  } catch (error) { return errorResponse(error); }
}

export async function DELETE(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const body = await readBody(request, ["expectedVersion"]);
    getDatabase().deleteMemory(id, body.expectedVersion);
    return json({ deleted: true });
  } catch (error) { return errorResponse(error); }
}
