import type { ContextSource } from "./context";
import { WorkbenchError } from "./errors";

export type StructuredFact = Readonly<{ subject: string; field: string; value: string }>;
export type ConflictChoice = Readonly<{ key: string; sourceId: string; sourceVersion: number }>;
export type FactConflict = Readonly<{
  key: string; subject: string; field: string; sources: readonly ContextSource[];
}>;
export type ConflictResolution = Readonly<{
  key: string; subject: string; field: string;
  chosenSourceId: string; chosenSourceVersion: number; chosenValue: string;
  consideredSources: readonly ContextSource[]; excludedSourceIds: readonly string[];
}>;

export const FACT_LABEL_LIMIT = 80;
export const FACT_VALUE_LIMIT = 160;
const clean = (value: string) => value.normalize("NFC").trim().replace(/\s+/gu, " ");
// Labels ignore case and repeated whitespace. Values preserve case and punctuation.
export const factKey = (fact: StructuredFact) => JSON.stringify([clean(fact.subject).toLowerCase(), clean(fact.field).toLowerCase()]);
export const factValue = (fact: StructuredFact) => clean(fact.value);

export function validateFact(value: unknown): StructuredFact | undefined {
  if (value === undefined || value === null) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new WorkbenchError("INVALID_FACT", "Enter a subject, field, and one value for this fact.", 400);
  const object = value as Record<string, unknown>;
  if (Object.keys(object).some(key => !["subject", "field", "value"].includes(key))) throw new WorkbenchError("INVALID_FACT", "The fact contains unsupported fields.", 400);
  const fields: Record<string, string> = {};
  for (const key of ["subject", "field", "value"] as const) {
    const item = object[key];
    const limit = key === "value" ? FACT_VALUE_LIMIT : FACT_LABEL_LIMIT;
    if (typeof item !== "string" || !clean(item) || Array.from(clean(item)).length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(item)) {
      throw new WorkbenchError("INVALID_FACT", `Fact ${key} must contain 1–${limit} characters of text.`, 400);
    }
    fields[key] = clean(item);
  }
  return Object.freeze({ subject: fields.subject, field: fields.field, value: fields.value });
}

export function factContent(fact: StructuredFact): string {
  return `${fact.subject} — ${fact.field}: ${fact.value}`;
}

export function findConflicts(sources: readonly ContextSource[]): readonly FactConflict[] {
  const groups = new Map<string, ContextSource[]>();
  for (const source of sources) {
    if (!source.fact) continue;
    const key = factKey(source.fact);
    const group = groups.get(key) ?? [];
    group.push(source);
    groups.set(key, group);
  }
  return Object.freeze([...groups.entries()].filter(([, group]) => new Set(group.map(source => factValue(source.fact!))).size > 1)
    .map(([key, group]) => Object.freeze({ key, subject: group[0].fact!.subject, field: group[0].fact!.field, sources: Object.freeze(group) })));
}

export function validChoice(conflict: FactConflict, choice: ConflictChoice | undefined): ContextSource | undefined {
  return choice?.key === conflict.key ? conflict.sources.find(source => source.id === choice.sourceId && source.version === choice.sourceVersion) : undefined;
}

export function excludedByChoices(conflicts: readonly FactConflict[], choices: readonly ConflictChoice[]): Set<string> {
  const excluded = new Set<string>();
  for (const conflict of conflicts) {
    const winner = validChoice(conflict, choices.find(choice => choice.key === conflict.key));
    if (winner) conflict.sources.filter(source => factValue(source.fact!) !== factValue(winner.fact!)).forEach(source => excluded.add(source.id));
  }
  return excluded;
}

export function resolveConflicts(sources: readonly ContextSource[], input: unknown): {
  sources: readonly ContextSource[]; resolutions: readonly ConflictResolution[];
} {
  const conflicts = findConflicts(sources);
  const choices: ConflictChoice[] = [];
  if (input !== undefined) {
    if (!Array.isArray(input) || input.length > sources.length) throw new WorkbenchError("INVALID_RESOLUTION", "Review the conflict choices and preview again.", 400);
    for (const item of input) {
      if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).some(key => !["key", "sourceId", "sourceVersion"].includes(key)) || typeof item.key !== "string" || typeof item.sourceId !== "string" || !Number.isSafeInteger(item.sourceVersion) || item.sourceVersion < 1 || choices.some(choice => choice.key === item.key)) {
        throw new WorkbenchError("INVALID_RESOLUTION", "Review the conflict choices and preview again.", 400);
      }
      const conflict = conflicts.find(conflict => conflict.key === item.key);
      if (!conflict || !validChoice(conflict, item)) throw new WorkbenchError("STALE_RESOLUTION", "A conflict choice no longer matches the selected source versions. Reload sources and resolve it again.", 409);
      choices.push(item);
    }
  }
  if (conflicts.some(conflict => !choices.some(choice => choice.key === conflict.key))) {
    throw new WorkbenchError("UNRESOLVED_CONFLICT", "Selected facts disagree. Choose a value, edit a fact, or exclude competing sources before previewing or generating.", 409);
  }
  const excluded = excludedByChoices(conflicts, choices);
  const resolutions = conflicts.map(conflict => {
    const chosen = validChoice(conflict, choices.find(choice => choice.key === conflict.key))!;
    return Object.freeze({ key: conflict.key, subject: conflict.subject, field: conflict.field,
      chosenSourceId: chosen.id, chosenSourceVersion: chosen.version, chosenValue: chosen.fact!.value,
      consideredSources: Object.freeze([...conflict.sources]),
      excludedSourceIds: Object.freeze(conflict.sources.filter(source => excluded.has(source.id)).map(source => source.id)),
    });
  });
  return { sources: Object.freeze(sources.filter(source => !excluded.has(source.id))), resolutions: Object.freeze(resolutions) };
}
