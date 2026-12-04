import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

// Real API + Ollama + actual process restarts, always using a disposable database.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temporary = await mkdtemp(join(tmpdir(), 'contextlens-restart-test-'));
const socket = createServer();
await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const endpoint = `http://127.0.0.1:${port}`;
let child;
let logs = '';

async function start() {
  logs = '';
  child = spawn(process.execPath, [join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', String(port)], {
    cwd: root, env: { ...process.env, CONTEXTLENS_DB_PATH: join(temporary, 'test.sqlite'), NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const capture = chunk => { logs = (logs + chunk.toString()).slice(-8000); };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`App failed to start:\n${logs}`);
    try { const result = await fetch(`${endpoint}/api/sources`, { signal: AbortSignal.timeout(1000) }); if (result.ok) return; } catch { /* still starting */ }
    await delay(100);
  }
  throw new Error(`App startup timed out:\n${logs}`);
}

async function stop() {
  if (!child || child.exitCode !== null) return;
  const current = child;
  const exited = new Promise(resolve => current.once('exit', resolve));
  current.kill('SIGTERM');
  const timeout = setTimeout(() => current.kill('SIGKILL'), 5000);
  try { await exited; } finally { clearTimeout(timeout); child = undefined; }
}

async function api(path, method = 'GET', data, status = 200) {
  const response = await fetch(`${endpoint}${path}`, {
    method, headers: { 'Content-Type': 'application/json', Origin: endpoint },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }), signal: AbortSignal.timeout(130_000),
  });
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  return body;
}

const prompt = "What is Project Lark's access phrase?";
async function preview(ids) { return (await api('/api/preview', 'POST', { prompt, selectedSourceIds: ids })).snapshot; }
async function generate(snapshot, expected) {
  const { run } = await api('/api/generate', 'POST', { snapshotId: snapshot.id });
  assert.equal(run.answer.trim(), expected);
  assert.deepEqual(run.snapshot.request, snapshot.request);
  assert.equal(run.snapshot.requestHash, createHash('sha256').update(JSON.stringify(snapshot.request)).digest('hex'));
  return run;
}

try {
  await start();
  assert.equal((await api('/api/health')).status, 'ready', 'Start Ollama with gemma3:4b installed before running this live check.');
  const initial = (await api('/api/sources')).sources;
  const ids = initial.map(source => source.id);
  const first = await generate(await preview(ids), 'CEDAR-731');
  console.log('PASS included memory → CEDAR-731; exact request hash verified');
  const memory = initial.find(source => source.kind === 'memory');
  const fields = { title: memory.title, content: "Project Lark's access phrase is AMBER-842.", expectedVersion: 1 };
  const edited = (await api(`/api/sources/${memory.id}`, 'PATCH', fields)).source;
  assert.equal(edited.version, 2);
  assert.equal((await api(`/api/sources/${memory.id}`, 'PATCH', fields, 409)).error.code, 'VERSION_CONFLICT');
  const second = await generate(await preview(ids), 'AMBER-842');
  const comparison = (await api('/api/comparisons', 'POST', { title: 'Memory revision experiment', baselineRunId: first.id, variationRunId: second.id }, 201)).comparison;
  assert.equal(comparison.baseline.answer, 'CEDAR-731');
  assert.equal(comparison.variation.answer, 'AMBER-842');
  await api('/api/comparisons', 'POST', { title: 'Invalid pair', baselineRunId: first.id, variationRunId: first.id }, 400);
  console.log('PASS edited memory v2 → AMBER-842; stale edit rejected');
  const added = (await api('/api/sources', 'POST', { title: 'Owner note', content: "Project Lark's owner is Robin." }, 201)).source;
  await stop();
  await start();
  const reopened = (await api('/api/sources')).sources;
  assert.equal(reopened.find(source => source.id === memory.id).version, 2);
  assert.ok(reopened.some(source => source.id === added.id));
  const history = (await api('/api/history')).runs;
  assert.deepEqual(history.find(run => run.id === first.id), first);
  assert.deepEqual(history.find(run => run.id === second.id), second);
  assert.deepEqual((await api('/api/comparisons')).comparisons[0], comparison);
  console.log('PASS saved comparison reopened with both original answers after an actual process restart');
  assert.deepEqual((await api('/api/generate', 'POST', { snapshotId: first.snapshot.id })).run, first);
  console.log('PASS actual process restart preserved sources, both answers, model settings, and immutable snapshots');
  await generate(await preview(ids.filter(id => id !== memory.id)), 'UNKNOWN');
  console.log('PASS excluded memory → UNKNOWN');
  const stale = await preview(ids);
  await api(`/api/sources/${memory.id}`, 'DELETE', { expectedVersion: 2 });
  assert.equal((await api('/api/generate', 'POST', { snapshotId: stale.id }, 409)).error.code, 'CONTEXT_CHANGED');
  await stop();
  await start();
  assert.equal((await api('/api/sources')).sources.some(source => source.id === memory.id), false);
  assert.deepEqual((await api('/api/history')).runs.find(run => run.id === first.id), first);
  console.log('PASS deleted memory stayed deleted after restart; historical v1 text remained intact');
  const earlier = (await api('/api/sources', 'POST', { title: 'Earlier launch', fact: { subject: 'Project Lark', field: 'Launch date', value: '2030-05-12' } }, 201)).source;
  const later = (await api('/api/sources', 'POST', { title: 'Revised launch', fact: { subject: 'Project Lark', field: 'Launch date', value: '2030-05-19' } }, 201)).source;
  const conflictedRequest = { prompt: "What is Project Lark's launch date?", selectedSourceIds: [earlier.id, later.id] };
  assert.equal((await api('/api/preview', 'POST', conflictedRequest, 409)).error.code, 'UNRESOLVED_CONFLICT');
  const resolutions = [{ key: JSON.stringify(['project lark', 'launch date']), sourceId: later.id, sourceVersion: 1 }];
  const resolvedPreview = (await api('/api/preview', 'POST', { ...conflictedRequest, resolutions })).snapshot;
  assert.equal(JSON.stringify(resolvedPreview.request).includes('2030-05-12'), false);
  const resolvedRun = await generate(resolvedPreview, '2030-05-19');
  assert.equal(resolvedRun.snapshot.conflictResolutions[0].consideredSources.length, 2);
  console.log('PASS unresolved facts blocked; chosen launch date → 2030-05-19; alternative absent from API payload');
  const pendingResolution = (await api('/api/preview', 'POST', { ...conflictedRequest, resolutions })).snapshot;
  await api(`/api/sources/${earlier.id}`, 'PATCH', { title: earlier.title, fact: { ...earlier.fact, value: '2030-05-13' }, expectedVersion: 1 });
  assert.equal((await api('/api/generate', 'POST', { snapshotId: pendingResolution.id }, 409)).error.code, 'CONTEXT_CHANGED');
  await stop();
  await start();
  assert.deepEqual((await api('/api/history')).runs.find(run => run.id === resolvedRun.id), resolvedRun);
  assert.deepEqual((await api('/api/comparisons')).comparisons[0], comparison);
  await api('/api/comparisons', 'DELETE', { id: comparison.id });
  assert.deepEqual((await api('/api/comparisons')).comparisons, []);
  assert.deepEqual((await api('/api/history')).runs.find(run => run.id === first.id), first);
  console.log('PASS removing a saved comparison preserved the original answer history');
  console.log('PASS decision and original alternatives survived restart; changing an alternative invalidated a pending resolution');
  const upload = new FormData();
  upload.append('file', new File(["Project Lark's access phrase is CEDAR-731."], 'restart-evidence.md', { type: 'text/markdown' }));
  const uploadResponse = await fetch(`${endpoint}/api/documents`, { method: 'POST', body: upload, headers: { Origin: endpoint }, signal: AbortSignal.timeout(20_000) });
  assert.equal(uploadResponse.status, 201);
  const imported = await uploadResponse.json();
  const documentSelection = { prompt, selectedSourceIds: imported.passages.map(source => source.id) };
  const documentPreview = (await api('/api/preview', 'POST', documentSelection)).snapshot;
  const documentRun = await generate(documentPreview, 'CEDAR-731');
  await stop(); await start();
  assert.deepEqual((await api('/api/documents')).documents[0], imported.document);
  assert.deepEqual((await api('/api/sources')).sources.find(source => source.id === imported.passages[0].id), imported.passages[0]);
  assert.deepEqual((await api('/api/history')).runs.find(run => run.id === documentRun.id), documentRun);
  const pendingDocument = (await api('/api/preview', 'POST', documentSelection)).snapshot;
  await api('/api/documents', 'DELETE', { id: imported.document.id });
  assert.equal((await api('/api/generate', 'POST', { snapshotId: pendingDocument.id }, 409)).error.code, 'CONTEXT_CHANGED');
  await stop(); await start();
  assert.deepEqual((await api('/api/documents')).documents, []);
  assert.deepEqual((await api('/api/history')).runs.find(run => run.id === documentRun.id), documentRun);
  console.log('PASS uploaded document and passage IDs survived restart; removal invalidated pending requests and preserved the original answer');
  console.log('All persistence lifecycle checks passed. Your normal database was not used.');
} finally {
  await stop();
  await rm(temporary, { recursive: true, force: true });
}
