import type { BuildContextInput } from "@/lib/context";
import { errorResponse, json, readBody } from "@/lib/http";
import { workbenchService } from "@/lib/workbench-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = await readBody(request, ["prompt", "selectedSourceIds", "resolutions"]);
    // The shared builder validates every field at runtime before using it.
    const snapshot = await workbenchService.preview(body as BuildContextInput);
    return json({ snapshot });
  } catch (error) { return errorResponse(error); }
}
