import "server-only";

import { ContextValidationError } from "./context";
import { OllamaError } from "./ollama";
import { WorkbenchError } from "./errors";

const MAX_BODY_BYTES = 16_384;
const HEADERS = { "Cache-Control": "no-store" };

export function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: HEADERS });
}

/** Limit allocation and reject cross-site mutations of this local prototype. */
export function assertLocalOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  // Next can normalize request.url to localhost even when the browser used
  // 127.0.0.1. The actual Host header identifies the browser-facing origin.
  const internalUrl = new URL(request.url);
  const host = request.headers.get("host") || internalUrl.host;
  let publicUrl: URL;
  try { publicUrl = new URL(`${internalUrl.protocol}//${host}`); }
  catch { throw new WorkbenchError("INVALID_ORIGIN", "Open ContextLens directly on this Mac to use this endpoint.", 403); }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(publicUrl.hostname);
  if (!loopback || publicUrl.host !== host || (origin && origin !== publicUrl.origin) || request.headers.get("sec-fetch-site") === "cross-site") {
    throw new WorkbenchError("INVALID_ORIGIN", "Open ContextLens directly on this Mac to use this endpoint.", 403);
  }
}

export async function readBody(request: Request, keys: readonly string[]): Promise<Record<string, unknown>> {
  assertLocalOrigin(request);
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new WorkbenchError("INVALID_BODY", "Send a JSON request.", 415);
  }
  if (!request.body) throw new WorkbenchError("INVALID_BODY", "The request is empty.", 400);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new WorkbenchError("INVALID_BODY", "This request is too large. Shorten your question and try again.", 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new WorkbenchError("INVALID_BODY", "The request must contain valid JSON.", 400); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).some((key) => !keys.includes(key))) {
    throw new WorkbenchError("INVALID_BODY", "The request contains unsupported fields.", 400);
  }
  return parsed as Record<string, unknown>;
}

export function errorResponse(error: unknown) {
  if (error instanceof ContextValidationError) return json({ error: { code: error.code, message: error.message } }, 400);
  if (error instanceof WorkbenchError) return json({ error: { code: error.code, message: error.message } }, error.status);
  if (error instanceof OllamaError) {
    const status = error.code === "TIMEOUT" ? 504 : error.code === "CANCELLED" ? 499 :
      error.code === "OFFLINE" || error.code === "MISSING_MODEL" ? 503 : 502;
    return json({ error: { code: error.code, message: error.message } }, status);
  }
  return json({ error: { code: "INTERNAL_ERROR", message: "ContextLens could not complete this request. Please try again." } }, 500);
}
