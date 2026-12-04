# ContextLens: Making LLM Context Visible, Controllable, and Conflict-Aware

ContextLens is a local HCI research prototype for inspecting and controlling the context an AI assistant receives. A user can see which memories, conversation excerpts, and document passages are selected, change them before generation, and compare how the resulting answers differ. This repository contains the ContextLens interface evaluated in the study. It uses Next.js, React, TypeScript, SQLite, and Gemma 3 4B through Ollama.

## Run locally

You need Node.js **22.13 or newer**, npm, and Ollama. Open the Ollama desktop app or run `ollama serve` in a separate terminal. Run the setup commands from the repository root.

```sh
ollama pull gemma3:4b
npm ci
npm run dev
```

Open [ContextLens](http://127.0.0.1:3000). The app calls Ollama at `127.0.0.1:11434`. The initial model and dependency downloads need an internet connection. Inference and SQLite storage run locally without an API key. To run the production build, use `npm run build` followed by `npm start`.

## Try the prototype

1. In **Workbench**, keep the default question about Project Lark's access phrase. Preview the request and generate an answer with **Saved memory** selected. The expected response is `CEDAR-731`.
2. Exclude **Saved memory**, preview the updated request, and generate again. The expected response is `UNKNOWN`. The preview lets you verify that the phrase was removed from the model input, even if the model gives an unexpected answer.
3. Open **Comparisons** and choose the two saved answers as the baseline and variation. Inspect their requests and responses side by side, including source changes and whether recorded generation controls match.
4. Try **Context X-Ray** and select **Load X-Ray demo** for a baseline plus one run per source exclusion. In **Documents**, try a small PDF with selectable text, a TXT file, or a Markdown file. Select a passage to include it in the next request.

The bundled scenarios use fictional data. Conflict resolution applies to structured facts with the same subject and field. Uploaded documents are available as selectable passages and are never automatically added to a request. Scanned PDFs need text recognition before upload.

## Code structure

| Path | Responsibility |
| --- | --- |
| `src/app/` | Next.js pages, layout, shared styles, and API routes. The routes expose document import, sources, request previews, generation, history, comparisons, scans, scenarios, and model health. |
| `src/components/` | React screens for Workbench, memory editing, document reading, Context X-Ray, and side-by-side comparisons. |
| `src/lib/context.ts`, `src/lib/conflicts.ts` | Build the model request from selected sources and detect conflicting structured facts. |
| `src/lib/workbench-service.ts` | Coordinate previews and generation. Generation validates the preview and sends its saved request. |
| `src/lib/ollama.ts`, `src/lib/database.ts` | Call the local Ollama API and persist source versions, request snapshots, answers, comparisons, and scans in SQLite. |
| `src/lib/documents.ts`, `src/lib/document-upload.ts`, `src/lib/document-parser.ts` | Validate uploads, extract text, and turn documents into passages with provenance. |
| `src/lib/comparison.ts`, `src/lib/scan.ts` | Compute source differences and validate the controls for comparisons and source-removal scans. |
| `src/lib/seeds.ts`, `src/lib/experiments.ts` | Provide fictional sources and repeatable demo scenarios. |
| `scripts/` | PDF extraction worker, Ollama diagnostic, and restart/persistence test. |
| `src/lib/*.test.ts`, `tests/` | Vitest tests and Playwright browser tests, with programmatically generated fixtures. |

The main request flow is **select sources → resolve structured conflicts → preview → generate → compare**. The preview records which source versions and model settings are selected. A completed answer retains that snapshot, allowing a user to inspect an earlier result after editing a memory or changing a source selection.

## Verify the setup

```sh
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

With Ollama running and `gemma3:4b` downloaded, run the live checks.

```sh
npm run test:ollama -- --repeat=5
OLLAMA_LIVE=1 npm run test:e2e
npm run test:persistence
```

The browser tests start a separate instance on port `3100` with a temporary database. Local app data lives in `.contextlens/contextlens.sqlite` by default. Earlier answers retain the source text they used when a memory or document is removed from future selections. Keep the database, exports, and any uploaded study materials outside version control.
