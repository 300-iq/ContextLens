# ContextLens: Making LLM Context Visible, Controllable, and Conflict-Aware

When an AI assistant gives an unexpected answer, it can be hard to tell whether an old memory, a conflicting fact, or an unrelated document was involved. ContextLens is a local HCI research prototype that lets people inspect the model's inputs, repair the context, and compare the resulting answers.

[Run locally](#run-locally) · [Try the demo](#try-the-demo) · [Code structure](#code-structure)

![Context X-Ray results comparing a baseline with three source-removal runs](docs/images/context-xray.png)

*In this live demo, the answer changes from `CEDAR-731` to `UNKNOWN` when the access-phrase memory is excluded.*

## Run locally

You'll need **Node.js 22.13 or newer**, npm, and Ollama. Open the Ollama desktop app or run `ollama serve` in a separate terminal. From the repository root, run the following commands.

```sh
ollama pull gemma3:4b
npm ci
npm run dev
```

Open [the local app](http://127.0.0.1:3000) and check for **Ollama connected**. ContextLens uses Next.js, React, TypeScript, and SQLite, with Gemma 3 4B served by Ollama on `127.0.0.1:11434`. The first dependency and model downloads need internet access. Model inference runs locally and needs no API key.

For a production build, run `npm run build` followed by `npm start`.

## Try the demo

1. Open **Context X-Ray** and select **Load X-Ray demo**. The fictional scenario asks for Project Lark's access phrase and selects a conversation excerpt, a project brief, and a saved memory containing the phrase.
2. Select **Review X-Ray requests**. The matrix shows a baseline with all three sources and three variants that each omit one source.
3. Select **Start X-Ray scan** to generate all four answers with the same question, model, and settings. Use **Present X-Ray** to see the results together.
4. Select **Inspect** on the row that removes the saved memory. The comparison shows the two answers, the excluded source text, and whether the generation controls matched. You can expand either request to inspect its inputs.

![Side-by-side comparison of CEDAR-731 and UNKNOWN showing the excluded memory below the answers](docs/images/answer-comparison.png)

### Use a document passage

In **Documents**, upload a text-based PDF, TXT, or Markdown file. Select the passage you need and use it in **Workbench**. The request preview shows the selected passage and its source, including its page number for PDFs. Scanned PDFs need text recognition before upload.

![Document reader showing two PDF passages with just the handoff passage selected](docs/images/document-passages.png)

### Resolve conflicting facts

In **Workbench**, open **Load an example** and choose **Two sources. One decision.** The two saved facts give different launch dates for Project Lark. Choose the revised date, `2030-05-19`, then preview and generate the answer. The saved decision shows which value was sent and which alternative was excluded.

![Saved conflict decision showing the revised launch date and the excluded original date](docs/images/conflict-decision.png)

## How it works

1. **Select context.** Choose conversation excerpts, versioned memories, and document passages. When selected structured facts share a subject and field but disagree on the value, ContextLens requires a resolution before previewing.
2. **Review the request.** The server saves the exact Ollama request, source versions, generation settings, and a request hash. Generation uses that saved request after validation.
3. **Compare saved runs.** SQLite retains completed answers with their original requests, even after source edits. Comparisons show changes to the supplied context and the observed answers.

Conflict detection is limited to structured facts. The X-Ray scan measures observed answer changes for the runs shown. Local data is saved in `.contextlens/contextlens.sqlite` by default, and historical answers retain the text they used when a source is removed from future requests.

## Code structure

| Path | Responsibility |
| --- | --- |
| [`src/app/`](src/app/) | Next.js pages, layout, styles, and route handlers for sources, previews, generation, history, and demo scenarios. |
| [`src/components/`](src/components/) | React views for Workbench, document reading, Context X-Ray, and side-by-side comparisons. |
| [`context.ts`](src/lib/context.ts), [`conflicts.ts`](src/lib/conflicts.ts) | Build the model request from selected source versions and detect conflicting structured facts. |
| [`workbench-service.ts`](src/lib/workbench-service.ts) | Coordinate request preview, validation, generation, and saving the completed answer. |
| [`ollama.ts`](src/lib/ollama.ts), [`database.ts`](src/lib/database.ts) | Connect to local Gemma inference and persist source versions, requests, answers, and saved experiments. |
| [`document-upload.ts`](src/lib/document-upload.ts), [`document-parser.ts`](src/lib/document-parser.ts), [`documents.ts`](src/lib/documents.ts) | Validate imports, extract text, and preserve passage and page references. |
| [`comparison.ts`](src/lib/comparison.ts), [`scan.ts`](src/lib/scan.ts) | Compute answer and context differences and check the controls for source-removal scans. |
| [`seeds.ts`](src/lib/seeds.ts), [`experiments.ts`](src/lib/experiments.ts) | Provide fictional sources and repeatable demo scenarios. |
| [`scripts/`](scripts/), [`tests/`](tests/) | PDF extraction worker, live diagnostics, persistence checks, and Playwright browser tests. Vitest unit tests sit alongside the modules in `src/lib/`. |

## Verify the setup

Run the static checks and unit tests with `npm run lint`, `npm run typecheck`, and `npm test`. To test the production build in Chromium, run the commands below.

```sh
npm run build
npx playwright install chromium
npm run test:e2e
```

With Ollama running and `gemma3:4b` installed, use `npm run test:ollama` for a quick model check, `OLLAMA_LIVE=1 npm run test:e2e` for live browser tests, and `npm run test:persistence` to check that saved records survive a restart. The browser tests launch a separate app instance on port `3100` with a temporary database.
