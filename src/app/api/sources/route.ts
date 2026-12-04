import { getDatabase } from "@/lib/database";
import { errorResponse, json, readBody } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try { return json({ sources: getDatabase().listSources() }); }
  catch (error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  try {
    const body = await readBody(request, ["title", "content", "fact"]);
    return json({ source: getDatabase().createMemory({ title: body.title, content: body.content, fact: body.fact }) }, 201);
  } catch (error) { return errorResponse(error); }
}
