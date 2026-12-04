import { getDatabase } from "@/lib/database";
import { errorResponse, json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const value = new URL(request.url).searchParams.get("before");
    return json(getDatabase().listRuns(value === null ? undefined : Number(value)));
  } catch (error) { return errorResponse(error); }
}
