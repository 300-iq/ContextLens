import { describe, expect, it } from "vitest";
import { errorResponse, readBody } from "./http";
import { ContextValidationError } from "./context";
import { OllamaError } from "./ollama";

const keys = ["prompt", "selectedSourceIds"];
function request(body: string, headers: Record<string, string> = {}) {
  return new Request("http://127.0.0.1:3000/api/preview", {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body,
  });
}

describe("local request boundary", () => {
  it("accepts same-origin JSON and preserves Unicode", async () => {
    const data = { prompt: "Résumé 😀", selectedSourceIds: [] };
    expect(await readBody(request(JSON.stringify(data), { origin: "http://127.0.0.1:3000" }), keys)).toEqual(data);
  });
  it("accepts the actual loopback Host when Next normalizes the internal URL", async () => {
    const normalized = new Request("http://localhost:3100/api/preview", {
      method: "POST", headers: { "content-type": "application/json", host: "127.0.0.1:3100", origin: "http://127.0.0.1:3100" }, body: "{}",
    });
    expect(await readBody(normalized, keys)).toEqual({});
  });
  it("rejects a non-loopback Host even when the supplied origin matches it", async () => {
    await expect(readBody(request("{}", { host: "unrelated.example", origin: "http://unrelated.example" }), keys)).rejects.toMatchObject({ status: 403 });
  });
  it.each(["{", "null", "[]", '"text"'])("rejects malformed/nonobject JSON: %s", async body => {
    await expect(readBody(request(body), keys)).rejects.toMatchObject({ code: "INVALID_BODY", status: 400 });
  });
  it.each(["messages", "history", "request", "model", "__proto__"])("rejects arbitrary %s fields", async field => {
    await expect(readBody(request(`{"${field}":{}}`), keys)).rejects.toMatchObject({ code: "INVALID_BODY" });
  });
  it("does not allow the generation caller to replace the stored request", async () => {
    await expect(readBody(request('{"snapshotId":"id","request":{"messages":[]}}'), ["snapshotId"])).rejects.toMatchObject({ code: "INVALID_BODY" });
  });
  it.each<Record<string, string>>([{ origin: "https://unrelated.example" }, { "sec-fetch-site": "cross-site" }, { origin: "null" }])("rejects cross-site requests: %o", async headers => {
    await expect(readBody(request("{}", headers), keys)).rejects.toMatchObject({ code: "INVALID_ORIGIN", status: 403 });
  });
  it("checks content type and actual byte size without trusting Content-Length", async () => {
    await expect(readBody(request("{}", { "content-type": "text/plain" }), keys)).rejects.toMatchObject({ status: 415 });
    await expect(readBody(request(JSON.stringify({ prompt: "😀".repeat(5000) }), { "content-length": "2" }), keys)).rejects.toMatchObject({ status: 413 });
  });
  it("does not expose internal errors or partial model output", async () => {
    expect(await errorResponse(new Error("internal secret")).text()).not.toContain("secret");
    const incomplete = errorResponse(new OllamaError("INCOMPLETE", "Incomplete answer.", "partial secret"));
    expect(incomplete.status).toBe(502);
    expect(await incomplete.text()).not.toContain("partial secret");
    expect(errorResponse(new ContextValidationError("INVALID_PROMPT", "Enter a question.")).status).toBe(400);
    expect(errorResponse(new OllamaError("TIMEOUT", "Timed out.")).status).toBe(504);
  });
});
