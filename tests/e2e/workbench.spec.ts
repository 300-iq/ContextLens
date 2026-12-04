import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { buildContextRequest, MAX_INPUT_BYTES } from "../../src/lib/context";
import type { ContextSnapshot, GenerationRun, HealthStatus, SavedComparison, SavedScan } from "../../src/lib/types";
import { SEEDED_SOURCES } from "../../src/lib/seeds";
import type { ContextSource } from "../../src/lib/context";
import { validateMemory } from "../../src/lib/memory";
import { EXPERIMENTS, type ExperimentId } from "../../src/lib/experiments";

const ready: HealthStatus = {
  status: "ready", model: "gemma3:4b", digest: "test-model-digest", version: "test-version", message: "Ready.",
};

async function mockApi(page: Page, offline = false) {
  const snapshots = new Map<string, ContextSnapshot>();
  const generateBodies: unknown[] = [];
  let sources: ContextSource[] = structuredClone([...SEEDED_SOURCES]);
  const runs: GenerationRun[] = [];
  await page.route('**/api/documents', route => route.fulfill({ json: { documents: [] } }));
  let comparisons: SavedComparison[] = [];
  let scans: SavedScan[] = [];
  await page.route('**/api/scans', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { scans } });
    const data = route.request().postDataJSON();
    if (route.request().method() === 'DELETE') {
      scans = scans.filter(scan => scan.id !== data.id);
      return route.fulfill({ json: { deleted: true } });
    }
    const scan = { id: randomUUID(), title: data.title, createdAt: new Date().toISOString(), baseline: runs.find(run => run.id === data.baselineRunId)!, trials: data.trialRunIds.map((id: string) => runs.find(run => run.id === id)!) };
    scans.unshift(scan);
    return route.fulfill({ status: 201, json: { scan } });
  });
  await page.route("**/api/experiments", async route => {
    const experimentId = route.request().postDataJSON().experiment as ExperimentId;
    const experiment = EXPERIMENTS[experimentId];
    let created = 0;
    const selectedSourceIds = experiment.memories.map(memory => {
      const fields = validateMemory(memory);
      const existing = sources.find(source => source.title === fields.title && source.content === fields.content);
      if (existing) return existing.id;
      const source: ContextSource = { id: randomUUID(), version: 1, kind: 'memory', ...fields, provenance: { origin: 'Fictional demo scenario', location: 'Demo' } };
      sources.push(source); created++;
      return source.id;
    });
    await route.fulfill({ json: { sources, selectedSourceIds: [...(experimentId === 'xray' ? sources.filter(source => source.kind !== 'memory').map(source => source.id) : []), ...selectedSourceIds], prompt: experiment.prompt, created } });
  });
  await page.route("**/api/comparisons", async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { comparisons } });
    const body = route.request().postDataJSON();
    if (route.request().method() === "DELETE") {
      comparisons = comparisons.filter(item => item.id !== body.id);
      return route.fulfill({ json: { deleted: true } });
    }
    const comparison = { id: randomUUID(), createdAt: new Date().toISOString(), title: body.title, baseline: runs.find(run => run.id === body.baselineRunId)!, variation: runs.find(run => run.id === body.variationRunId)! };
    comparisons.unshift(comparison);
    await route.fulfill({ status: 201, json: { comparison } });
  });
  await page.route("**/api/sources", async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { sources } });
    const fields = validateMemory(route.request().postDataJSON());
    const source: ContextSource = { id: randomUUID(), version: 1, kind: "memory", ...fields, provenance: { origin: "Added by you", location: "Memory · manual note" } };
    sources.push(source);
    await route.fulfill({ status: 201, json: { source } });
  });
  await page.route("**/api/sources/*", async route => {
    const id = route.request().url().split("/").at(-1);
    const old = sources.find(source => source.id === id)!;
    if (route.request().method() === "DELETE") {
      sources = sources.filter(source => source.id !== id);
      return route.fulfill({ json: { deleted: true } });
    }
    const fields = validateMemory(route.request().postDataJSON());
    const source = { ...old, ...fields, version: old.version + 1 };
    sources = sources.map(item => item.id === id ? source : item);
    await route.fulfill({ json: { source } });
  });
  await page.route("**/api/history*", route => route.fulfill({ json: { runs: [...runs].reverse(), nextCursor: null } }));
  await page.route("**/api/health", route => route.fulfill({ json: offline ? { ...ready, status: "offline", digest: null, version: null, message: "Start Ollama." } : ready }));
  await page.route("**/api/preview", async route => {
    const built = buildContextRequest(route.request().postDataJSON(), sources);
    const snapshot: ContextSnapshot = {
      id: randomUUID(), createdAt: new Date().toISOString(), ...built,
      requestHash: createHash("sha256").update(JSON.stringify(built.request)).digest("hex"),
      maxInputBytes: MAX_INPUT_BYTES,
      model: { name: ready.model, digest: offline ? null : ready.digest, version: offline ? null : ready.version },
    };
    snapshots.set(snapshot.id, snapshot);
    await route.fulfill({ json: { snapshot } });
  });
  await page.route("**/api/generate", async route => {
    const body = route.request().postDataJSON();
    generateBodies.push(body);
    const snapshot = snapshots.get(body.snapshotId)!;
    const run: GenerationRun = {
      sequence: runs.length + 1,
      id: randomUUID(), createdAt: new Date().toISOString(), snapshot,
      answer: snapshot.sources.find(source => source.fact?.field === "Launch date")?.fact?.value ?? (JSON.stringify(snapshot.request).includes("AMBER-842") ? "AMBER-842" : JSON.stringify(snapshot.request).includes("CEDAR-731") ? "CEDAR-731" : "UNKNOWN"),
      durationMs: 1200, metrics: { promptTokens: 400, outputTokens: 5, totalDurationNs: 1_200_000_000, loadDurationNs: 1, evalDurationNs: 1, promptEvalDurationNs: 1 },
    };
    runs.push(run);
    await route.fulfill({ json: { run } });
  });
  return { generateBodies, snapshots };
}

test('guided A/B demo reviews real request records, presents the reveal, and exports a portable report', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const api = await mockApi(page);
  await page.goto('/#workspace');
  await page.getByText('Load an example', { exact: true }).click();
  await page.getByRole('button', { name: 'Load memory experiment', exact: true }).click();
  await page.getByText('Run an A/B experiment', { exact: true }).click();
  await expect(page.getByLabel('Source to remove in B').locator('option:checked')).toHaveText('Demo · access phrase · v1');
  await expect(page.locator('.cl-count-pill')).toHaveText('1 / 4 included');
  await page.getByRole('button', { name: 'Review A/B requests' }).click();
  const trials = page.locator('.cl-trial');
  await trials.nth(0).locator('summary').click();
  await trials.nth(1).locator('summary').click();
  const a = JSON.parse(await page.getByLabel('A experiment request JSON').innerText());
  const b = JSON.parse(await page.getByLabel('B experiment request JSON').innerText());
  expect(JSON.stringify(a)).toContain('CEDAR-731');
  expect(JSON.stringify(b)).not.toContain('CEDAR-731');
  await page.getByRole('button', { name: 'Run A/B experiment', exact: true }).click();
  await expect(page.locator('.cl-trial-result')).toHaveText(['CEDAR-731', 'UNKNOWN']);
  expect(api.generateBodies).toHaveLength(2);
  for (const body of api.generateBodies) expect(Object.keys(body as object)).toEqual(['snapshotId']);
  await page.getByRole('link', { name: 'Comparisons', exact: true }).click();
  const comparison = page.locator('#comparison-workspace');
  await expect(comparison.locator('.before .cl-compare-answer')).toHaveText('CEDAR-731');
  await expect(comparison.locator('.after .cl-compare-answer')).toHaveText('UNKNOWN');
  await comparison.getByRole('button', { name: 'Present comparison', exact: true }).click();
  const presentation = page.getByRole('dialog');
  await expect(presentation).toBeVisible();
  await expect(presentation.locator('.cl-presentation-answer')).toHaveText(['CEDAR-731', 'UNKNOWN']);
  const accessibility = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(accessibility.violations.map(violation => ({ id: violation.id, nodes: violation.nodes.map(node => ({ target: node.target, summary: node.failureSummary })) }))).toEqual([]);
  await page.screenshot({ path: 'test-results/demo-presentation-desktop.png' });
  await page.keyboard.press('ArrowRight');
  await expect(presentation.locator('.cl-presentation-evidence')).toContainText('Not sent to the model');
  await page.keyboard.press('Escape');
  await expect(presentation).toHaveCount(0);
  const downloadPromise = page.waitForEvent('download');
  await comparison.getByText('Save or export comparison', { exact: true }).click();
  await comparison.getByRole('button', { name: 'Export demo report', exact: true }).click();
  const report = await readFile((await (await downloadPromise).path())!, 'utf8');
  expect(report).toContain('CEDAR-731'); expect(report).toContain('UNKNOWN');
  expect(report).toContain('Demo · access phrase'); expect(report).toContain('requestHash');
  await page.setViewportSize({ width: 390, height: 844 });
  await comparison.getByRole('button', { name: 'Present comparison', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await page.getByRole('dialog').evaluate(element => element.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/demo-presentation-mobile.png' });
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'Workbench', exact: true }).click();
  await page.getByRole('button', { name: 'Load memory experiment', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: /^Include / })).toHaveCount(4);
  await expect(page.getByText('Existing matching demo memories reused.', { exact: false })).toBeVisible();
  expect(errors).toEqual([]);
});

test('A/B retry preserves a completed baseline and editing the draft invalidates reviewed requests', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/#workspace');
  await page.getByText('Run an A/B experiment', { exact: true }).click();
  await page.getByRole('button', { name: 'Review A/B requests' }).click();
  await page.getByLabel('Your question').fill('Which phrase is in the sources?');
  await expect(page.getByRole('button', { name: 'Run A/B experiment', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Review A/B requests' }).click();
  let requests = 0;
  await page.route('**/api/generate', async route => {
    if (++requests === 2) return route.fulfill({ status: 503, json: { error: { message: 'Variation temporarily unavailable' } } });
    return route.fallback();
  });
  await page.getByRole('button', { name: 'Run A/B experiment', exact: true }).click();
  await expect(page.locator('.cl-runner').getByRole('alert')).toContainText('Variation temporarily unavailable');
  await expect(page.locator('.cl-answer-tabs > button')).toHaveCount(1);
  await expect(page.locator('#question')).toBeEnabled();
  await page.getByRole('button', { name: 'Resume experiment', exact: true }).click();
  await expect(page.locator('.cl-trial-result')).toHaveText(['CEDAR-731', 'UNKNOWN']);
  await expect(page.locator('.cl-answer-tabs > button')).toHaveCount(2);
  expect(api.generateBodies).toHaveLength(2);
  await page.getByRole('button', { name: 'New experiment', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Review A/B requests' })).toBeVisible();
});

test('conflict preset scopes the draft and exposes the human decision without changing other memories', async ({ page }) => {
  await mockApi(page);
  await page.goto('/#workspace');
  await page.getByText('Load an example', { exact: true }).click();
  await page.getByText('Inspect context map', { exact: true }).click();
  await page.getByRole('button', { name: 'Load conflict experiment', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Review conflicting facts' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Preview request' })).toBeDisabled();
  await expect(page.getByLabel('Include Saved memory', { exact: true })).not.toBeChecked();
  await expect(page.getByLabel('Live context map')).toContainText('Conflicting facts blocked');
  await page.locator('.cl-conflict-option').filter({ hasText: 'Demo · revised launch' }).getByRole('radio').check();
  await expect(page.getByLabel('Live context map')).not.toContainText('Conflicting facts blocked');
  await page.getByRole('button', { name: 'Preview request' }).click();
  const requestText = await page.getByLabel('Preview request JSON').innerText();
  expect(requestText).toContain('2030-05-19'); expect(requestText).not.toContain('2030-05-12');
  const bytes = JSON.parse(await page.getByLabel('Request input bytes').getAttribute('aria-valuenow') ?? '0');
  const request = JSON.parse(requestText);
  expect(bytes).toBe(request.messages.reduce((sum: number, message: { content: string }) => sum + Buffer.byteLength(message.content), 0));
  await page.getByRole('button', { name: 'Generate answer' }).click();
  await expect(page.locator('.cl-answer-text')).toHaveText('2030-05-19');
  const accessibility = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(accessibility.violations.map(violation => ({ id: violation.id, nodes: violation.nodes.map(node => ({ target: node.target, summary: node.failureSummary })) }))).toEqual([]);
});

test("comparison workspace saves, reopens and exports an inclusion experiment on desktop and mobile", async ({ page }) => {
  await mockApi(page);
  await page.goto("/#workspace");
  await page.getByRole("button", { name: "Preview request" }).click();
  await page.getByRole("button", { name: "Generate answer" }).click();
  await expect(page.locator(".cl-answer-text")).toHaveText("CEDAR-731");
  await page.locator(".cl-answer-experiment").getByRole("button", { name: "Create variation" }).click();
  await expect(page.getByLabel("Your question")).toHaveValue("What is Project Lark's access phrase?");
  await page.getByRole("checkbox", { name: "Include Saved memory", exact: true }).uncheck();
  await page.getByRole("button", { name: "Preview request" }).click();
  await page.getByRole("button", { name: "Generate answer" }).click();
  await page.getByRole("link", { name: "Comparisons", exact: true }).click();
  const comparison = page.locator("#comparison-workspace");
  await expect(comparison.locator(".before .cl-compare-answer")).toHaveText("CEDAR-731");
  await expect(comparison.locator(".after .cl-compare-answer")).toHaveText("UNKNOWN");
  await expect(comparison.getByText("Generation controls match", { exact: true })).toBeVisible();
  await expect(comparison.locator(".cl-context-diff.removed")).toContainText("Saved memory");
  await expect(comparison.locator(".cl-context-diff.removed")).toContainText("Not sent with this answer");
  await expect(comparison.locator(".cl-compare-answer del")).toHaveText("CEDAR-731");
  await comparison.getByLabel("Highlight answer changes").uncheck();
  await expect(comparison.locator(".cl-compare-answer del")).toHaveCount(0);
  await comparison.getByLabel("Highlight answer changes").check();
  await comparison.getByLabel("Show unchanged sources").check();
  await expect(comparison.locator(".cl-context-diff.unchanged")).toHaveCount(2);
  await comparison.getByLabel("Show unchanged sources").uncheck();
  await comparison.getByText("Save or export comparison", { exact: true }).click();
  await comparison.getByLabel("Experiment name").fill("Memory inclusion experiment");
  let failOnce = true;
  await page.route("**/api/comparisons", async route => {
    if (route.request().method() === "POST" && failOnce) {
      failOnce = false;
      return route.fulfill({ status: 503, json: { error: { message: "Temporary save failure" } } });
    }
    return route.fallback();
  });
  await comparison.getByRole("button", { name: "Save comparison", exact: true }).click();
  await expect(comparison.getByRole("alert")).toContainText("Temporary save failure");
  await comparison.getByRole("button", { name: "Save comparison", exact: true }).click();
  await expect(comparison.getByText("Comparison saved on this Mac.", { exact: false })).toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await comparison.getByRole("button", { name: "Export JSON" }).click();
  const download = await downloadPromise;
  const exported = JSON.parse(await readFile((await download.path())!, "utf8"));
  expect(exported.format).toBe("contextlens-comparison");
  expect(exported.baseline.answer).toBe("CEDAR-731");
  expect(exported.variation.answer).toBe("UNKNOWN");
  expect(exported.analysis.counts.removed).toBe(1);
  // Two differently named experiments may refer to the same pair of answers.
  // Reopening/removing one must address its saved ID, not the first matching pair.
  await comparison.getByLabel("Experiment name").fill("Second experiment with the same answers");
  await comparison.getByRole("button", { name: "Save comparison", exact: true }).click();
  await expect(page.getByLabel("Saved comparisons").locator("option").filter({ hasText: "Second experiment" })).toHaveCount(1);
  await page.reload();
  await page.getByLabel("Saved comparisons").selectOption({ label: "Memory inclusion experiment" });
  await comparison.getByText("Save or export comparison", { exact: true }).click();
  await expect(comparison.getByLabel("Experiment name")).toHaveValue("Memory inclusion experiment");
  await expect(page.getByLabel("Saved comparisons").locator("option:checked")).toHaveText("Memory inclusion experiment");
  await expect(comparison.locator(".before .cl-compare-answer")).toHaveText("CEDAR-731");
  await expect(comparison.locator(".after .cl-compare-answer")).toHaveText("UNKNOWN");
  const accessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(accessibility.violations.map(violation => ({ id: violation.id, nodes: violation.nodes.map(node => ({ target: node.target, summary: node.failureSummary })) }))).toEqual([]);
  await comparison.screenshot({ path: "test-results/comparison-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await comparison.screenshot({ path: "test-results/comparison-mobile.png" });
  await comparison.getByRole("button", { name: "Remove saved comparison" }).click();
  await expect(comparison.getByText("Saved comparison removed.", { exact: false })).toBeVisible();
  await expect(page.getByLabel("Saved comparisons").locator("option").filter({ hasText: "Memory inclusion experiment" })).toHaveCount(0);
  await expect(page.getByLabel("Saved comparisons").locator("option").filter({ hasText: "Second experiment" })).toHaveCount(1);
  await expect(page.locator(".cl-answer-tabs button")).toHaveCount(2);
});

test("comparison tracks memory versions, changed questions, and unavailable historical sources", async ({ page }) => {
  await mockApi(page);
  await page.goto("/#workspace");
  await page.getByRole("button", { name: "Preview request" }).click();
  await page.getByRole("button", { name: "Generate answer" }).click();
  await expect(page.locator(".cl-answer-text")).toHaveText("CEDAR-731");
  await page.locator(".cl-answer-experiment").getByRole("button", { name: "Create variation" }).click();
  await page.getByRole("button", { name: "Edit Saved memory", exact: true }).click();
  await page.getByLabel("Memory text", { exact: true }).fill("Project Lark's access phrase is AMBER-842.");
  await page.getByRole("button", { name: "Save memory", exact: true }).click();
  await page.getByRole("button", { name: "Preview request" }).click();
  await page.getByRole("button", { name: "Generate answer" }).click();
  const change = page.locator(".cl-context-diff.updated");
  await expect(change).toContainText("Baseline · v1");
  await expect(change).toContainText("Variation · v2");
  await expect(change.locator("del")).toHaveText("CEDAR-731.");
  await expect(change.locator("ins")).toHaveText("AMBER-842.");
  await page.getByLabel("Your question").fill("Which access phrase is available?");
  await page.getByRole("button", { name: "Preview request" }).click();
  await page.getByRole("button", { name: "Generate answer" }).click();
  await expect(page.locator(".cl-comparison-controls")).toContainText("Question: different / unknown");
  await page.getByRole("button", { name: /Answer 01/ }).click();
  await page.locator(".cl-answer-experiment").getByRole("button", { name: "Create variation" }).click();
  await expect(page.getByText("1 source(s) have newer versions", { exact: false })).toBeVisible();
  await expect(page.getByLabel("Your question")).toHaveValue("What is Project Lark's access phrase?");
  await page.getByRole("button", { name: "Delete Saved memory", exact: true }).click();
  await page.getByRole("button", { name: "Delete memory", exact: true }).click();
  await page.locator(".cl-answer-experiment").getByRole("button", { name: "Create variation" }).click();
  await expect(page.getByText("1 source(s) are no longer available", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Preview request" }).click();
  await expect(page.getByLabel("Preview request JSON")).not.toContainText("CEDAR-731");
  await expect(page.getByLabel("Preview request JSON")).not.toContainText("AMBER-842");
});

test("included then excluded memory uses fresh previews and preserves the original answer", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const api = await mockApi(page);
  await page.goto("/#workspace");
  await expect(page.getByText("Ollama connected", { exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/studio-overview.png" });
  await page.screenshot({ path: "test-results/workbench-desktop.png", fullPage: true });
  await expect(page.getByRole("button", { name: "Generate answer" })).toHaveCount(0);
  await page.getByRole("button", { name: "Preview request" }).click();
  await expect(page.getByLabel("Preview request JSON")).toContainText("CEDAR-731");
  await page.getByRole("button", { name: "Generate answer" }).click();
  await expect(page.locator(".cl-answer-text")).toHaveText("CEDAR-731");
  await page.getByRole("checkbox", { name: "Include Saved memory", exact: true }).uncheck();
  await page.getByRole("button", { name: "Preview request" }).click();
  await expect(page.getByLabel("Preview request JSON")).not.toContainText("CEDAR-731");
  await expect(page.getByLabel("Preview request JSON")).not.toContainText('"role": "assistant"');
  await page.getByRole("button", { name: "Generate answer" }).click();
  await expect(page.locator(".cl-answer-text")).toHaveText("UNKNOWN");
  await page.getByRole("button", { name: /Answer 01/ }).click();
  await expect(page.locator(".cl-answer-text")).toHaveText("CEDAR-731");
  await page.getByText("View the request sent with this answer", { exact: true }).click();
  await expect(page.getByLabel("Saved request JSON")).toContainText("CEDAR-731");
  expect(api.generateBodies).toHaveLength(2);
  for (const body of api.generateBodies) expect(Object.keys(body as object)).toEqual(["snapshotId"]);
  expect(errors).toEqual([]);
  await page.screenshot({ path: "test-results/workbench-history.png", fullPage: true });
  await page.reload();
  await expect(page.locator(".cl-answer-text")).toHaveText("UNKNOWN");
  await expect(page.getByRole("button", { name: /Answer 01/ })).toBeVisible();
});

test("editing a question or source invalidates a preview and supports zero sources", async ({ page }) => {
  await mockApi(page);
  await page.goto("/#workspace");
  await page.getByRole("button", { name: "Preview request" }).click();
  await expect(page.getByRole("button", { name: "Generate answer" })).toBeEnabled();
  await page.getByRole("textbox", { name: "Your question" }).fill("What is the access phrase?");
  await expect(page.getByRole("button", { name: "Generate answer" })).toHaveCount(0);
  await expect(page.getByText("Your question or context changed.", { exact: false })).toBeVisible();
  for (const checkbox of await page.getByRole("checkbox").all()) await checkbox.uncheck();
  await page.getByRole("button", { name: "Preview request" }).click();
  const payload = JSON.parse(await page.getByLabel("Preview request JSON").innerText());
  expect(JSON.parse(payload.messages[1].content).sources).toEqual([]);
  await page.getByRole("button", { name: "Generate answer" }).click();
  await expect(page.locator(".cl-answer-text")).toHaveText("UNKNOWN");
});

test("offline mode allows a preview but blocks generation", async ({ page }) => {
  await mockApi(page, true);
  await page.goto("/#workspace");
  await expect(page.getByText("Connect Ollama to generate answers.")).toBeVisible();
  await page.getByRole("button", { name: "Preview request" }).click();
  await expect(page.getByLabel("Preview request JSON")).toContainText("CEDAR-731");
  await expect(page.getByRole("button", { name: "Generate answer" })).toBeDisabled();
});

test("a failed generation shows an actionable error and keeps the preview available", async ({ page }) => {
  await mockApi(page);
  await page.route("**/api/generate", route => route.fulfill({ status: 504, json: { error: { code: "TIMEOUT", message: "Ollama did not finish within 120 seconds. Try again." } } }));
  await page.goto("/#workspace");
  await page.getByRole("button", { name: "Preview request" }).click();
  await page.getByRole("button", { name: "Generate answer" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Ollama did not finish" })).toContainText("120 seconds");
  await expect(page.getByRole("button", { name: "Generate answer" })).toBeEnabled();
  await expect(page.getByRole("button", { name: /Answer 01/ })).toHaveCount(0);
});

test("generation can be cancelled and unlocks the draft", async ({ page }) => {
  await mockApi(page);
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/generate", async route => { await hold; await route.abort().catch(() => {}); });
  await page.goto("/#workspace");
  await page.getByRole("button", { name: "Preview request" }).click();
  await page.getByRole("button", { name: "Generate answer" }).click();
  await expect(page.getByRole("textbox", { name: "Your question" })).toBeDisabled();
  await page.getByRole("button", { name: "Cancel generation" }).click();
  await expect(page.getByText("Generation canceled.", { exact: false })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Your question" })).toBeEnabled();
  release();
});

test("mobile layout fits the viewport and keeps source toggles keyboard accessible", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page);
  await page.goto("/#workspace");
  const memory = page.getByRole("checkbox", { name: "Include Saved memory", exact: true });
  await memory.focus();
  await page.keyboard.press("Space");
  await expect(memory).not.toBeChecked();
  await page.getByRole("button", { name: "Preview request" }).click();
  await expect(page.getByRole("button", { name: "Generate answer" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: "test-results/workbench-mobile.png", fullPage: true });
});

test("the workbench and expanded request meet automated accessibility checks", async ({ page }) => {
  await mockApi(page);
  await page.goto("/#workspace");
  await page.getByRole("button", { name: "Preview request" }).click();
  await expect(page.getByLabel("Preview request JSON")).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(results.violations.map(violation => ({ id: violation.id, nodes: violation.nodes.map(node => ({ target: node.target, summary: node.failureSummary })) }))).toEqual([]);
  await page.getByRole("button", { name: "Generate answer" }).click();
  await expect(page.locator(".cl-answer-text")).toHaveText("CEDAR-731");
  const answered = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(answered.violations.map(violation => ({ id: violation.id, nodes: violation.nodes.map(node => ({ target: node.target, summary: node.failureSummary })) }))).toEqual([]);
  await page.getByRole("button", { name: "Add memory", exact: true }).click();
  const editing = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(editing.violations.map(violation => ({ id: violation.id, nodes: violation.nodes.map(node => ({ target: node.target, summary: node.failureSummary })) }))).toEqual([]);
});

test("memory editing and deletion preserve earlier answers after a reload", async ({ page }) => {
  await mockApi(page);
  await page.goto("/#workspace");
  await page.getByRole("button", { name: "Preview request" }).click();
  await page.getByRole("button", { name: "Generate answer" }).click();
  await expect(page.locator(".cl-answer-text")).toHaveText("CEDAR-731");
  await page.getByRole("button", { name: "Edit Saved memory", exact: true }).click();
  await page.getByLabel("Memory text", { exact: true }).fill("Project Lark's access phrase is AMBER-842.");
  await page.getByRole("button", { name: "Save memory", exact: true }).click();
  await expect(page.locator(".cl-source-card.memory")).toContainText("VERSION 2");
  await page.getByRole("button", { name: "Preview request" }).click();
  await expect(page.getByLabel("Preview request JSON")).not.toContainText("CEDAR-731");
  await page.getByRole("button", { name: "Generate answer" }).click();
  await expect(page.locator(".cl-answer-text")).toHaveText("AMBER-842");
  await page.getByRole("button", { name: "Delete Saved memory", exact: true }).click();
  await expect(page.getByText("Earlier answers keep the memory text", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Delete memory", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "Include Saved memory", exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Include Saved memory", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: /Answer 01/ }).click();
  await expect(page.locator(".cl-answer-text")).toHaveText("CEDAR-731");
  await page.getByText("View the request sent with this answer", { exact: true }).click();
  await expect(page.getByLabel("Saved request JSON")).toContainText("CEDAR-731");
  await page.getByRole("button", { name: "Add memory", exact: true }).click();
  await page.getByLabel("Memory title", { exact: true }).fill("Meeting note");
  await page.getByLabel("Memory text", { exact: true }).fill("The handover meeting is on Friday.");
  await page.getByRole("button", { name: "Save memory", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "Include Meeting note", exact: true })).toBeChecked();
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Include Meeting note", exact: true })).toBeChecked();
});

test("conflicting facts block preview, support a reversible choice, and retain the decision in history", async ({ page }) => {
  const api = await mockApi(page);
  await page.goto("/#workspace");
  for (const [title, value] of [["Old launch", "2030-05-12"], ["New launch", "2030-05-19"]]) {
    await page.getByRole("button", { name: "Add memory", exact: true }).click();
    await page.getByLabel("Memory title", { exact: true }).fill(title);
    await page.getByRole("radio", { name: "Single-value fact", exact: true }).check();
    await page.getByLabel("Fact subject", { exact: true }).fill("Project Lark");
    await page.getByLabel("Fact field", { exact: true }).fill("Launch date");
    await page.getByLabel("Fact value", { exact: true }).fill(value);
    await page.getByRole("button", { name: "Save memory", exact: true }).click();
    await expect(page.getByRole("checkbox", { name: `Include ${title}`, exact: true })).toBeVisible();
  }
  await page.getByRole("textbox", { name: "Your question" }).fill("What is Project Lark's launch date?");
  await expect(page.getByRole("heading", { name: "Review conflicting facts" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Preview request" })).toBeDisabled();
  expect(api.generateBodies).toHaveLength(0);
  const accessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(accessibility.violations.map(violation => ({ id: violation.id, nodes: violation.nodes.map(node => node.target) }))).toEqual([]);
  await page.screenshot({ path: "test-results/conflict-unresolved.png", fullPage: true });
  await page.locator(".cl-conflict-option").filter({ hasText: "New launch" }).getByRole("radio").check();
  await expect(page.getByRole("checkbox", { name: "Include Old launch", exact: true })).not.toBeChecked();
  await page.getByRole("button", { name: "Preview request" }).click();
  await expect(page.getByLabel("Preview request JSON")).toContainText("2030-05-19");
  await expect(page.getByLabel("Preview request JSON")).not.toContainText("2030-05-12");
  await page.getByRole("button", { name: "Undo choice" }).click();
  await expect(page.getByRole("button", { name: "Preview request" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Generate answer" })).toHaveCount(0);
  await page.locator(".cl-conflict-option").filter({ hasText: "New launch" }).getByRole("radio").check();
  await page.getByRole("button", { name: "Preview request" }).click();
  await page.getByRole("button", { name: "Generate answer" }).click();
  await expect(page.locator(".cl-answer-text")).toHaveText("2030-05-19");
  await page.reload();
  await expect(page.locator(".cl-answer-text")).toHaveText("2030-05-19");
  await expect(page.getByRole("button", { name: "Preview request" })).toBeDisabled();
  await expect(page.getByRole("heading", { name: "Conflict decisions saved with this request" })).toBeVisible();
  await page.locator(".cl-resolution-record summary").click();
  await expect(page.locator(".cl-resolution-record")).toContainText("2030-05-12");
  await expect(page.locator(".cl-resolution-record")).toContainText("Excluded by choice");
  // Manual exclusion is also a valid resolution and must not send the rejected fact.
  await page.getByRole("checkbox", { name: "Include Old launch", exact: true }).uncheck();
  await page.getByRole("button", { name: "Preview request" }).click();
  await expect(page.getByLabel("Preview request JSON")).not.toContainText("2030-05-12");
  await page.screenshot({ path: "test-results/conflict-history.png", fullPage: true });
});

test('X-Ray scans every source, saves, reopens, exports and presents the matrix', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const api = await mockApi(page);
  await page.goto('/');
  const xray = page.locator('#xray-scan');
  await xray.getByRole('button', { name: 'Review X-Ray requests', exact: true }).click();
  await expect(xray.getByRole('button', { name: 'Start X-Ray scan', exact: true })).toBeEnabled();
  await xray.getByText('Inspect all 4 reviewed requests and hashes', { exact: true }).click();
  const requests = await xray.locator('.cl-xray-payloads > div > details').all();
  for (const request of requests) await request.locator('summary').click();
  const payloads = await xray.locator('.cl-xray-payloads pre').allTextContents();
  expect(payloads).toHaveLength(4);
  expect(payloads.map(text => JSON.parse(JSON.parse(text).messages[1].content).sources.length)).toEqual([3, 2, 2, 2]);
  await xray.getByRole('button', { name: 'Start X-Ray scan', exact: true }).click();
  await expect(xray.locator('.cl-xray-answer')).toHaveText(['CEDAR-731', 'CEDAR-731', 'UNKNOWN', 'CEDAR-731']);
  await expect(xray.locator('.cl-xray-outcome.changed')).toHaveCount(1);
  await expect(xray.locator('.cl-xray-outcome.unchanged')).toHaveCount(2);
  await expect(xray.locator('.cl-xray-finding')).toContainText('Saved memory');
  expect(api.generateBodies).toHaveLength(4);
  for (const data of api.generateBodies) expect(Object.keys(data as object)).toEqual(['snapshotId']);
  await xray.getByText('Save or export scan', { exact: true }).click();
  await xray.getByLabel('Scan name', { exact: true }).fill('Source sensitivity demo');
  let fail = true;
  await page.route('**/api/scans', async route => {
    if (route.request().method() === 'POST' && fail) { fail = false; return route.fulfill({ status: 503, json: { error: { message: 'Scan save temporarily unavailable' } } }); }
    return route.fallback();
  });
  await xray.getByRole('button', { name: 'Save X-Ray scan', exact: true }).click();
  await expect(xray.getByRole('alert')).toContainText('Scan save temporarily unavailable');
  await xray.getByRole('button', { name: 'Save X-Ray scan', exact: true }).click();
  await expect(xray.getByRole('status')).toContainText('X-Ray scan saved on this Mac.');
  const downloadPromise = page.waitForEvent('download');
  await xray.getByRole('button', { name: 'Export scan', exact: true }).click();
  const exported = JSON.parse(await readFile((await (await downloadPromise).path())!, 'utf8'));
  expect(exported.format).toBe('contextlens-xray');
  expect(exported.trials).toHaveLength(3);
  expect(exported.analysis.map((trial: { status: string }) => trial.status)).toEqual(['unchanged', 'changed', 'unchanged']);
  await xray.getByRole('button', { name: 'Present X-Ray', exact: true }).click();
  const stage = page.getByRole('dialog', { name: /removal/ });
  await expect(stage).toBeVisible();
  await expect(stage.locator('.cl-xray-outcome.changed')).toHaveCount(1);
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(axe.violations.map(violation => ({ id: violation.id, nodes: violation.nodes.map(node => ({ target: node.target, summary: node.failureSummary })) }))).toEqual([]);
  await page.screenshot({ path: 'test-results/xray-desktop-stage.png' });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await xray.getByRole('button', { name: 'Present X-Ray', exact: true }).click();
  const bounds = await page.getByRole('dialog').evaluate(element => ({ viewport: window.innerWidth, width: element.scrollWidth,
    outside: Array.from(element.querySelectorAll('*')).filter(node => !node.closest('.cl-xray-table-wrap') && node.getBoundingClientRect().right > window.innerWidth).map(node => ({ name: node.className, right: node.getBoundingClientRect().right })) }));
  expect(bounds.width, JSON.stringify(bounds)).toBeLessThanOrEqual(bounds.viewport);
  await page.screenshot({ path: 'test-results/xray-mobile-stage.png' });
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.reload();
  await xray.locator('.cl-xray-library > summary').click();
  await page.getByLabel('Saved scans', { exact: true }).selectOption({ label: 'Source sensitivity demo' });
  await expect(xray.locator('.cl-xray-answer')).toHaveText(['CEDAR-731', 'CEDAR-731', 'UNKNOWN', 'CEDAR-731']);
  await xray.getByRole('button', { name: 'Compare removal of Saved memory', exact: true }).click();
  await expect(page.locator('#comparison-workspace .before .cl-compare-answer')).toHaveText('CEDAR-731');
  await expect(page.locator('#comparison-workspace .after .cl-compare-answer')).toHaveText('UNKNOWN');
  await page.getByRole('link', { name: 'Context X-Ray', exact: true }).click();
  await xray.getByText('Save or export scan', { exact: true }).click();
  await xray.getByRole('button', { name: 'Remove saved scan', exact: true }).click();
  await expect(xray.getByRole('status')).toContainText('All original answers remain in history.');
  await expect(page.locator('.cl-answer-tabs > button')).toHaveCount(4);
  expect(api.generateBodies).toHaveLength(4);
  expect(errors).toEqual([]);
});

test('X-Ray stops after completed rows and resumes without duplicate inference', async ({ page }) => {
  const api = await mockApi(page);
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/generate', async route => {
    if (++calls === 3) { await gate; return route.abort('aborted').catch(() => {}); }
    return route.fallback();
  });
  await page.goto('/');
  const xray = page.locator('#xray-scan');
  await xray.getByRole('button', { name: 'Review X-Ray requests', exact: true }).click();
  await xray.getByRole('button', { name: 'Start X-Ray scan', exact: true }).click();
  await expect(xray.locator('.cl-xray-answer')).toHaveCount(2);
  await expect(page.locator('#question')).toBeDisabled();
  await xray.getByRole('button', { name: 'Stop scan', exact: true }).click();
  await expect(xray.getByRole('alert')).toContainText('Scan stopped. Completed answers are saved.');
  await expect(page.locator('#question')).toBeEnabled();
  release();
  await xray.getByRole('button', { name: 'Resume X-Ray scan', exact: true }).click();
  await expect(xray.locator('.cl-xray-answer')).toHaveCount(4);
  expect(api.generateBodies).toHaveLength(4);
  expect(new Set(api.generateBodies.map(data => (data as { snapshotId: string }).snapshotId)).size).toBe(4);
  await expect(page.locator('.cl-answer-tabs > button')).toHaveCount(4);
});

test('X-Ray review invalidates on draft edits and supports offline request inspection', async ({ page }) => {
  await mockApi(page, true);
  await page.goto('/');
  const xray = page.locator('#xray-scan');
  await xray.getByRole('button', { name: 'Review X-Ray requests', exact: true }).click();
  await expect(xray.getByRole('button', { name: 'Start X-Ray scan', exact: true })).toBeDisabled();
  await page.getByRole('link', { name: 'Workbench', exact: true }).click();
  await page.getByLabel('Your question').fill('A different question');
  await page.getByRole('link', { name: 'Context X-Ray', exact: true }).click();
  await expect(xray.getByRole('button', { name: 'Start X-Ray scan', exact: true })).toHaveCount(0);
  await expect(xray.getByRole('button', { name: 'Review X-Ray requests', exact: true })).toBeEnabled();
  await page.getByRole('link', { name: 'Workbench', exact: true }).click();
  for (const checkbox of await page.getByRole('checkbox', { name: /^Include / }).all()) await checkbox.uncheck();
  await page.getByRole('link', { name: 'Context X-Ray', exact: true }).click();
  await expect(xray.getByRole('button', { name: 'Review X-Ray requests', exact: true })).toBeDisabled();
  await expect(xray.locator('.cl-xray-empty')).toContainText('Select a source');
});

test('X-Ray demo selects its own three sources and leaves competing memories out', async ({ page }) => {
  await mockApi(page);
  await page.goto('/#workspace');
  await page.getByText('Load an example', { exact: true }).click();
  await page.getByRole('button', { name: 'Load conflict experiment', exact: true }).click();
  await page.getByRole('link', { name: 'Context X-Ray', exact: true }).click();
  const xray = page.locator('#xray-scan');
  await expect(xray.getByRole('button', { name: 'Review X-Ray requests', exact: true })).toBeDisabled();
  await xray.getByRole('button', { name: 'Load X-Ray demo', exact: true }).click();
  await expect(xray.getByRole('button', { name: 'Review X-Ray requests', exact: true })).toBeEnabled();
  await expect(page.locator('.cl-count-pill')).toHaveText('3 / 6 included');
  await expect(page.getByLabel('Include Demo · original launch', { exact: true })).not.toBeChecked();
  await expect(page.getByLabel('Include Demo · revised launch', { exact: true })).not.toBeChecked();
  await xray.getByRole('button', { name: 'Review X-Ray requests', exact: true }).click();
  await xray.getByRole('button', { name: 'Start X-Ray scan', exact: true }).click();
  await expect(xray.locator('.cl-xray-answer')).toHaveCount(4);
  await expect(xray.locator('.cl-xray-outcome.changed')).toHaveCount(1);
});

test('X-Ray marks changed controls as incomparable and blocks saving a misleading result set', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/');
  const xray = page.locator('#xray-scan');
  await xray.getByRole('button', { name: 'Review X-Ray requests', exact: true }).click();
  await expect(xray.getByRole('button', { name: 'Start X-Ray scan', exact: true })).toBeEnabled();
  const snapshot = [...api.snapshots.values()][1];
  api.snapshots.set(snapshot.id, { ...snapshot, model: { ...snapshot.model, digest: 'changed-model-identity' } });
  await xray.getByRole('button', { name: 'Start X-Ray scan', exact: true }).click();
  await expect(xray.locator('.cl-xray-outcome.incomparable')).toHaveText('Controls differ');
  await xray.getByText('Save or export scan', { exact: true }).click();
  await expect(xray.getByRole('button', { name: 'Save X-Ray scan', exact: true })).toBeDisabled();
  await xray.getByRole('button', { name: 'Present X-Ray', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'The conditions changed. Review the runs.' })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('focused views preserve reviewed scans, support browser history and keep navigation available on mobile', async ({ page }) => {
  await mockApi(page);
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const xray = page.locator('#xray-scan');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Context X-Ray');
  await expect(xray).toBeVisible();
  await expect(page.locator('#workspace')).toBeHidden();
  await expect(page.locator('#comparison-workspace')).toBeHidden();
  await expect(xray.getByRole('table')).toHaveCount(0);
  await expect(page.locator('.cl-xray-source-chips > span')).toHaveCount(3);
  await page.screenshot({ path: 'test-results/focused-xray-desktop.png', fullPage: true });
  const setupAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(setupAxe.violations).toEqual([]);
  await xray.getByRole('button', { name: 'Review X-Ray requests', exact: true }).click();
  await expect(xray.getByRole('button', { name: 'Start X-Ray scan', exact: true })).toBeEnabled();
  await nav.getByRole('link', { name: 'Workbench', exact: true }).click();
  await expect(page.locator('#workspace')).toBeVisible();
  await expect(xray).toBeHidden();
  await expect(page.getByRole('button', { name: 'Review A/B requests' })).toHaveCount(0);
  await expect(page.getByLabel('Live context map')).toBeHidden();
  await expect(page.getByLabel('Your question')).toBeVisible();
  await page.screenshot({ path: 'test-results/focused-workbench-desktop.png', fullPage: true });
  await nav.getByRole('link', { name: 'Comparisons', exact: true }).click();
  await expect(page.locator('#comparison-workspace')).toBeVisible();
  await expect(page.locator('#workspace')).toBeHidden();
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Workbench');
  await page.goBack();
  await expect(xray.getByRole('button', { name: 'Start X-Ray scan', exact: true })).toBeEnabled();
  await expect(nav.getByRole('link', { name: 'Context X-Ray', exact: true })).toHaveAttribute('aria-current', 'page');
  await page.setViewportSize({ width: 390, height: 844 });
  await xray.getByRole('button', { name: 'New scan', exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await nav.getByRole('link', { name: 'Context X-Ray', exact: true }).click();
  await page.screenshot({ path: 'test-results/focused-xray-mobile.png', fullPage: true });
  await nav.getByRole('link', { name: 'Workbench', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Workbench');
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Workbench');
});
