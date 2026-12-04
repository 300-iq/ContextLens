'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, GitCompareArrows, ScanEye, X } from 'lucide-react';
import { compareRuns } from '@/lib/comparison';
import type { GenerationRun } from '@/lib/types';

export function PresentationView({ baseline, variation, onClose }: { baseline: GenerationRun; variation: GenerationRun; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [slide, setSlide] = useState<'result' | 'evidence'>('result');
  const analysis = compareRuns(baseline, variation);
  const changed = analysis.sources.filter(source => source.status !== 'unchanged');
  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { dialog?.close(); document.body.style.overflow = previous; };
  }, []);
  return <dialog ref={dialogRef} className="cl-presentation" aria-labelledby="presentation-heading" onCancel={onClose} onKeyDown={event => { if (event.key === 'ArrowRight') setSlide('evidence'); if (event.key === 'ArrowLeft') setSlide('result'); }}>
    <header className="cl-presentation-header"><span><ScanEye size={23} aria-hidden="true" />ContextLens<span className="cl-presentation-label">EXPERIMENT REVEAL</span></span><button className="cl-presentation-close" type="button" onClick={onClose} aria-label="Close presentation"><X size={20} aria-hidden="true" /><span>Close</span></button></header>
    <nav className="cl-presentation-nav" aria-label="Presentation slides"><button type="button" aria-pressed={slide === 'result'} onClick={() => setSlide('result')}>01 <span>The result</span></button><button type="button" aria-pressed={slide === 'evidence'} onClick={() => setSlide('evidence')}>02 <span>The evidence</span></button></nav>
    <div className="cl-presentation-body">
      <p className="cl-presentation-eyebrow">{slide === 'result' ? baseline.snapshot.prompt === variation.snapshot.prompt ? 'ONE QUESTION. TWO RECORDED ANSWERS.' : 'TWO QUESTIONS. TWO RECORDED ANSWERS.' : 'EVERY ANSWER HAS A PAPER TRAIL.'}</p>
      <h2 id="presentation-heading">{slide === 'result' ? analysis.answerChanged ? changed.length ? 'A small change. A different answer.' : 'Two requests. A different answer.' : 'Two requests. The same answer.' : 'Here’s what actually changed.'}</h2>
      <p className="cl-presentation-question">{baseline.snapshot.prompt}</p>
      {baseline.snapshot.prompt !== variation.snapshot.prompt && <p className="cl-presentation-warning">Variation question: {variation.snapshot.prompt}</p>}
      {slide === 'result' ? <div className="cl-presentation-pair">{[baseline, variation].map((run, index) => <article key={run.id} className={index ? 'is-variation' : ''}><header><span className="cl-presentation-letter">{index ? 'B' : 'A'}</span><span>{index ? 'VARIATION' : 'BASELINE'}</span><span>Answer {String(run.sequence).padStart(2, '0')}</span></header><p className="cl-presentation-answer">{run.answer}</p><footer><span>{run.snapshot.sources.length} {run.snapshot.sources.length === 1 ? 'source' : 'sources'}</span><span>{run.snapshot.inputBytes.toLocaleString()} bytes</span><span>{(run.durationMs / 1000).toFixed(2)}s</span></footer></article>)}<span className="cl-presentation-pair-arrow"><ArrowRight size={25} aria-hidden="true" /></span></div> : <div className="cl-presentation-evidence">{changed.length ? changed.map(change => <article key={change.id}><span className={`cl-evidence-status ${change.status}`}>{change.status === 'removed' ? 'EXCLUDED' : change.status.toUpperCase()}</span><h3>{change.after?.title ?? change.before?.title}</h3><div><p><span>BASELINE {change.before ? `· v${change.before.version}` : ''}</span>{change.before?.content ?? 'Not included'}</p><ArrowRight size={18} aria-hidden="true" /><p><span>VARIATION {change.after ? `· v${change.after.version}` : ''}</span>{change.after?.content ?? 'Not sent to the model'}</p></div></article>) : <p>The same source versions were sent in both requests.</p>}</div>}
      <div className={`cl-presentation-proof ${analysis.controlsMatch ? '' : 'is-mixed'}`}><span>{analysis.controlsMatch ? <Check size={16} aria-hidden="true" /> : <GitCompareArrows size={16} aria-hidden="true" />}{analysis.controlsMatch ? 'Generation controls match' : 'Other conditions differ or are unavailable'}</span><p>{analysis.controlsMatch ? 'Question, model, instructions, and settings held constant.' : analysis.controls.filter(control => !control.matches).map(control => control.label).join(' · ')}</p></div>
    </div>
    <footer className="cl-presentation-footer"><p>Recorded inputs and outputs. This does not prove model attention or causality.</p><span>{slide === 'result' ? '01' : '02'} / 02 <span>← → to navigate · Esc to close</span></span></footer>
  </dialog>;
}
