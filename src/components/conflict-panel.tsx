'use client';

import { validChoice, type ConflictChoice, type ConflictResolution, type FactConflict } from '@/lib/conflicts';

export function ConflictPanel({ conflicts, choices, disabled, onChoose, onUndo }: {
  conflicts: readonly FactConflict[];
  choices: readonly ConflictChoice[];
  disabled: boolean;
  onChoose: (choice: ConflictChoice) => void;
  onUndo: (key: string) => void;
}) {
  if (!conflicts.length) return null;
  return <section className="cl-conflicts" aria-labelledby="conflict-heading">
    <h2 id="conflict-heading">Review conflicting facts</h2>
    <p>These selected facts give different values for the same subject and field. Choose a source to use its value, or edit or exclude the competing facts. This choice applies to this request.</p>
    {conflicts.map(conflict => {
      const chosen = validChoice(conflict, choices.find(choice => choice.key === conflict.key));
      return <fieldset className="cl-conflict-group" key={conflict.key} disabled={disabled}>
        <legend>{conflict.subject} · {conflict.field}</legend>
        {conflict.sources.map(source => <label className="cl-conflict-option" key={source.id}>
          <input type="radio" name={`conflict-${conflict.key}`} checked={chosen?.id === source.id} onChange={() => onChoose({ key: conflict.key, sourceId: source.id, sourceVersion: source.version })} />
          <span><strong>{source.fact!.value}</strong><span>{source.title} · v{source.version}</span><small>{source.provenance.origin} · {source.provenance.location}</small></span>
        </label>)}
        {chosen ? <div className="cl-conflict-choice"><p role="status">Using {chosen.fact!.value}. Sources with competing values are excluded from the request.</p><button type="button" className="cl-text-button" onClick={() => onUndo(conflict.key)}>Undo choice</button></div> : <p className="cl-conflict-required" role="status">Choose a value before previewing.</p>}
      </fieldset>;
    })}
  </section>;
}

export function ResolutionRecord({ resolutions }: { resolutions?: readonly ConflictResolution[] }) {
  if (!resolutions?.length) return null;
  return <div className="cl-resolution-record">
    <h3>Conflict decisions saved with this request</h3>
    <p>Excluded alternatives below are kept for the audit record. They are not sent to Ollama.</p>
    {resolutions.map(resolution => <details key={resolution.key}>
      <summary>{resolution.subject} · {resolution.field}: {resolution.chosenValue}</summary>
      <ul>{resolution.consideredSources.map(source => <li key={source.id}>
        <strong>{source.fact?.value}</strong> — {source.title} · v{source.version} · {resolution.excludedSourceIds.includes(source.id) ? 'Excluded by choice' : 'Sent'}
        <small>{source.provenance.origin} · {source.provenance.location}</small>
      </li>)}</ul>
    </details>)}
  </div>;
}
