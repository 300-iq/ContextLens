import "server-only";

import { MODEL_NAME, type OllamaChatPayload } from "./context";

export const OLLAMA_BASE_URL = "http://127.0.0.1:11434";
export const OLLAMA_MODEL = MODEL_NAME;
export const OLLAMA_GENERATION_TIMEOUT_MS = 120_000;
const HEALTH_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 1_048_576;

export type OllamaErrorCode =
  | "OFFLINE"
  | "MISSING_MODEL"
  | "INVALID_RESPONSE"
  | "GENERATION_FAILED"
  | "TIMEOUT"
  | "CANCELLED"
  | "INCOMPLETE";

/** Messages are safe to display; upstream error bodies never reach the client. */
export class OllamaError extends Error {
  readonly code: OllamaErrorCode;
  readonly partialAnswer?: string;

  constructor(code: OllamaErrorCode, message: string, partialAnswer?: string) {
    super(message);
    this.name = "OllamaError";
    this.code = code;
    this.partialAnswer = partialAnswer;
  }
}

export interface OllamaInfo {
  modelName: string;
  digest: string;
  version: string;
}

export interface OllamaMetrics {
  promptTokens: number | null;
  outputTokens: number | null;
  totalDurationNs: number | null;
  loadDurationNs: number | null;
  promptEvalDurationNs: number | null;
  evalDurationNs: number | null;
}

export interface OllamaGeneration {
  answer: string;
  doneReason: string | null;
  metrics: OllamaMetrics;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidResponse(): OllamaError {
  return new OllamaError("INVALID_RESPONSE", "Ollama returned an unexpected response. Try again.");
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  if (!response.body) throw invalidResponse();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw invalidResponse();
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw invalidResponse();
  }
  if (!isRecord(parsed)) throw invalidResponse();
  return parsed;
}

async function request(
  path: "/api/tags" | "/api/version" | "/api/chat",
  payload?: OllamaChatPayload,
  externalSignal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  let timedOut = false;
  const cancel = () => controller.abort();
  if (externalSignal?.aborted) controller.abort();
  else externalSignal?.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, payload ? OLLAMA_GENERATION_TIMEOUT_MS : HEALTH_TIMEOUT_MS);

  try {
    if (controller.signal.aborted) {
      throw new OllamaError("CANCELLED", "Generation cancelled. Your previous answers are still available.");
    }
    const response = await fetch(`${OLLAMA_BASE_URL}${path}`, {
      method: payload ? "POST" : "GET",
      ...(payload
        ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }
        : {}),
      signal: controller.signal,
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (payload && response.status === 404) {
        throw new OllamaError("MISSING_MODEL", `Download ${OLLAMA_MODEL} in Ollama, then check the connection again.`);
      }
      throw new OllamaError(
        payload ? "GENERATION_FAILED" : "OFFLINE",
        payload
          ? "Ollama could not generate an answer. Check the local server and try again."
          : "Cannot reach a ready Ollama server. Start Ollama on this Mac, then check the connection again.",
      );
    }
    const result = await readJson(response);
    if (typeof result.error !== "undefined") {
      throw new OllamaError(
        payload ? "GENERATION_FAILED" : "OFFLINE",
        payload
          ? "Ollama could not generate an answer. Check the local server and try again."
          : "Ollama is not ready. Check the local server and try again.",
      );
    }
    return result;
  } catch (error) {
    if (timedOut) {
      throw new OllamaError(
        "TIMEOUT",
        payload
          ? "Ollama did not finish within 120 seconds. Your previous answers are still available. Try again."
          : "Ollama did not respond within 5 seconds. Check the local server and try again.",
      );
    }
    if (externalSignal?.aborted) {
      throw new OllamaError("CANCELLED", "Generation cancelled. Your previous answers are still available.");
    }
    if (error instanceof OllamaError) throw error;
    throw new OllamaError(
      "OFFLINE",
      "Cannot connect to Ollama on this Mac. Start the local server and try again.",
    );
  } finally {
    clearTimeout(timeout);
    externalSignal?.removeEventListener("abort", cancel);
  }
}

/** Readiness means the local API responds and the chosen model is installed. */
export async function inspectOllama(): Promise<OllamaInfo> {
  const [catalog, server] = await Promise.all([request("/api/tags"), request("/api/version")]);
  if (!Array.isArray(catalog.models) || typeof server.version !== "string" || !server.version.trim()) {
    throw invalidResponse();
  }
  const installed = catalog.models.find(
    (model: unknown) => isRecord(model) && (model.name === OLLAMA_MODEL || model.model === OLLAMA_MODEL),
  );
  if (!installed) {
    throw new OllamaError("MISSING_MODEL", `Download ${OLLAMA_MODEL} in Ollama, then check the connection again.`);
  }
  if (!isRecord(installed) || typeof installed.digest !== "string" || !installed.digest.trim()) {
    throw invalidResponse();
  }
  return { modelName: OLLAMA_MODEL, digest: installed.digest, version: server.version };
}

function metric(data: Record<string, unknown>, key: string): number | null {
  const value = data[key];
  if (value === undefined) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw invalidResponse();
  return value;
}

/** Serialize the already-built snapshot exactly; never add history or instructions. */
export async function generateWithOllama(
  payload: OllamaChatPayload,
  externalSignal?: AbortSignal,
): Promise<OllamaGeneration> {
  if (payload.model !== OLLAMA_MODEL || payload.stream !== false) {
    throw new OllamaError("GENERATION_FAILED", "The request does not match the configured local model.");
  }
  const data = await request("/api/chat", payload, externalSignal);
  if (data.model !== undefined && data.model !== OLLAMA_MODEL) throw invalidResponse();
  if (!isRecord(data.message) || typeof data.message.content !== "string") throw invalidResponse();
  const answer = data.message.content;
  if (data.done !== true || data.done_reason === "length") {
    throw new OllamaError(
      "INCOMPLETE",
      data.done_reason === "length"
        ? "The answer reached the output limit and is incomplete. Try a question that asks for a shorter answer."
        : "Ollama stopped before finishing the answer. Try again.",
      answer,
    );
  }
  if (!answer.trim() || (data.done_reason !== undefined && data.done_reason !== "stop")) {
    throw invalidResponse();
  }
  return {
    answer,
    doneReason: typeof data.done_reason === "string" ? data.done_reason : null,
    metrics: {
      promptTokens: metric(data, "prompt_eval_count"),
      outputTokens: metric(data, "eval_count"),
      totalDurationNs: metric(data, "total_duration"),
      loadDurationNs: metric(data, "load_duration"),
      promptEvalDurationNs: metric(data, "prompt_eval_duration"),
      evalDurationNs: metric(data, "eval_duration"),
    },
  };
}
