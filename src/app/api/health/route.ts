import { errorResponse, json } from "@/lib/http";
import { workbenchService } from "@/lib/workbench-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try { return json(await workbenchService.health()); }
  catch (error) { return errorResponse(error); }
}
