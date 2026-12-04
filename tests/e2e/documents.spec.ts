import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { pdfFixture } from '../pdf-fixture';

test('real PDF upload supports page inspection, search, explicit selection, deduplication and removal', async ({ page, request }) => {
  const buffer = pdfFixture([["Project Lark's access phrase is CEDAR-731."], ['The revised launch date is 2030-05-19.']]);
  let id = '';
  try {
    await page.goto('/#documents');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Documents');
    await expect(page.getByRole('button', { name: 'Choose file', exact: true })).toBeEnabled();
    const uploadResponse = page.waitForResponse(response => response.url().endsWith('/api/documents') && response.request().method() === 'POST');
    await page.getByLabel('Upload document', { exact: true }).setInputFiles({ name: 'project-brief.pdf', mimeType: 'application/pdf', buffer });
    const uploaded = await uploadResponse;
    expect(uploaded.status()).toBe(201);
    const result = await uploaded.json(); id = result.document.id;
    expect(result.document.pageCount).toBe(2);
    expect(result.passages.map((source: { document: { page: number } }) => source.document.page)).toEqual([1, 2]);
    await expect(page.locator('.cl-document-passages .cl-passage')).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Use passages', exact: true })).toBeDisabled();
    await page.getByLabel('Search passages').fill('2030-05-19');
    await expect(page.locator('.cl-document-passages .cl-passage')).toHaveCount(1);
    await page.getByLabel('Filter by page').selectOption('1');
    await expect(page.getByText('No passages match this search or page.')).toBeVisible();
    await page.getByLabel('Search passages').fill('');
    await page.getByLabel('Filter by page').selectOption('all');
    await page.getByRole('checkbox', { name: 'Select passage 1 from project-brief.pdf', exact: true }).check();
    const accessibility = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(accessibility.violations.map(violation => ({ id: violation.id, nodes: violation.nodes.map(node => ({ target: node.target, summary: node.failureSummary })) }))).toEqual([]);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.screenshot({ path: 'test-results/documents-desktop.png', fullPage: true });
    await page.getByRole('button', { name: 'Use 1 passage', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Workbench');
    const previewResponse = page.waitForResponse(response => response.url().endsWith('/api/preview'));
    await page.getByRole('button', { name: 'Preview request', exact: true }).click();
    const { snapshot } = await (await previewResponse).json();
    expect(snapshot.sources).toHaveLength(1);
    expect(snapshot.sources[0].document.id).toBe(id);
    expect(snapshot.sources[0].document.page).toBe(1);
    await expect(page.getByLabel('Preview request JSON')).toContainText('CEDAR-731');
    await expect(page.getByLabel('Preview request JSON')).not.toContainText('2030-05-19');
    await page.getByRole('link', { name: 'Documents', exact: true }).click();
    await page.reload();
    await expect(page.locator('.cl-reader-header h3')).toHaveText('project-brief.pdf');
    await expect(page.getByRole('checkbox', { name: 'Select passage 1 from project-brief.pdf', exact: true })).not.toBeChecked();
    const duplicateResponse = page.waitForResponse(response => response.url().endsWith('/api/documents') && response.request().method() === 'POST');
    await page.getByLabel('Upload document', { exact: true }).setInputFiles({ name: 'project-brief.pdf', mimeType: 'application/pdf', buffer });
    const duplicate = await duplicateResponse;
    expect(duplicate.status()).toBe(200);
    expect((await duplicate.json()).duplicate).toBe(true);
    await expect(page.locator('.cl-document-file')).toHaveCount(1);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const chooserPromise = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Choose file', exact: true }).click();
    const mobileUpload = page.waitForResponse(response => response.url().endsWith('/api/documents') && response.request().method() === 'POST');
    await (await chooserPromise).setFiles({ name: 'project-brief.pdf', mimeType: 'application/pdf', buffer });
    expect((await mobileUpload).status()).toBe(200);
    await expect(page.getByRole('button', { name: 'Choose file', exact: true })).toBeEnabled();
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.screenshot({ path: 'test-results/documents-mobile.png', fullPage: true });
    await page.getByRole('button', { name: 'Remove project-brief.pdf', exact: true }).click();
    await page.getByRole('button', { name: 'Remove document', exact: true }).click();
    await expect(page.locator('.cl-document-file')).toHaveCount(0);
    const invalid = await request.post('/api/generate', { data: { snapshotId: snapshot.id } });
    expect(invalid.status()).toBe(409);
    expect((await invalid.json()).error.code).toBe('CONTEXT_CHANGED');
  } finally { if (id) await request.delete('/api/documents', { data: { id } }); }
});

test('passage selection exposes and enforces the actual context budget', async ({ page, request }) => {
  let id = '';
  try {
    await page.goto('/#documents');
    await expect(page.getByRole('button', { name: 'Choose file', exact: true })).toBeEnabled();
    const response = page.waitForResponse(response => response.url().endsWith('/api/documents') && response.request().method() === 'POST');
    await page.getByLabel('Upload document', { exact: true }).setInputFiles({ name: 'long-notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Project Lark notes. ' + 'context '.repeat(600)) });
    id = (await (await response).json()).document.id;
    const passages = page.getByRole('checkbox', { name: /^Select passage / });
    for (let index = 0; index < 3; index++) await passages.nth(index).check();
    await expect(page.getByRole('button', { name: 'Use 3 passages', exact: true })).toBeDisabled();
    await expect(page.locator('.cl-document-selection')).toContainText('3,000-byte limit');
    await passages.nth(1).uncheck(); await passages.nth(2).uncheck();
    await expect(page.getByRole('button', { name: 'Use 1 passage', exact: true })).toBeEnabled();
  } finally { if (id) await request.delete('/api/documents', { data: { id } }); }
});

test('document drop zone imports Markdown safely and rejects empty, unsupported and unreadable files', async ({ page, request }) => {
  const ids: string[] = [];
  try {
    await page.goto('/#documents');
    await expect(page.getByRole('button', { name: 'Choose file', exact: true })).toBeEnabled();
    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(['# Research notes\n\nA local café project. <script>window.uploadExecuted=true</script>'], 'research.md', { type: 'text/markdown' }));
      return data;
    });
    const uploadedResponse = page.waitForResponse(response => response.url().endsWith('/api/documents') && response.request().method() === 'POST');
    await page.getByRole('region', { name: 'Document upload', exact: true }).dispatchEvent('drop', { dataTransfer: transfer });
    const result = await (await uploadedResponse).json(); ids.push(result.document.id);
    await expect(page.locator('.cl-passage p')).toContainText('café project. <script>');
    expect(await page.evaluate(() => (window as typeof window & { uploadExecuted?: boolean }).uploadExecuted)).toBeUndefined();
    await page.getByLabel('Upload document', { exact: true }).setInputFiles({ name: 'bad.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('bad') });
    await expect(page.locator('.cl-documents').getByRole('alert')).toContainText('Choose a PDF');
    await page.getByLabel('Upload document', { exact: true }).setInputFiles({ name: 'empty.txt', mimeType: 'text/plain', buffer: Buffer.from('') });
    await expect(page.locator('.cl-documents').getByRole('alert')).toContainText('empty');
    await page.getByLabel('Upload document', { exact: true }).setInputFiles({ name: 'scanned.pdf', mimeType: 'application/pdf', buffer: pdfFixture([[]]) });
    await expect(page.locator('.cl-documents').getByRole('alert')).toContainText('No selectable text');
    await expect(page.locator('.cl-document-file')).toHaveCount(1);
  } finally { for (const id of ids) await request.delete('/api/documents', { data: { id } }); }
});
