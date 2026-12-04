'use client';

import { useId } from 'react';
import { ArrowUpRight, BookOpen, FileText, MessageSquare, ScanEye } from 'lucide-react';
import type { ContextSource } from '@/lib/context';

/** A decorative topology of the actual selected inputs; never an attention map. */
export function ContextLens({ sources, selectedIds, generating }: { sources: readonly ContextSource[]; selectedIds: readonly string[]; generating: boolean }) {
  const id = useId().replace(/:/g, '');
  const groups = [
    { kind: 'conversation', label: 'Conversation', icon: MessageSquare },
    { kind: 'memory', label: 'Saved memory', icon: BookOpen },
    { kind: 'document', label: 'Documents', icon: FileText },
  ] as const;
  return <div className={`cl-lens-scene ${generating ? 'is-generating' : ''}`}>
    <div className="cl-lens-coordinate" aria-hidden="true"><span>CTX / 01</span><span>LOCAL INFERENCE</span></div>
    <svg className="cl-lens-art" viewBox="0 0 560 370" fill="none" aria-hidden="true">
      <defs>
        <radialGradient id={`${id}-fill`}><stop stopColor="#7cf2d0" stopOpacity=".13" /><stop offset=".75" stopColor="#43c5b0" stopOpacity=".05" /><stop offset="1" stopColor="#43c5b0" stopOpacity="0" /></radialGradient>
        <linearGradient id={`${id}-line`} x1="170" y1="50" x2="400" y2="320" gradientUnits="userSpaceOnUse"><stop stopColor="#b8ffdf" /><stop offset=".48" stopColor="#67d9c6" /><stop offset="1" stopColor="#417fb5" stopOpacity=".25" /></linearGradient>
      </defs>
      <path className="cl-lens-trace" d="M110 94H170L210 132M102 273H170L209 239M444 90H390L354 133" stroke="#6e8d9a" strokeOpacity=".5" strokeDasharray="3 5" />
      <circle cx="280" cy="185" r="170" stroke="#8bc9c0" strokeOpacity=".08" />
      <circle cx="280" cy="185" r="149" stroke="#8bc9c0" strokeOpacity=".2" strokeDasharray="1 8" />
      <path d="M175 80A149 149 0 0 1 385 80M385 290A149 149 0 0 1 175 290" stroke="#88e6ca" strokeOpacity=".6" />
      <circle cx="280" cy="185" r="126" fill={`url(#${id}-fill)`} />
      <g className="cl-lens-globe" stroke={`url(#${id}-line)`} strokeWidth=".7">
        <circle cx="280" cy="185" r="118" />
        {[21, 45, 68, 88, 106].map(radius => <ellipse key={radius} cx="280" cy="185" rx={radius} ry="118" opacity=".7" />)}
        {[21, 45, 68, 88, 106].map(radius => <ellipse key={radius} cx="280" cy="185" rx="118" ry={radius} opacity=".55" />)}
        <path d="M162 185H398M280 67V303" opacity=".7" />
      </g>
      <g className="cl-lens-satellite"><circle cx="280" cy="36" r="4" fill="#98f9d5" /><circle cx="280" cy="36" r="9" stroke="#98f9d5" strokeOpacity=".18" /></g>
      <circle cx="196" cy="102" r="3" fill="#b4a4f7" /><circle cx="389" cy="230" r="3" fill="#f0c28b" />
      <path d="M280 6V16M280 354V364M100 185H110M450 185H460" stroke="#759ca0" strokeOpacity=".7" />
    </svg>
    <a className="cl-lens-core" href="#live-context" aria-label="Inspect request pipeline"><ScanEye size={30} strokeWidth={1.3} aria-hidden="true" /><span>CONTEXT LENS</span><ArrowUpRight size={12} aria-hidden="true" /></a>
    {groups.map(({ kind, label, icon: Icon }) => {
      const included = sources.filter(source => source.kind === kind && selectedIds.includes(source.id)).length;
      return <a className={`cl-lens-node ${kind} ${included ? 'is-active' : ''}`} href="#context-heading" key={kind}><span className="cl-lens-node-icon"><Icon size={14} aria-hidden="true" /></span><span><strong>{label}</strong><small>{included} {included === 1 ? 'source' : 'sources'} selected</small></span><span className="cl-lens-node-dot" /></a>;
    })}
    <div className="cl-lens-caption"><span className="cl-signal-dot" /><span>{generating ? 'Processing reviewed context' : 'Your inputs. Made visible.'}</span><span>LIVE</span></div>
  </div>;
}
