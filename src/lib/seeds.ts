import type { ContextSource } from "./context";

export const DEFAULT_PROMPT = "What is Project Lark's access phrase?";

// These are fictional sources for the first, repeatable context-selection task.
// A source version changes whenever any of its text or provenance changes.
export const SEEDED_SOURCES: readonly ContextSource[] = Object.freeze([
  Object.freeze({
    id: "conversation-lark",
    version: 1,
    kind: "conversation" as const,
    title: "Recent conversation",
    content:
      "I am preparing a short project handover for Project Lark. Keep answers concise.",
    provenance: Object.freeze({
      origin: "Fictional Project Lark scenario",
      location: "Conversation · message 1",
    }),
  }),
  Object.freeze({
    id: "memory-lark-phrase",
    version: 1,
    kind: "memory" as const,
    title: "Saved memory",
    content: "Project Lark's access phrase is CEDAR-731.",
    provenance: Object.freeze({
      origin: "Fictional Project Lark scenario",
      location: "Memory · project access note",
    }),
  }),
  Object.freeze({
    id: "document-lark-brief",
    version: 1,
    kind: "document" as const,
    title: "Project brief",
    content:
      "Project Lark is a prototype for organizing a team handover. Its brief uses three sections: overview, open questions, and next steps.",
    provenance: Object.freeze({
      origin: "Fictional Project Lark scenario",
      location: "Project brief · passage 1",
    }),
  }),
]);
