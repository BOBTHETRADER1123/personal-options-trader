import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CircleHelp } from 'lucide-react';
import { GLOSSARY, glossaryTerm } from './glossary';

/** Compact, keyboard-accessible definitions that do not change table geometry. */
export default function TermHelp({ term, children }: { term: string; children?: ReactNode }) {
  const definition = glossaryTerm(term);
  const id = useId();
  const details = useRef<HTMLDetailsElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 16, top: 16 });

  function close(focus = false) {
    if (details.current) details.current.open = false;
    setOpen(false);
    if (focus) details.current?.querySelector('summary')?.focus();
  }

  useEffect(() => {
    if (!open) return;
    const onOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!details.current?.contains(target) && !popup.current?.contains(target)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close(true);
      }
    };
    const onMove = () => close();
    document.addEventListener('pointerdown', onOutside);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      document.removeEventListener('pointerdown', onOutside);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [open]);

  if (!definition) return <>{children || term}</>;
  return <>
    <details className="term-help" ref={details} onToggle={(event) => {
      const visible = event.currentTarget.open;
      setOpen(visible);
      if (visible) {
        const rect = event.currentTarget.getBoundingClientRect();
        const width = Math.min(300, window.innerWidth - 32);
        const left = Math.max(16, Math.min(window.innerWidth - width - 16, rect.left + rect.width / 2 - width / 2));
        const top = Math.max(16, Math.min(window.innerHeight - 240, rect.bottom + 10));
        setPosition({ left, top });
      }
    }}>
      <summary aria-label={`Explain ${definition.label}`} aria-controls={id} aria-expanded={open}>
        {children || definition.label}<CircleHelp size={13} aria-hidden="true" />
      </summary>
    </details>
    {open && typeof document !== 'undefined' && createPortal(
      <div ref={popup} id={id} role="note" className="term-help-popup" style={position}>
        <strong>{definition.label}</strong>
        <p>{definition.meaning}</p>
        {definition.note && <p className="muted">{definition.note}</p>}
        <button type="button" className="text-btn" onClick={() => close(true)} aria-label={`Close explanation of ${definition.label}`}>Close explanation</button>
      </div>, document.body)}
  </>;
}

export function Glossary() {
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const terms = GLOSSARY.filter((term) => `${term.label} ${term.meaning} ${term.note || ''}`.toLowerCase().includes(query));
  return <section className="phase-zero glossary">
    <p className="muted">These explanations describe the paper-trading display. Missing market data stays missing.</p>
    <label>Find an option term<input type="search" value={search} maxLength={120} onChange={(event) => setSearch(event.target.value)} placeholder="Search OI, Greeks, margin…" /></label>
    <dl>{terms.map((term) => <div key={term.key}><dt>{term.label}</dt><dd>{term.meaning}{term.note && <p className="muted">{term.note}</p>}</dd></div>)}</dl>
    {!terms.length && <p>No matching term.</p>}
  </section>;
}
