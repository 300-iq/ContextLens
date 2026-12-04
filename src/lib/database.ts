import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ContextSource } from "./context";
import { WorkbenchError } from "./errors";
import { MAX_ACTIVE_MEMORIES, validateMemory, validateVersion, type MemoryInput } from "./memory";
import { findConflicts } from "./conflicts";
import { SEEDED_SOURCES } from "./seeds";
import { EXPERIMENTS } from "./experiments";
import type { ContextSnapshot, GenerationRun, HistoryPage, SavedComparison, SavedScan } from "./types";
import { validateScanRuns } from './scan';
import { preparePassages, MAX_ACTIVE_DOCUMENTS, MAX_ACTIVE_PASSAGES, type ParsedDocument, type DocumentSummary } from './documents';

export const SNAPSHOT_TTL_MS = 30 * 60 * 1000;
export const MAX_PENDING_SNAPSHOTS = 100;
export const GENERATION_LEASE_MS = 150_000;
const PAGE_SIZE = 20;

function immutable<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(immutable);
    Object.freeze(value);
  }
  return value;
}
function decode<T>(value: unknown): T {
  if (typeof value !== "string") throw new Error("Invalid stored JSON.");
  return immutable(JSON.parse(value) as T);
}

/** Short synchronous transactions only. Model inference never holds a SQL transaction. */
export class ContextDatabase {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(resolve(path)), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    try {
      this.db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
      this.transaction(() => {
        const version = Number(this.db.prepare("PRAGMA user_version").get()!.user_version);
        if (version > 5) throw new Error("This database needs a newer ContextLens version.");
        if (version === 0) {
          this.db.exec(`
            CREATE TABLE sources (
              id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('conversation','memory','document')),
              current_version INTEGER NOT NULL CHECK(current_version > 0), deleted_at INTEGER,
              ordinal INTEGER NOT NULL UNIQUE
            ) STRICT;
            CREATE TABLE source_versions (
              source_id TEXT NOT NULL REFERENCES sources(id), version INTEGER NOT NULL,
              source_json TEXT NOT NULL CHECK(json_valid(source_json)), created_at INTEGER NOT NULL,
              PRIMARY KEY(source_id, version)
            ) STRICT;
            CREATE TABLE snapshots (
              id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
              snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json))
            ) STRICT;
            CREATE TABLE runs (
              sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
              snapshot_id TEXT NOT NULL UNIQUE REFERENCES snapshots(id),
              run_json TEXT NOT NULL CHECK(json_valid(run_json))
            ) STRICT;
            CREATE TABLE generation_lock (
              singleton INTEGER PRIMARY KEY CHECK(singleton = 1), owner TEXT, snapshot_id TEXT, expires_at INTEGER NOT NULL
            ) STRICT;
            INSERT INTO generation_lock VALUES (1, NULL, NULL, 0);
            PRAGMA user_version = 1;
          `);
          // Seed once per database, including when a user later deletes every memory.
          SEEDED_SOURCES.forEach((source, index) => this.insertSource(source, index + 1, Date.now()));
        }
        // v2 adds optional facts and resolution records to versioned JSON. No old
        // source text, snapshot, or answer is rewritten. Older apps refuse v2.
        if (version < 2) this.db.exec("PRAGMA user_version = 2");
        if (version < 3) this.db.exec(`
          CREATE TABLE IF NOT EXISTS comparisons (
            id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL,
            baseline_run_id TEXT NOT NULL REFERENCES runs(id),
            variation_run_id TEXT NOT NULL REFERENCES runs(id),
            CHECK(baseline_run_id <> variation_run_id)
          ) STRICT;
          PRAGMA user_version = 3;
        `);
        if (version < 4) this.db.exec(`
          CREATE TABLE IF NOT EXISTS scans (
            id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL,
            baseline_run_id TEXT NOT NULL REFERENCES runs(id)
          ) STRICT;
          CREATE TABLE IF NOT EXISTS scan_trials (
            scan_id TEXT NOT NULL REFERENCES scans(id), ordinal INTEGER NOT NULL,
            run_id TEXT NOT NULL REFERENCES runs(id),
            PRIMARY KEY(scan_id, ordinal), UNIQUE(scan_id, run_id)
          ) STRICT;
          PRAGMA user_version = 4;
        `);
        if (version < 5) this.db.exec(`
          CREATE TABLE IF NOT EXISTS documents (
            id TEXT PRIMARY KEY, sha256 TEXT NOT NULL, deleted_at INTEGER,
            document_json TEXT NOT NULL CHECK(json_valid(document_json))
          ) STRICT;
          CREATE UNIQUE INDEX IF NOT EXISTS document_active_hash ON documents(sha256) WHERE deleted_at IS NULL;
          CREATE TABLE IF NOT EXISTS document_passages (
            document_id TEXT NOT NULL REFERENCES documents(id), source_id TEXT NOT NULL UNIQUE REFERENCES sources(id),
            ordinal INTEGER NOT NULL, PRIMARY KEY(document_id, ordinal)
          ) STRICT;
          PRAGMA user_version = 5;
        `);
      });
    } catch (error) { this.db.close(); throw error; }
  }

  close() { this.db.close(); }

  private transaction<T>(action: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const result = action(); this.db.exec("COMMIT"); return result; }
    catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  listSources(): readonly ContextSource[] {
    return Object.freeze(this.db.prepare(`
      SELECT v.source_json FROM sources s JOIN source_versions v
      ON s.id = v.source_id AND s.current_version = v.version
      WHERE s.deleted_at IS NULL ORDER BY s.ordinal
    `).all().map(row => decode<ContextSource>(row.source_json)));
  }

  private insertSource(source: ContextSource, ordinal: number, now: number) {
    this.db.prepare("INSERT INTO sources VALUES (?, ?, ?, NULL, ?)").run(source.id, source.kind, source.version, ordinal);
    this.db.prepare("INSERT INTO source_versions VALUES (?, ?, ?, ?)").run(source.id, source.version, JSON.stringify(source), now);
  }

  createMemory(input: MemoryInput, now = Date.now()): ContextSource {
    const fields = validateMemory(input);
    return this.transaction(() => {
      this.assertIdle(now);
      const count = Number(this.db.prepare("SELECT count(*) AS count FROM sources WHERE kind = 'memory' AND deleted_at IS NULL").get()!.count);
      if (count >= MAX_ACTIVE_MEMORIES) throw new WorkbenchError("MEMORY_LIMIT", "You can keep up to 50 active memories. Delete an unused memory before adding another.", 400);
      const source: ContextSource = immutable({
        id: randomUUID(), version: 1, kind: "memory", ...fields,
        provenance: { origin: "Added by you", location: "Memory · manual note" },
      });
      const ordinal = Number(this.db.prepare("SELECT coalesce(max(ordinal), 0) + 1 AS ordinal FROM sources").get()!.ordinal);
      this.insertSource(source, ordinal, now);
      return source;
    });
  }

  listDocuments(): readonly DocumentSummary[] {
    return immutable(this.db.prepare('SELECT document_json FROM documents WHERE deleted_at IS NULL ORDER BY rowid DESC').all().map(row => decode<DocumentSummary>(row.document_json)));
  }

  getDocument(id: string): { document: DocumentSummary; passages: readonly ContextSource[] } {
    const row = this.db.prepare('SELECT document_json FROM documents WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!row) throw new WorkbenchError('DOCUMENT_NOT_FOUND', 'This document was removed. Refresh the library.', 404);
    const passages = this.db.prepare(`SELECT v.source_json FROM document_passages p JOIN sources s ON s.id = p.source_id
      JOIN source_versions v ON v.source_id = s.id AND v.version = s.current_version
      WHERE p.document_id = ? AND s.deleted_at IS NULL ORDER BY p.ordinal`).all(id).map(row => decode<ContextSource>(row.source_json));
    return immutable({ document: decode<DocumentSummary>(row.document_json), passages });
  }

  createDocument(input: ParsedDocument, now = Date.now()) {
    const chunks = preparePassages(input);
    return this.transaction(() => {
      this.assertIdle(now);
      const duplicate = this.db.prepare('SELECT id FROM documents WHERE sha256 = ? AND deleted_at IS NULL').get(input.sha256);
      if (duplicate) return { ...this.getDocument(String(duplicate.id)), duplicate: true };
      if (this.listDocuments().length >= MAX_ACTIVE_DOCUMENTS) throw new WorkbenchError('DOCUMENT_LIMIT', 'Your library can hold 20 documents. Remove a document before uploading another.', 400);
      const count = Number(this.db.prepare('SELECT count(*) AS count FROM document_passages p JOIN documents d ON d.id = p.document_id WHERE d.deleted_at IS NULL').get()!.count);
      if (count + chunks.length > MAX_ACTIVE_PASSAGES) throw new WorkbenchError('PASSAGE_LIMIT', 'Your library is full. Remove a document before importing more passages.', 400);
      const document: DocumentSummary = immutable({ id: randomUUID(), filename: input.filename, format: input.format, byteCount: input.byteCount, sha256: input.sha256,
        pageCount: input.pages.length, passageCount: chunks.length, emptyPages: input.pages.filter(page => !page.trim()).length, createdAt: new Date(now).toISOString() });
      this.db.prepare('INSERT INTO documents VALUES (?, ?, NULL, ?)').run(document.id, document.sha256, JSON.stringify(document));
      let ordinal = Number(this.db.prepare('SELECT coalesce(max(ordinal), 0) AS ordinal FROM sources').get()!.ordinal);
      const passages = chunks.map((chunk, index) => {
        const source: ContextSource = immutable({ id: randomUUID(), version: 1, kind: 'document',
          title: `${Array.from(input.filename).slice(0, 48).join('')} · ${input.format === 'pdf' ? `p.${chunk.page} · ` : ''}§${index + 1}`,
          content: chunk.content, document: { id: document.id, page: chunk.page, passage: index + 1 },
          provenance: { origin: input.filename, location: input.format === 'pdf' ? `Page ${chunk.page} · passage ${index + 1}` : `Passage ${index + 1}` } });
        this.insertSource(source, ++ordinal, now);
        this.db.prepare('INSERT INTO document_passages VALUES (?, ?, ?)').run(document.id, source.id, index + 1);
        return source;
      });
      return immutable({ document, passages, duplicate: false });
    });
  }

  deleteDocument(id: string, now = Date.now()) {
    return this.transaction(() => {
      this.assertIdle(now);
      const { passages } = this.getDocument(id);
      this.db.prepare('UPDATE sources SET deleted_at = ? WHERE id IN (SELECT source_id FROM document_passages WHERE document_id = ?)').run(now, id);
      this.db.prepare('UPDATE documents SET deleted_at = ? WHERE id = ?').run(now, id);
      return { deleted: true, sourceIds: passages.map(source => source.id) };
    });
  }

  loadExperiment(id: unknown, now = Date.now()) {
    if (id !== 'memory' && id !== 'conflict' && id !== 'xray') throw new WorkbenchError('INVALID_EXPERIMENT', 'Choose an available experiment.', 400);
    const experiment = EXPERIMENTS[id];
    const fields = experiment.memories.map(memory => validateMemory(memory));
    return this.transaction(() => {
      this.assertIdle(now);
      const existing = this.listSources();
      const matches = fields.map(field => existing.find(source => source.kind === 'memory' && source.title === field.title && source.content === field.content && JSON.stringify(source.fact ?? null) === JSON.stringify(field.fact ?? null)));
      const missing = matches.filter(source => !source).length;
      if (existing.filter(source => source.kind === 'memory').length + missing > MAX_ACTIVE_MEMORIES) throw new WorkbenchError('MEMORY_LIMIT', 'There is not enough room for this experiment. Delete an unused memory first.', 400);
      let ordinal = Number(this.db.prepare('SELECT coalesce(max(ordinal), 0) AS ordinal FROM sources').get()!.ordinal);
      const selected = fields.map((field, index) => {
        if (matches[index]) return matches[index]!;
        const source: ContextSource = immutable({ id: randomUUID(), version: 1, kind: 'memory', ...field,
          provenance: { origin: 'Fictional demo scenario', location: `Experiment · ${experiment.title}` } });
        this.insertSource(source, ++ordinal, now);
        return source;
      });
      return { sources: this.listSources(), selectedSourceIds: [...(id === 'xray' ? existing.filter(source => source.kind !== 'memory' && !source.document).map(source => source.id) : []), ...selected.map(source => source.id)], prompt: experiment.prompt, created: missing };
    });
  }

  updateMemory(id: string, input: MemoryInput & { expectedVersion: unknown }, now = Date.now()): ContextSource {
    const fields = validateMemory(input);
    const expectedVersion = validateVersion(input.expectedVersion);
    return this.transaction(() => {
      this.assertIdle(now);
      const old = this.editableMemory(id, expectedVersion);
      if (old.fact && input.fact === undefined) throw new WorkbenchError("INVALID_FACT", "Submit the updated fact, or explicitly switch it to a free-text note.", 400);
      if (fields.title === old.title && fields.content === old.content && JSON.stringify(fields.fact ?? null) === JSON.stringify(old.fact ?? null)) return old;
      const source: ContextSource = immutable({ ...old, ...fields, version: old.version + 1,
        provenance: { origin: "Edited by you", location: "Memory · manual note" } });
      this.db.prepare("INSERT INTO source_versions VALUES (?, ?, ?, ?)").run(id, source.version, JSON.stringify(source), now);
      this.db.prepare("UPDATE sources SET current_version = ? WHERE id = ?").run(source.version, id);
      return source;
    });
  }

  deleteMemory(id: string, expected: unknown, now = Date.now()) {
    const expectedVersion = validateVersion(expected);
    this.transaction(() => {
      this.assertIdle(now);
      this.editableMemory(id, expectedVersion);
      // Keep all versions so historical requests remain auditable.
      this.db.prepare("UPDATE sources SET deleted_at = ? WHERE id = ?").run(now, id);
    });
  }

  private editableMemory(id: string, expectedVersion: number): ContextSource {
    const source = this.listSources().find(source => source.id === id);
    if (!source) throw new WorkbenchError("SOURCE_NOT_FOUND", "This memory was deleted or is unavailable. Reload the sources.", 404);
    if (source.kind !== "memory") throw new WorkbenchError("READ_ONLY_SOURCE", "Only memory cards can be edited in this milestone.", 400);
    if (source.version !== expectedVersion) throw new WorkbenchError("VERSION_CONFLICT", "This memory changed in another tab. Reload the sources and review the latest version before saving.", 409);
    return source;
  }

  private assertCurrent(snapshot: ContextSnapshot) {
    const current = new Map(this.listSources().map(source => [source.id, source.version]));
    const reviewed = [...snapshot.sources, ...(snapshot.conflictResolutions ?? []).flatMap(resolution => resolution.consideredSources)];
    if (reviewed.some(source => current.get(source.id) !== source.version)) {
      throw new WorkbenchError("CONTEXT_CHANGED", "A selected source was edited or deleted. Reload the sources and preview the request again.", 409);
    }
  }

  saveSnapshot(snapshot: ContextSnapshot, now: number) {
    this.transaction(() => {
      this.assertCurrent(snapshot);
      if (findConflicts(snapshot.sources).length) throw new WorkbenchError("UNRESOLVED_CONFLICT", "This saved request contains conflicting facts. Resolve them and preview again.", 409);
      // Only unused previews are expired/evicted. Completed answers keep their snapshots.
      this.db.prepare(`DELETE FROM snapshots WHERE expires_at <= ?
        AND id NOT IN (SELECT snapshot_id FROM runs)
        AND id NOT IN (SELECT snapshot_id FROM generation_lock WHERE expires_at > ? AND snapshot_id IS NOT NULL)`
      ).run(now, now);
      this.db.prepare(`DELETE FROM snapshots WHERE id IN (
        SELECT id FROM snapshots WHERE id NOT IN (SELECT snapshot_id FROM runs)
        AND id NOT IN (SELECT snapshot_id FROM generation_lock WHERE expires_at > ? AND snapshot_id IS NOT NULL)
        ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?)`
      ).run(now, MAX_PENDING_SNAPSHOTS - 1);
      this.db.prepare("INSERT INTO snapshots VALUES (?, ?, ?, ?)").run(snapshot.id, now, now + SNAPSHOT_TTL_MS, JSON.stringify(snapshot));
    });
  }

  acquireGeneration(snapshotId: string, owner: string, now: number): { run: GenerationRun } | { snapshot: ContextSnapshot } {
    return this.transaction(() => {
      const cached = this.getRunForSnapshot(snapshotId);
      if (cached) return { run: cached };
      this.assertIdle(now);
      const row = this.db.prepare("SELECT snapshot_json, expires_at FROM snapshots WHERE id = ?").get(snapshotId);
      if (!row || Number(row.expires_at) <= now) throw new WorkbenchError("SNAPSHOT_EXPIRED", "This preview has expired. Preview the request again.", 410);
      const snapshot = decode<ContextSnapshot>(row.snapshot_json);
      const hash = createHash("sha256").update(JSON.stringify(snapshot.request)).digest("hex");
      if (snapshot.requestHash !== hash) throw new WorkbenchError("SNAPSHOT_INVALID", "This saved preview failed its integrity check. Create a new preview.", 409);
      this.assertCurrent(snapshot);
      if (findConflicts(snapshot.sources).length) throw new WorkbenchError("UNRESOLVED_CONFLICT", "This saved request contains conflicting facts. Resolve them and preview again.", 409);
      this.db.prepare("UPDATE generation_lock SET owner = ?, snapshot_id = ?, expires_at = ? WHERE singleton = 1").run(owner, snapshotId, now + GENERATION_LEASE_MS);
      return { snapshot };
    });
  }

  private assertIdle(now: number) {
    const lock = this.db.prepare("SELECT owner, expires_at FROM generation_lock WHERE singleton = 1").get()!;
    if (lock.owner && Number(lock.expires_at) > now) throw new WorkbenchError("BUSY", "An answer is being generated on this Mac. Wait for it to finish, then try again. After an interrupted restart, this can take up to 150 seconds.", 409);
  }

  releaseGeneration(owner: string) {
    this.db.prepare("UPDATE generation_lock SET owner = NULL, snapshot_id = NULL, expires_at = 0 WHERE owner = ?").run(owner);
  }

  saveRun(run: Omit<GenerationRun, "sequence">, owner: string, now: number): GenerationRun {
    return this.transaction(() => {
      const lock = this.db.prepare("SELECT owner, expires_at FROM generation_lock WHERE singleton = 1").get()!;
      if (lock.owner !== owner || Number(lock.expires_at) <= now) throw new WorkbenchError("GENERATION_EXPIRED", "This generation no longer owns the request. Create a new preview and try again.", 409);
      const result = this.db.prepare("INSERT INTO runs(id, snapshot_id, run_json) VALUES (?, ?, ?)").run(run.id, run.snapshot.id, JSON.stringify(run));
      this.releaseGeneration(owner);
      return immutable({ ...run, sequence: Number(result.lastInsertRowid) });
    });
  }

  private getRunForSnapshot(snapshotId: string): GenerationRun | undefined {
    const row = this.db.prepare("SELECT sequence, run_json FROM runs WHERE snapshot_id = ?").get(snapshotId);
    return row ? immutable({ ...decode<Omit<GenerationRun, "sequence">>(row.run_json), sequence: Number(row.sequence) }) : undefined;
  }

  listRuns(before?: number): HistoryPage {
    if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) throw new WorkbenchError("INVALID_CURSOR", "Reload the answer history.", 400);
    const rows = this.db.prepare("SELECT sequence, run_json FROM runs WHERE sequence < ? ORDER BY sequence DESC LIMIT ?").all(before ?? Number.MAX_SAFE_INTEGER, PAGE_SIZE + 1);
    const page = rows.slice(0, PAGE_SIZE);
    return immutable({
      runs: page.map(row => ({ ...decode<Omit<GenerationRun, "sequence">>(row.run_json), sequence: Number(row.sequence) })),
      nextCursor: rows.length > PAGE_SIZE ? Number(page.at(-1)!.sequence) : null,
    });
  }

  private getRun(id: string): GenerationRun {
    const row = this.db.prepare("SELECT sequence, run_json FROM runs WHERE id = ?").get(id);
    if (!row) throw new WorkbenchError("RUN_NOT_FOUND", "One of these answers is unavailable. Refresh the history and try again.", 404);
    return immutable({ ...decode<Omit<GenerationRun, "sequence">>(row.run_json), sequence: Number(row.sequence) });
  }

  listComparisons(): readonly SavedComparison[] {
    return immutable(this.db.prepare("SELECT * FROM comparisons ORDER BY created_at DESC, rowid DESC").all().map(row => ({
      id: String(row.id), title: String(row.title), createdAt: String(row.created_at),
      baseline: this.getRun(String(row.baseline_run_id)), variation: this.getRun(String(row.variation_run_id)),
    })));
  }

  saveComparison(input: { title: unknown; baselineRunId: unknown; variationRunId: unknown }, now = Date.now()): SavedComparison {
    if (typeof input.title !== "string" || !input.title.trim() || Array.from(input.title.trim()).length > 80 || /[\u0000-\u001f\u007f]/u.test(input.title)) throw new WorkbenchError("INVALID_COMPARISON", "Enter a comparison name of 1–80 characters.", 400);
    if (typeof input.baselineRunId !== "string" || typeof input.variationRunId !== "string" || !input.baselineRunId || !input.variationRunId || input.baselineRunId.length > 100 || input.variationRunId.length > 100 || input.baselineRunId === input.variationRunId) throw new WorkbenchError("INVALID_COMPARISON", "Choose two different completed answers to compare.", 400);
    const { baselineRunId, variationRunId } = input;
    return this.transaction(() => {
      const baseline = this.getRun(baselineRunId), variation = this.getRun(variationRunId);
      const count = Number(this.db.prepare("SELECT count(*) AS count FROM comparisons").get()!.count);
      if (count >= 50) throw new WorkbenchError("COMPARISON_LIMIT", "You can save up to 50 comparisons. Remove an unused comparison before saving another.", 400);
      const comparison = { id: randomUUID(), title: (input.title as string).trim(), createdAt: new Date(now).toISOString(), baseline, variation };
      this.db.prepare("INSERT INTO comparisons VALUES (?, ?, ?, ?, ?)").run(comparison.id, comparison.title, comparison.createdAt, baselineRunId, variationRunId);
      return immutable(comparison);
    });
  }

  deleteComparison(id: string) {
    const result = this.db.prepare("DELETE FROM comparisons WHERE id = ?").run(id);
    if (!result.changes) throw new WorkbenchError("COMPARISON_NOT_FOUND", "This comparison was already removed. Refresh the saved comparisons.", 404);
  }

  listScans(): readonly SavedScan[] {
    return immutable(this.db.prepare('SELECT * FROM scans ORDER BY created_at DESC, rowid DESC').all().map(row => ({
      id: String(row.id), title: String(row.title), createdAt: String(row.created_at), baseline: this.getRun(String(row.baseline_run_id)),
      trials: this.db.prepare('SELECT run_id FROM scan_trials WHERE scan_id = ? ORDER BY ordinal').all(String(row.id)).map(trial => this.getRun(String(trial.run_id))),
    })));
  }

  saveScan(input: { title: unknown; baselineRunId: unknown; trialRunIds: unknown }, now = Date.now()): SavedScan {
    if (typeof input.title !== 'string' || !input.title.trim() || Array.from(input.title.trim()).length > 80 || /[\u0000-\u001f\u007f]/u.test(input.title)) throw new WorkbenchError('INVALID_SCAN', 'Enter a scan name of 1–80 characters.', 400);
    if (typeof input.baselineRunId !== 'string' || !input.baselineRunId || input.baselineRunId.length > 100 || !Array.isArray(input.trialRunIds) || input.trialRunIds.length < 1 || input.trialRunIds.length > 6 || input.trialRunIds.some(id => typeof id !== 'string' || !id || id.length > 100)) throw new WorkbenchError('INVALID_SCAN', 'Choose a baseline and completed source-removal trials.', 400);
    const title = input.title.trim(), baselineId = input.baselineRunId, trialIds = input.trialRunIds as string[];
    return this.transaction(() => {
      const baseline = this.getRun(baselineId), trials = trialIds.map(id => this.getRun(id));
      validateScanRuns(baseline, trials);
      if (Number(this.db.prepare('SELECT count(*) AS count FROM scans').get()!.count) >= 25) throw new WorkbenchError('SCAN_LIMIT', 'The library contains 25 scans. Remove an unused saved scan before saving another. Original answers are retained.', 400);
      const scan = { id: randomUUID(), title, createdAt: new Date(now).toISOString(), baseline, trials };
      this.db.prepare('INSERT INTO scans VALUES (?, ?, ?, ?)').run(scan.id, title, scan.createdAt, baselineId);
      trials.forEach((run, index) => this.db.prepare('INSERT INTO scan_trials VALUES (?, ?, ?)').run(scan.id, index, run.id));
      return immutable(scan);
    });
  }

  deleteScan(id: string) {
    this.transaction(() => {
      this.db.prepare('DELETE FROM scan_trials WHERE scan_id = ?').run(id);
      const result = this.db.prepare('DELETE FROM scans WHERE id = ?').run(id);
      if (!result.changes) throw new WorkbenchError('SCAN_NOT_FOUND', 'This saved scan is unavailable. Reload the scan library.', 404);
    });
  }
}

// Lazy initialization keeps builds and tests from creating the user's database.
const state = globalThis as typeof globalThis & { contextLensDatabase?: ContextDatabase };
export function getDatabase(): ContextDatabase {
  return state.contextLensDatabase ??= new ContextDatabase(process.env.CONTEXTLENS_DB_PATH || resolve(process.cwd(), ".contextlens/contextlens.sqlite"));
}
