import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContextDatabase, GENERATION_LEASE_MS, MAX_PENDING_SNAPSHOTS, SNAPSHOT_TTL_MS } from "./database";
import { WorkbenchService } from "./workbench-service";
import { DEFAULT_PROMPT, SEEDED_SOURCES } from "./seeds";
import { MODEL_NAME, type OllamaChatPayload } from "./context";
import type { OllamaGeneration } from "./ollama";
import { factKey } from "./conflicts";
import { DatabaseSync } from "node:sqlite";
import type { GenerationRun } from './types';

const directories: string[] = [];
const databases = new Set<ContextDatabase>();
afterEach(() => {
  for (const db of databases) db.close();
  databases.clear();
  directories.splice(0).forEach(path => rmSync(path, { recursive: true, force: true }));
});
function disk() {
  const dir = mkdtempSync(join(tmpdir(), "contextlens-db-test-"));
  directories.push(dir);
  return join(dir, "data.sqlite");
}
function open(path = ":memory:") { const db = new ContextDatabase(path); databases.add(db); return db; }
function close(db: ContextDatabase) { db.close(); databases.delete(db); }
function service(db: ContextDatabase, now = () => Date.now()) {
  const generate = vi.fn(async (payload: OllamaChatPayload): Promise<OllamaGeneration> => ({
    answer: JSON.stringify(payload).includes("AMBER-842") ? "AMBER-842" : JSON.stringify(payload).includes("CEDAR-731") ? "CEDAR-731" : "UNKNOWN",
    doneReason: "stop", metrics: { promptTokens: 10, outputTokens: 3, totalDurationNs: 1, loadDurationNs: 1, promptEvalDurationNs: 1, evalDurationNs: 1 },
  }));
  return { instance: new WorkbenchService({ database: db, now, generate, inspect: async () => ({ modelName: MODEL_NAME, digest: "digest", version: "test" }) }), generate };
}
const input = { prompt: DEFAULT_PROMPT, selectedSourceIds: SEEDED_SOURCES.map(source => source.id) };

describe("SQLite memory lifecycle", () => {
  it("loads demo scenarios atomically, reuses exact matches, and never overwrites edited memories", () => {
    const db = open();
    const original = db.listSources();
    const first = db.loadExperiment('memory');
    expect(first.created).toBe(1);
    expect(db.loadExperiment('memory').selectedSourceIds).toEqual(first.selectedSourceIds);
    expect(db.loadExperiment('memory').created).toBe(0);
    const id = first.selectedSourceIds[0];
    const edited = db.updateMemory(id, { title: 'Demo · access phrase', content: 'Keep my edits.', expectedVersion: 1 });
    const reloaded = db.loadExperiment('memory');
    expect(reloaded.selectedSourceIds[0]).not.toBe(id);
    expect(db.listSources()).toContainEqual(edited);
    expect(db.listSources().slice(0, original.length)).toEqual(original);
    const conflict = db.loadExperiment('conflict');
    expect(conflict.created).toBe(2);
    expect(db.loadExperiment('conflict').created).toBe(0);
    expect(conflict.selectedSourceIds).toHaveLength(2);
    expect(() => db.loadExperiment('toString')).toThrow(/available experiment/);
    expect(() => db.loadExperiment(null)).toThrow(/available experiment/);
  });

  it("does not partially install scenarios at the memory limit or during generation", async () => {
    const db = open();
    // The seed already contains one active memory. Leave exactly one free slot.
    for (let index = 0; index < 48; index++) db.createMemory({ title: `Note ${index}`, content: 'A note.' });
    const before = db.listSources();
    expect(() => db.loadExperiment('conflict')).toThrow(/not enough room/);
    expect(db.listSources()).toEqual(before);
    const app = service(db);
    const snapshot = await app.instance.preview(input);
    db.acquireGeneration(snapshot.id, 'busy-test', Date.now());
    expect(() => db.loadExperiment('memory')).toThrow(/being generated/);
    expect(db.listSources()).toEqual(before);
  });

  it("reopens comparisons whose original answers are outside the latest history page", async () => {
    const path = disk();
    let db = open(path);
    const app = service(db);
    const baseline = await app.instance.generate((await app.instance.preview(input)).id);
    const variation = await app.instance.generate((await app.instance.preview({ ...input, selectedSourceIds: [] })).id);
    const saved = db.saveComparison({ title: "Memory inclusion", baselineRunId: baseline.id, variationRunId: variation.id });
    for (let i = 0; i < 21; i++) await app.instance.generate((await app.instance.preview(input)).id);
    db.deleteMemory("memory-lark-phrase", 1);
    expect(db.listRuns().runs.some(run => run.id === baseline.id)).toBe(false);
    close(db);
    db = open(path);
    expect(db.listComparisons()).toEqual([saved]);
    expect(db.listComparisons()[0].baseline).toEqual(baseline);
    expect(Object.isFrozen(db.listComparisons()[0].baseline.snapshot.sources)).toBe(true);
    db.deleteComparison(saved.id);
    expect(db.listComparisons()).toEqual([]);
    expect(db.listRuns().runs).toHaveLength(20);
    expect(() => db.deleteComparison(saved.id)).toThrow(/already removed/);
  });

  it("validates comparison references and names before saving", async () => {
    const db = open(), app = service(db);
    const first = await app.instance.generate((await app.instance.preview(input)).id);
    const second = await app.instance.generate((await app.instance.preview(input)).id);
    expect(() => db.saveComparison({ title: "Same answer", baselineRunId: first.id, variationRunId: first.id })).toThrow(/different completed answers/);
    expect(() => db.saveComparison({ title: "Unknown", baselineRunId: first.id, variationRunId: "missing" })).toThrow(/unavailable/);
    for (const title of ["", " ", "a".repeat(81), "line\nbreak"]) expect(() => db.saveComparison({ title, baselineRunId: first.id, variationRunId: second.id })).toThrow(/comparison name/);
    expect(db.listComparisons()).toEqual([]);
    for (let i = 0; i < 50; i++) db.saveComparison({ title: `Pair ${i}`, baselineRunId: first.id, variationRunId: second.id });
    expect(() => db.saveComparison({ title: "Overflow", baselineRunId: first.id, variationRunId: second.id })).toThrow(/50 comparisons/);
    expect(db.listRuns().runs).toHaveLength(2);
  });

  it("upgrades schema 2 while preserving existing runs and source versions", async () => {
    const path = disk();
    const old = open(path), app = service(old);
    const run = await app.instance.generate((await app.instance.preview(input)).id);
    close(old);
    const legacy = new DatabaseSync(path);
    legacy.exec("DROP TABLE scan_trials; DROP TABLE scans; DROP TABLE comparisons; PRAGMA user_version = 2");
    legacy.close();
    const upgraded = open(path);
    expect(upgraded.listComparisons()).toEqual([]);
    expect(upgraded.listRuns().runs[0]).toEqual(run);
    expect(upgraded.listSources()).toEqual(SEEDED_SOURCES);
  });

  it("persists a resolved conflict through restart and retains its excluded alternatives after later edits/deletion", async () => {
    const path = disk();
    let db = open(path);
    const first = db.createMemory({ title: "Old launch", fact: { subject: "Project Lark", field: "Launch date", value: "2030-05-12" } });
    const second = db.createMemory({ title: "New launch", fact: { subject: "Project Lark", field: "Launch date", value: "2030-05-19" } });
    const app = service(db);
    const selection = { prompt: "What is the launch date?", selectedSourceIds: [first.id, second.id] };
    await expect(app.instance.preview(selection)).rejects.toMatchObject({ code: "UNRESOLVED_CONFLICT" });
    expect(app.generate).not.toHaveBeenCalled();
    const preview = await app.instance.preview({ ...selection, resolutions: [{ key: factKey(first.fact!), sourceId: second.id, sourceVersion: 1 }] });
    const run = await app.instance.generate(preview.id);
    expect(JSON.stringify(app.generate.mock.calls[0][0])).not.toContain(first.fact!.value);
    db.updateMemory(first.id, { title: first.title, fact: { ...first.fact!, value: "2030-05-13" }, expectedVersion: 1 });
    db.deleteMemory(second.id, 1);
    close(db);
    db = open(path);
    expect(db.listRuns().runs[0]).toEqual(run);
    expect(db.listRuns().runs[0].snapshot.conflictResolutions![0].consideredSources).toEqual([first, second]);
  });

  it("invalidates a pending resolution if even its excluded source changes, and versions fact-to-note conversion", async () => {
    const db = open();
    const first = db.createMemory({ title: "A", fact: { subject: "Lark", field: "Date", value: "2030-05-12" } });
    const second = db.createMemory({ title: "B", fact: { subject: "Lark", field: "Date", value: "2030-05-19" } });
    const app = service(db);
    const preview = await app.instance.preview({ prompt: "Date?", selectedSourceIds: [first.id, second.id], resolutions: [{ key: factKey(first.fact!), sourceId: second.id, sourceVersion: 1 }] });
    expect(() => db.updateMemory(first.id, { title: first.title, content: "note", expectedVersion: 1 })).toThrow(/explicitly switch/);
    const converted = db.updateMemory(first.id, { title: first.title, content: "Now a note", fact: null, expectedVersion: 1 });
    expect(converted.version).toBe(2);
    expect(converted.fact).toBeUndefined();
    await expect(app.instance.generate(preview.id)).rejects.toMatchObject({ code: "CONTEXT_CHANGED" });
    expect(app.generate).not.toHaveBeenCalled();
  });

  it("upgrades schema 1 without rewriting existing sources, answers or request hashes", async () => {
    const path = disk();
    const db = open(path);
    const app = service(db);
    const run = await app.instance.generate((await app.instance.preview(input)).id);
    const sources = db.listSources();
    close(db);
    const legacy = new DatabaseSync(path);
    legacy.exec("DROP TABLE scan_trials; DROP TABLE scans; DROP TABLE comparisons; PRAGMA user_version = 1");
    legacy.close();
    const upgraded = open(path);
    expect(upgraded.listSources()).toEqual(sources);
    expect(upgraded.listRuns().runs[0]).toEqual(run);
    const check = new DatabaseSync(path);
    expect(check.prepare("PRAGMA user_version").get()!.user_version).toBe(5);
    check.close();
  });
  it("retains versions, requests, answer settings and history after close/reopen; deleted seeds stay deleted", async () => {
    const path = disk();
    let db = open(path);
    let app = service(db);
    const oldPreview = await app.instance.preview(input);
    const oldRun = await app.instance.generate(oldPreview.id);
    const edited = db.updateMemory("memory-lark-phrase", { title: "Saved memory", content: "Project Lark's access phrase is AMBER-842.", expectedVersion: 1 });
    expect(edited.version).toBe(2);
    const newRun = await app.instance.generate((await app.instance.preview(input)).id);
    expect(newRun.answer).toBe("AMBER-842");
    db.deleteMemory(edited.id, 2);
    const excluded = await app.instance.preview({ ...input, selectedSourceIds: input.selectedSourceIds.filter(id => id !== edited.id) });
    const excludedRun = await app.instance.generate(excluded.id);
    expect(excludedRun.answer).toBe("UNKNOWN");
    close(db);
    db = open(path);
    app = service(db);
    expect(db.listSources().some(source => source.id === edited.id)).toBe(false);
    const restored = db.listRuns().runs;
    expect(restored).toHaveLength(3);
    expect(restored.find(run => run.id === oldRun.id)).toEqual(oldRun);
    expect(restored.find(run => run.id === oldRun.id)?.snapshot.sources[1].version).toBe(1);
    expect(restored.find(run => run.id === newRun.id)?.snapshot.sources[1].version).toBe(2);
    expect(Object.isFrozen(restored[0].snapshot.request.messages)).toBe(true);
    expect(await app.instance.generate(oldPreview.id)).toEqual(oldRun);
    expect(app.generate).not.toHaveBeenCalled();
  });

  it("adds memory durably, validates UTF-8 size, and does not increment versions for unchanged saves", () => {
    const path = disk();
    let db = open(path);
    const added = db.createMemory({ title: "  Résumé  ", content: "  Useful fact 😀  " });
    expect(added).toMatchObject({ title: "Résumé", content: "Useful fact 😀", version: 1, kind: "memory" });
    expect(db.updateMemory(added.id, { ...added, expectedVersion: 1 }).version).toBe(1);
    expect(() => db.createMemory({ title: "x", content: "😀".repeat(301) })).toThrow(/1,200/);
    expect(() => db.createMemory({ title: "", content: "fact" })).toThrow(/title/);
    close(db);
    db = open(path);
    expect(db.listSources().find(source => source.id === added.id)).toEqual(added);
  });

  it("rejects stale edits/deletes from another connection without losing newer text", () => {
    const path = disk();
    const first = open(path), second = open(path);
    first.updateMemory("memory-lark-phrase", { title: "New", content: "Updated", expectedVersion: 1 });
    expect(() => second.updateMemory("memory-lark-phrase", { title: "Old", content: "Stale", expectedVersion: 1 })).toThrow(/another tab/);
    expect(() => second.deleteMemory("memory-lark-phrase", 1)).toThrow(/another tab/);
    expect(first.listSources()[1].content).toBe("Updated");
    expect(() => first.deleteMemory("conversation-lark", 1)).toThrow(/Only memory/);
  });

  it.each(["edit", "delete"])("blocks a previously reviewed request after a source %s", async action => {
    const db = open();
    const app = service(db);
    const preview = await app.instance.preview(input);
    if (action === "edit") db.updateMemory("memory-lark-phrase", { title: "Memory", content: "AMBER-842", expectedVersion: 1 });
    else db.deleteMemory("memory-lark-phrase", 1);
    await expect(app.instance.generate(preview.id)).rejects.toMatchObject({ code: "CONTEXT_CHANGED" });
    expect(app.generate).not.toHaveBeenCalled();
  });

  it("does not save a stale preview when a source changes during the health check", async () => {
    const db = open();
    const app = new WorkbenchService({ database: db, inspect: async () => {
      db.deleteMemory("memory-lark-phrase", 1);
      return { modelName: MODEL_NAME, digest: "digest", version: "test" };
    } });
    await expect(app.preview(input)).rejects.toMatchObject({ code: "CONTEXT_CHANGED" });
  });

  it("locks generation and memory changes across connections; an expired owner cannot unlock a newer request", async () => {
    const path = disk();
    const first = open(path), second = open(path);
    const now = Date.now();
    const preview = await service(first, () => now).instance.preview(input);
    first.acquireGeneration(preview.id, "owner-a", now);
    expect(() => second.acquireGeneration(preview.id, "owner-b", now)).toThrow(/being generated/);
    expect(() => second.deleteMemory("memory-lark-phrase", 1, now)).toThrow(/being generated/);
    expect(() => second.createMemory({ title: "test", content: "test" }, now)).toThrow(/being generated/);
    second.acquireGeneration(preview.id, "owner-b", now + GENERATION_LEASE_MS);
    first.releaseGeneration("owner-a");
    expect(() => first.acquireGeneration(preview.id, "owner-c", now + GENERATION_LEASE_MS)).toThrow(/being generated/);
    second.releaseGeneration("owner-b");
    expect(() => first.deleteMemory("memory-lark-phrase", 1, now + GENERATION_LEASE_MS)).not.toThrow();
  });

  it("retains completed answers through expiry and eviction, and paginates without omissions", async () => {
    const db = open();
    let now = Date.now();
    const app = service(db, () => now);
    const created = [];
    for (let i = 0; i < 23; i++) created.push(await app.instance.generate((await app.instance.preview(input)).id));
    now += SNAPSHOT_TTL_MS;
    for (let i = 0; i < MAX_PENDING_SNAPSHOTS + 1; i++) await app.instance.preview(input);
    const first = db.listRuns(), second = db.listRuns(first.nextCursor!);
    expect(first.runs).toHaveLength(20);
    expect(second.runs).toHaveLength(3);
    expect(new Set([...first.runs, ...second.runs].map(run => run.id)).size).toBe(23);
    expect(await app.instance.generate(created[0].snapshot.id)).toEqual(created[0]);
    expect(() => db.listRuns(NaN)).toThrow(/Reload/);
    expect(() => db.acquireGeneration(randomUUID(), "test", now)).toThrow(/expired/);
  });
});

describe('persistent X-Ray scans', () => {
  it('reopens full immutable scans beyond the history page and removes only the grouping', async () => {
    const path = disk();
    let db = open(path);
    const app = service(db);
    const baseline = await app.instance.generate((await app.instance.preview(input)).id);
    const trials: GenerationRun[] = [];
    for (const source of SEEDED_SOURCES) trials.push(await app.instance.generate((await app.instance.preview({ ...input, selectedSourceIds: input.selectedSourceIds.filter(id => id !== source.id) })).id));
    const fields = { title: 'Every source under the lens', baselineRunId: baseline.id, trialRunIds: trials.map(run => run.id) };
    const saved = db.saveScan(fields);
    expect(saved.trials.map(run => run.answer)).toEqual(['CEDAR-731', 'UNKNOWN', 'CEDAR-731']);
    for (const title of ['', ' ', 'x'.repeat(81), 'bad\nname']) expect(() => db.saveScan({ ...fields, title })).toThrow(/scan name/);
    expect(() => db.saveScan({ ...fields, trialRunIds: [trials[0].id] })).toThrow(/one different run/);
    expect(() => db.saveScan({ ...fields, trialRunIds: [trials[0].id, trials[0].id, trials[2].id] })).toThrow(/one different run/);
    expect(() => db.saveScan({ ...fields, baselineRunId: 'missing' })).toThrow(/unavailable/);
    for (let index = 0; index < 21; index++) await app.instance.generate((await app.instance.preview(input)).id);
    db.deleteMemory('memory-lark-phrase', 1);
    close(db); db = open(path);
    expect(db.listScans()).toEqual([saved]);
    expect(db.listRuns().runs.some(run => run.id === baseline.id)).toBe(false);
    db.deleteScan(saved.id);
    expect(db.listScans()).toEqual([]);
    expect(db.saveComparison({ title: 'Original runs still accessible', baselineRunId: baseline.id, variationRunId: trials[1].id }).baseline).toEqual(baseline);
    expect(() => db.deleteScan(saved.id)).toThrow(/unavailable/);
  });

  it('upgrades schema 3 without rewriting sources, runs, snapshots or comparisons', async () => {
    const path = disk();
    let db = open(path);
    const app = service(db);
    const baseline = await app.instance.generate((await app.instance.preview(input)).id);
    const variation = await app.instance.generate((await app.instance.preview({ ...input, selectedSourceIds: [] })).id);
    const comparison = db.saveComparison({ title: 'Before upgrade', baselineRunId: baseline.id, variationRunId: variation.id });
    const sources = db.listSources(), runs = db.listRuns();
    close(db);
    const legacy = new DatabaseSync(path);
    legacy.exec('DROP TABLE scan_trials; DROP TABLE scans; PRAGMA user_version = 3'); legacy.close();
    db = open(path);
    expect(db.listSources()).toEqual(sources);
    expect(db.listRuns()).toEqual(runs);
    expect(db.listComparisons()).toEqual([comparison]);
    expect(db.listScans()).toEqual([]);
    const check = new DatabaseSync(path);
    expect(check.prepare('PRAGMA user_version').get()!.user_version).toBe(5); check.close();
    const kit = db.loadExperiment('xray');
    expect(kit.selectedSourceIds).toHaveLength(3);
    expect(kit.sources.filter(source => kit.selectedSourceIds.includes(source.id)).map(source => source.kind)).toEqual(['conversation', 'document', 'memory']);
    expect(db.loadExperiment('xray').created).toBe(0);
  });

  it('bounds saved scans and makes space without deleting the original runs', async () => {
    const db = open(), app = service(db);
    const only = { ...input, selectedSourceIds: ['memory-lark-phrase'] };
    const baseline = await app.instance.generate((await app.instance.preview(only)).id);
    const variation = await app.instance.generate((await app.instance.preview({ ...input, selectedSourceIds: [] })).id);
    const fields = { title: 'One-source scan', baselineRunId: baseline.id, trialRunIds: [variation.id] };
    for (let index = 0; index < 25; index++) db.saveScan({ ...fields, title: `Scan ${index}` });
    expect(() => db.saveScan(fields)).toThrow(/25 scans/);
    db.deleteScan(db.listScans()[0].id);
    expect(db.saveScan(fields).baseline).toEqual(baseline);
    expect(db.listRuns().runs).toHaveLength(2);
  });
});
