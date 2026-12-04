import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { ContextDatabase } from './database';
import { WorkbenchService } from './workbench-service';
import { SEEDED_SOURCES } from './seeds';
import type { ParsedDocument } from './documents';

const opened = new Set<ContextDatabase>(), directories: string[] = [];
afterEach(() => { for (const db of opened) db.close(); opened.clear(); for (const path of directories.splice(0)) rmSync(path, { force: true, recursive: true }); });
function open(path = ':memory:') { const db = new ContextDatabase(path); opened.add(db); return db; }
function close(db: ContextDatabase) { db.close(); opened.delete(db); }
function file(text = "Project Lark's access phrase is CEDAR-731.", filename = 'brief.txt'): ParsedDocument { return { filename, format: 'txt', byteCount: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex'), pages: [text] }; }
function app(db: ContextDatabase) { return new WorkbenchService({ database: db, inspect: async () => ({ modelName: 'gemma3:4b', digest: 'digest', version: 'test' }), generate: async () => ({ answer: 'CEDAR-731', doneReason: 'stop', metrics: { promptTokens: 100, outputTokens: 5, totalDurationNs: 1, loadDurationNs: 1, promptEvalDurationNs: 1, evalDurationNs: 1 } }) }); }

describe('persistent uploaded documents', () => {
  it('deduplicates files and preserves passage IDs through restart, while removal invalidates pending requests and retains old answers', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'contextlens-document-db-')); directories.push(directory);
    const path = join(directory, 'data.sqlite');
    let db = open(path);
    const imported = db.createDocument(file());
    expect(imported.duplicate).toBe(false);
    expect(imported.passages[0].document).toEqual({ id: imported.document.id, page: 1, passage: 1 });
    expect(db.createDocument(file()).passages).toEqual(imported.passages);
    expect(db.listDocuments()).toHaveLength(1);
    const service = app(db);
    const input = { prompt: 'What is the access phrase?', selectedSourceIds: imported.passages.map(source => source.id) };
    const run = await service.generate((await service.preview(input)).id);
    const pending = await service.preview(input);
    close(db); db = open(path);
    expect(db.getDocument(imported.document.id).passages).toEqual(imported.passages);
    expect(db.listDocuments()).toEqual([imported.document]);
    db.deleteDocument(imported.document.id);
    expect(db.listDocuments()).toEqual([]);
    expect(db.listSources()).toEqual(SEEDED_SOURCES);
    await expect(app(db).generate(pending.id)).rejects.toMatchObject({ code: 'CONTEXT_CHANGED' });
    expect(db.listRuns().runs[0]).toEqual(run);
    const reimported = db.createDocument(file());
    expect(reimported.document.id).not.toBe(imported.document.id);
    expect(reimported.passages[0].id).not.toBe(imported.passages[0].id);
    expect(() => db.getDocument(imported.document.id)).toThrow(/removed/);
  });
  it('keeps imported passages out of fictional demos and rejects document mutation during generation', async () => {
    const db = open(), imported = db.createDocument(file());
    const demo = db.loadExperiment('xray');
    expect(demo.selectedSourceIds.every(id => !db.listSources().find(source => source.id === id)?.document)).toBe(true);
    const preview = await app(db).preview({ prompt: 'Phrase?', selectedSourceIds: [imported.passages[0].id] });
    db.acquireGeneration(preview.id, 'owner', Date.now());
    expect(() => db.deleteDocument(imported.document.id)).toThrow(/being generated/);
    expect(() => db.createDocument(file('Another document'))).toThrow(/being generated/);
    expect(db.listDocuments()).toHaveLength(1);
    db.releaseGeneration('owner');
    expect(() => db.updateMemory(imported.passages[0].id, { title: 'Edit', content: 'Changed', expectedVersion: 1 })).toThrow(/Only memory/);
  });
  it('enforces library limits atomically and allows duplicate imports at capacity', () => {
    const db = open();
    for (let index = 0; index < 20; index++) db.createDocument(file(`Unique document ${index}`, `brief-${index}.txt`));
    expect(db.createDocument(file('Unique document 0', 'brief-0.txt')).duplicate).toBe(true);
    const before = db.listSources();
    expect(() => db.createDocument(file('Overflow'))).toThrow(/20 documents/);
    expect(db.listSources()).toEqual(before);
    const large = open();
    for (let index = 0; index < 4; index++) large.createDocument(file(`${index} ` + 'word '.repeat(19_000), `${index}.txt`));
    const count = large.listSources().length;
    expect(() => large.createDocument(file('5 ' + 'word '.repeat(19_000)))).toThrow(/library is full/);
    expect(large.listSources()).toHaveLength(count);
    expect(large.listDocuments()).toHaveLength(4);
  });
  it('upgrades schema 4 without changing sources or completed answer records', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'contextlens-document-migration-')); directories.push(directory);
    const path = join(directory, 'data.sqlite'), old = open(path);
    const run = await app(old).generate((await app(old).preview({ prompt: 'Phrase?', selectedSourceIds: SEEDED_SOURCES.map(source => source.id) })).id);
    close(old);
    const legacy = new DatabaseSync(path);
    legacy.exec('DROP TABLE document_passages; DROP TABLE documents; PRAGMA user_version = 4'); legacy.close();
    const updated = open(path);
    expect(updated.listDocuments()).toEqual([]);
    expect(updated.listSources()).toEqual(SEEDED_SOURCES);
    expect(updated.listRuns().runs[0]).toEqual(run);
  });
});
