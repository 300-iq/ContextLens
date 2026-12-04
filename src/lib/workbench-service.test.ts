import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MODEL_NAME } from "./context";
import { OllamaError, type OllamaGeneration, type generateWithOllama } from "./ollama";
import { DEFAULT_PROMPT, SEEDED_SOURCES } from "./seeds";
import { WorkbenchService } from "./workbench-service";
import { ContextDatabase, MAX_PENDING_SNAPSHOTS, SNAPSHOT_TTL_MS } from "./database";

const info = { modelName: MODEL_NAME, digest: "digest-a", version: "0.34.0" };
const output: OllamaGeneration = { answer: "CEDAR-731", doneReason: "stop", metrics: {
  promptTokens: 400, outputTokens: 5, totalDurationNs: 100, loadDurationNs: 10, promptEvalDurationNs: 20, evalDurationNs: 70,
} };
const input = { prompt: DEFAULT_PROMPT, selectedSourceIds: SEEDED_SOURCES.map(source => source.id) };
const databases: ContextDatabase[] = [];
afterEach(() => { databases.splice(0).forEach(database => database.close()); });

function fixture() {
  let now = 1_700_000_000_000;
  let id = 0;
  const inspect = vi.fn(async () => ({ ...info }));
  const generate = vi.fn<typeof generateWithOllama>(async () => structuredClone(output));
  const database = new ContextDatabase(":memory:");
  databases.push(database);
  const service = new WorkbenchService({ database, inspect, generate, now: () => now, id: () => `id-${++id}` });
  return { service, inspect, generate, advance: (milliseconds: number) => { now += milliseconds; } };
}

describe("saved request workflow", () => {
  it("sends the exact preview, preserves its hash and source copies, and excludes earlier answers on a later run", async () => {
    const { service, generate } = fixture();
    const first = await service.preview(input);
    const saved = await service.generate(first.id);
    expect(generate).toHaveBeenCalledWith(first.request, undefined);
    expect(first.requestHash).toBe(createHash("sha256").update(JSON.stringify(first.request)).digest("hex"));
    expect(saved.snapshot).toEqual(first);
    expect(Object.isFrozen(saved.snapshot.sources[0].provenance)).toBe(true);
    expect(Object.isFrozen(saved.metrics)).toBe(true);
    const second = await service.preview({ ...input, selectedSourceIds: input.selectedSourceIds.filter(id => !id.startsWith("memory")) });
    generate.mockResolvedValueOnce({ ...output, answer: "UNKNOWN" });
    await service.generate(second.id);
    const secondPayload = generate.mock.calls[1][0];
    expect(JSON.stringify(secondPayload)).not.toContain("CEDAR-731");
    expect(second.request.messages).toHaveLength(2);
    expect(saved.answer).toBe("CEDAR-731");
    expect(JSON.stringify(saved.snapshot.request)).toContain("CEDAR-731");
  });

  it("allows an offline preview but requires a fresh verified preview before generation", async () => {
    const { service, inspect, generate } = fixture();
    inspect.mockRejectedValueOnce(new OllamaError("OFFLINE", "Start Ollama."));
    const offline = await service.preview(input);
    expect(offline.model.digest).toBeNull();
    await expect(service.generate(offline.id)).rejects.toMatchObject({ code: "PREVIEW_UNVERIFIED" });
    expect(generate).not.toHaveBeenCalled();
    const online = await service.preview(input);
    await expect(service.generate(online.id)).resolves.toMatchObject({ answer: "CEDAR-731" });
  });

  it.each([{ digest: "digest-b" }, { version: "0.35.0" }])("blocks a model/version change: %o", async (change) => {
    const { service, inspect, generate } = fixture();
    const snapshot = await service.preview(input);
    inspect.mockResolvedValueOnce({ ...info, ...change });
    await expect(service.generate(snapshot.id)).rejects.toMatchObject({ code: "MODEL_CHANGED" });
    expect(generate).not.toHaveBeenCalled();
    await expect(service.generate(snapshot.id)).resolves.toMatchObject({ answer: "CEDAR-731" });
  });

  it("prevents concurrent generation across previews, and caches a completed HTTP retry", async () => {
    const { service, generate } = fixture();
    const first = await service.preview(input);
    const second = await service.preview(input);
    let finish!: (result: OllamaGeneration) => void;
    generate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = service.generate(first.id);
    await vi.waitFor(() => expect(generate).toHaveBeenCalledOnce());
    await expect(service.generate(second.id)).rejects.toMatchObject({ code: "BUSY" });
    finish(output);
    const completed = await pending;
    expect(await service.generate(first.id)).toEqual(completed);
    expect(generate).toHaveBeenCalledOnce();
    await service.generate(second.id);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it.each(["OFFLINE", "TIMEOUT", "CANCELLED", "INCOMPLETE"] as const)("releases its lock after %s and permits a retry", async code => {
    const { service, generate } = fixture();
    const snapshot = await service.preview(input);
    generate.mockRejectedValueOnce(new OllamaError(code, "Request failed."));
    await expect(service.generate(snapshot.id)).rejects.toMatchObject({ code });
    await expect(service.generate(snapshot.id)).resolves.toMatchObject({ answer: "CEDAR-731" });
  });

  it("propagates cancellation and refuses to save a result delivered after cancellation", async () => {
    const { service, generate } = fixture();
    const snapshot = await service.preview(input);
    const controller = new AbortController();
    generate.mockImplementationOnce(async () => { controller.abort(); return output; });
    await expect(service.generate(snapshot.id, controller.signal)).rejects.toMatchObject({ code: "CANCELLED" });
    expect(generate).toHaveBeenCalledWith(snapshot.request, controller.signal);
    await service.generate(snapshot.id);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("expires requests and bounds unused previews", async () => {
    const { service, advance, generate } = fixture();
    const expired = await service.preview(input);
    advance(SNAPSHOT_TTL_MS);
    await expect(service.generate(expired.id)).rejects.toMatchObject({ code: "SNAPSHOT_EXPIRED" });
    const evicted = await service.preview(input);
    for (let i = 0; i < MAX_PENDING_SNAPSHOTS; i++) await service.preview(input);
    await expect(service.generate(evicted.id)).rejects.toMatchObject({ code: "SNAPSHOT_EXPIRED" });
    expect(generate).not.toHaveBeenCalled();
  });
});
