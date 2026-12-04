import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { OllamaChatPayload } from "./context";
import {
  generateWithOllama,
  inspectOllama,
  OLLAMA_BASE_URL,
  OLLAMA_GENERATION_TIMEOUT_MS,
  OLLAMA_MODEL,
} from "./ollama";

const payload: OllamaChatPayload = {
  model: "gemma3:4b",
  messages: [
    { role: "system", content: "Answer only from the selected context." },
    { role: "user", content: "CONTEXT:\n(No context supplied.)\n\nQUESTION:\nWhat is the access phrase?" },
  ],
  stream: false,
  keep_alive: "10m",
  options: { num_ctx: 4096, num_predict: 128, temperature: 0, top_p: 0.8, top_k: 20, seed: 42 },
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

function completed(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    model: OLLAMA_MODEL,
    message: { role: "assistant", content: "UNKNOWN" },
    done: true,
    done_reason: "stop",
    prompt_eval_count: 30,
    eval_count: 3,
    total_duration: 100_000_000,
    load_duration: 10_000_000,
    prompt_eval_duration: 20_000_000,
    eval_duration: 70_000_000,
    ...overrides,
  };
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  vi.useRealTimers();
});

describe("inspectOllama", () => {
  it("reads the installed model digest and exact server version from local endpoints", async () => {
    fetchMock.mockImplementation(async (input) => {
      if (String(input).endsWith("/api/tags")) {
        return json({ models: [{ name: "other:latest", digest: "other" }, { model: OLLAMA_MODEL, digest: "sha-digest" }] });
      }
      return json({ version: "0.12.5" });
    });

    await expect(inspectOllama()).resolves.toEqual({ modelName: OLLAMA_MODEL, digest: "sha-digest", version: "0.12.5" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, options] of fetchMock.mock.calls) {
      expect(String(url)).toMatch(/^http:\/\/127\.0\.0\.1:11434\/api\/(tags|version)$/);
      expect(options).toMatchObject({ method: "GET", redirect: "error", cache: "no-store" });
      expect(options?.body).toBeUndefined();
    }
  });

  it("reports a missing model without attempting a download", async () => {
    fetchMock.mockImplementation(async (input) =>
      String(input).endsWith("/api/tags") ? json({ models: [] }) : json({ version: "0.12.5" }),
    );
    await expect(inspectOllama()).rejects.toMatchObject({ code: "MISSING_MODEL" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    [{ models: [{ name: OLLAMA_MODEL }] }, { version: "0.12.5" }],
    [{ models: [{ name: OLLAMA_MODEL, digest: "" }] }, { version: "0.12.5" }],
    [{ models: [{ name: OLLAMA_MODEL, digest: "digest" }] }, {}],
    [{ models: "unexpected" }, { version: "0.12.5" }],
  ])("rejects unavailable provenance rather than inventing metadata", async (catalog, version) => {
    fetchMock.mockImplementation(async (input) => json(String(input).endsWith("/api/tags") ? catalog : version));
    await expect(inspectOllama()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("does not expose network exception details", async () => {
    fetchMock.mockRejectedValue(new Error("Internal path /private/secret and upstream credentials"));
    await expect(inspectOllama()).rejects.toMatchObject({
      code: "OFFLINE",
      message: "Cannot connect to Ollama on this Mac. Start the local server and try again.",
    });
  });

  it("bounds readiness requests to five seconds", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation((_input, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      }),
    );
    const assertion = expect(inspectOllama()).rejects.toMatchObject({ code: "TIMEOUT" });
    await vi.advanceTimersByTimeAsync(5_000);
    await assertion;
    expect(fetchMock.mock.calls.every(([, options]) => options?.signal?.aborted)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("generateWithOllama", () => {
  it("sends the exact serialized snapshot once, without history or extra instructions", async () => {
    fetchMock.mockResolvedValue(json(completed({ message: { role: "assistant", content: " UNKNOWN\n" } })));
    const before = JSON.stringify(payload);
    const result = await generateWithOllama(payload);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(`${OLLAMA_BASE_URL}/api/chat`, expect.objectContaining({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: before,
      redirect: "error",
      cache: "no-store",
    }));
    expect(JSON.stringify(payload)).toBe(before);
    expect(result).toEqual({
      answer: " UNKNOWN\n",
      doneReason: "stop",
      metrics: {
        promptTokens: 30,
        outputTokens: 3,
        totalDurationNs: 100_000_000,
        loadDurationNs: 10_000_000,
        promptEvalDurationNs: 20_000_000,
        evalDurationNs: 70_000_000,
      },
    });
  });

  it("does not carry an earlier answer into the next request", async () => {
    fetchMock.mockImplementation(async () => json(completed()));
    await generateWithOllama(payload);
    await generateWithOllama(payload);
    expect(fetchMock.mock.calls.map(([, options]) => options?.body)).toEqual([JSON.stringify(payload), JSON.stringify(payload)]);
  });

  it("leaves unavailable metrics null", async () => {
    fetchMock.mockResolvedValue(json({ message: { content: "UNKNOWN" }, done: true }));
    await expect(generateWithOllama(payload)).resolves.toEqual({
      answer: "UNKNOWN",
      doneReason: null,
      metrics: {
        promptTokens: null, outputTokens: null, totalDurationNs: null, loadDurationNs: null,
        promptEvalDurationNs: null, evalDurationNs: null,
      },
    });
  });

  it.each([
    { message: null },
    { message: { content: 12 } },
    { message: { content: "   " } },
    { model: "another-model:4b" },
    { eval_count: -1 },
    { eval_count: "12" },
    { done_reason: "unexpected" },
  ])("rejects malformed generation data: %o", async (overrides) => {
    fetchMock.mockResolvedValue(json(completed(overrides)));
    await expect(generateWithOllama(payload)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it.each([{ done: false }, { done_reason: "length" }])("preserves incomplete content separately from a completed answer", async (overrides) => {
    fetchMock.mockResolvedValue(json(completed({ message: { content: "Partial answer" }, ...overrides })));
    await expect(generateWithOllama(payload)).rejects.toMatchObject({ code: "INCOMPLETE", partialAnswer: "Partial answer" });
  });

  it("rejects a different configured model before contacting any server", async () => {
    await expect(generateWithOllama({ ...payload, model: "model:cloud" })).rejects.toMatchObject({ code: "GENERATION_FAILED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([json({ error: "Internal sensitive path" }, 500), json({ error: "Internal sensitive path" })])(
    "keeps upstream generation error details private", async (response) => {
      fetchMock.mockResolvedValue(response);
      await expect(generateWithOllama(payload)).rejects.toMatchObject({
        code: "GENERATION_FAILED",
        message: "Ollama could not generate an answer. Check the local server and try again.",
      });
    },
  );

  it("reports a model removed after the readiness check", async () => {
    fetchMock.mockResolvedValue(json({ error: "model not found" }, 404));
    await expect(generateWithOllama(payload)).rejects.toMatchObject({ code: "MISSING_MODEL" });
  });

  it("rejects invalid JSON", async () => {
    fetchMock.mockResolvedValue(new Response("<html>unexpected response</html>"));
    await expect(generateWithOllama(payload)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("bounds response size", async () => {
    fetchMock.mockResolvedValue(json(completed({ message: { content: "x".repeat(1_048_577) } })));
    await expect(generateWithOllama(payload)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("does not send a request when already cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(generateWithOllama(payload, controller.signal)).rejects.toMatchObject({ code: "CANCELLED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("aborts the actual fetch when the user cancels", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    fetchMock.mockImplementation((_input, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      }),
    );
    const assertion = expect(generateWithOllama(payload, controller.signal)).rejects.toMatchObject({ code: "CANCELLED" });
    controller.abort();
    await assertion;
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts generation after 120 seconds and removes its timer", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation((_input, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      }),
    );
    const assertion = expect(generateWithOllama(payload)).rejects.toMatchObject({ code: "TIMEOUT" });
    await vi.advanceTimersByTimeAsync(OLLAMA_GENERATION_TIMEOUT_MS);
    await assertion;
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cleans up timers after successful generation", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(json(completed()));
    await generateWithOllama(payload);
    expect(vi.getTimerCount()).toBe(0);
  });
});
