import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { buildContextRequest, MAX_INPUT_BYTES, MODEL_NAME, type BuildContextInput } from "./context";
import { generateWithOllama, inspectOllama, OllamaError } from "./ollama";
import type { ContextSnapshot, GenerationRun, HealthStatus } from "./types";
import { type ContextDatabase, getDatabase } from "./database";
import { WorkbenchError } from "./errors";
export { WorkbenchError } from "./errors";

type Dependencies = {
  inspect: typeof inspectOllama;
  generate: typeof generateWithOllama;
  now: () => number;
  id: () => string;
  database?: ContextDatabase;
};

/** SQLite owns source versions, request snapshots, completed runs, and the generation lease. */
export class WorkbenchService {
  private readonly deps: Dependencies;

  constructor(deps: Partial<Dependencies> = {}) {
    this.deps = { inspect: inspectOllama, generate: generateWithOllama, now: Date.now, id: randomUUID, ...deps };
  }

  private get database() { return this.deps.database ?? getDatabase(); }

  async health(): Promise<HealthStatus> {
    try {
      const info = await this.deps.inspect();
      return {
        status: "ready", model: info.modelName, digest: info.digest, version: info.version,
        message: "Ollama is ready on this Mac.",
      };
    } catch (error) {
      if (!(error instanceof OllamaError)) throw error;
      return {
        status: error.code === "MISSING_MODEL" ? "missing_model" :
          error.code === "OFFLINE" || error.code === "TIMEOUT" ? "offline" : "error",
        model: MODEL_NAME, digest: null, version: null, message: error.message,
      };
    }
  }

  async preview(input: BuildContextInput): Promise<ContextSnapshot> {
    const built = buildContextRequest(input, this.database.listSources());
    const health = await this.health();
    const now = this.deps.now();
    const snapshot: ContextSnapshot = Object.freeze({
      id: this.deps.id(),
      createdAt: new Date(now).toISOString(),
      ...built,
      requestHash: createHash("sha256").update(JSON.stringify(built.request)).digest("hex"),
      maxInputBytes: MAX_INPUT_BYTES,
      model: Object.freeze({ name: MODEL_NAME, digest: health.digest, version: health.version }),
    });
    this.database.saveSnapshot(snapshot, now);
    return snapshot;
  }

  async generate(snapshotId: string, signal?: AbortSignal): Promise<GenerationRun> {
    if (signal?.aborted) throw new OllamaError("CANCELLED", "Generation cancelled. Preview and try again when ready.");
    const owner = this.deps.id();
    const record = this.database.acquireGeneration(snapshotId, owner, this.deps.now());
    if ("run" in record) return record.run;
    const { snapshot } = record;
    const startedAt = this.deps.now();
    try {
      if (!snapshot.model.digest) {
        throw new WorkbenchError("PREVIEW_UNVERIFIED", "Start Ollama and preview this request again to verify the model before generating.", 409);
      }
      const info = await this.deps.inspect();
      if (info.digest !== snapshot.model.digest || info.version !== snapshot.model.version) {
        throw new WorkbenchError("MODEL_CHANGED", "The local model or Ollama version changed after this preview. Preview the request again.", 409);
      }
      if (signal?.aborted) throw new OllamaError("CANCELLED", "Generation cancelled. Your previous answers are still available.");
      const result = await this.deps.generate(snapshot.request, signal);
      if (signal?.aborted) throw new OllamaError("CANCELLED", "Generation cancelled. Your previous answers are still available.");
      const run: Omit<GenerationRun, "sequence"> = Object.freeze({
        id: this.deps.id(),
        createdAt: new Date(this.deps.now()).toISOString(),
        snapshot,
        answer: result.answer,
        metrics: Object.freeze({ ...result.metrics }),
        durationMs: Math.max(0, this.deps.now() - startedAt),
      });
      return this.database.saveRun(run, owner, this.deps.now());
    } finally {
      this.database.releaseGeneration(owner);
    }
  }
}

// Reuse the service across development hot reloads. SQLite retains the saved data.
const processState = globalThis as typeof globalThis & { contextLensPersistentService?: WorkbenchService };
export const workbenchService = processState.contextLensPersistentService ??= new WorkbenchService();
