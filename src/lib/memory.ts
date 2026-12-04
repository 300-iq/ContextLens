import { WorkbenchError } from "./errors";
import { factContent, validateFact } from "./conflicts";

export type MemoryInput = { title: unknown; content?: unknown; fact?: unknown };

export const MAX_MEMORY_TITLE_LENGTH = 80;
export const MAX_MEMORY_BYTES = 1200;
export const MAX_ACTIVE_MEMORIES = 50;

export function validateMemory(input: MemoryInput) {
  if (typeof input.title !== "string" || !input.title.trim() || Array.from(input.title.trim()).length > MAX_MEMORY_TITLE_LENGTH) {
    throw new WorkbenchError("INVALID_MEMORY", "Give the memory a title of 1–80 characters.", 400);
  }
  const fact = validateFact(input.fact);
  const content = fact ? factContent(fact) : input.content;
  if (typeof content !== "string" || !content.trim() || new TextEncoder().encode(content.trim()).byteLength > MAX_MEMORY_BYTES) {
    throw new WorkbenchError("INVALID_MEMORY", "Enter memory text of 1–1,200 UTF-8 bytes. Keep it to a short factual note.", 400);
  }
  return { title: input.title.trim(), content: content.trim(), fact };
}

export function validateVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new WorkbenchError("INVALID_VERSION", "Reload the sources before editing this memory.", 400);
  }
  return value;
}
