import { errorResponse, json, readBody } from "@/lib/http";
import { WorkbenchError, workbenchService } from "@/lib/workbench-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = await readBody(request, ["snapshotId"]);
    if (typeof body.snapshotId !== "string" || !/^[0-9a-f-]{36}$/i.test(body.snapshotId)) {
      throw new WorkbenchError("INVALID_SNAPSHOT", "Preview the request before generating an answer.", 400);
    }
    return json({ run: await workbenchService.generate(body.snapshotId, request.signal) });
  } catch (error) { return errorResponse(error); }
}
