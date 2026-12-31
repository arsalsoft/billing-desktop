import { useEffect, useRef, useState, type ReactNode } from 'react';
import { formatAmount } from '../../../shared/format';
import { Kbd, useShowShortcuts } from '../shortcut-labels';
import { CAN } from '../platform';
import { PrivacyButton } from '../privacy';

/** Money for display: "Rs 1,234.50". */
export function Money({ paise, className, sign }: { paise: number; className?: string; sign?: boolean }) {
  return (
    <span className={`money ${className ?? ''} ${sign && paise < 0 ? 'neg' : ''}`}>
      <small>Rs</small> {formatAmount(paise)}
    </span>
  );
}

/** Balance with words: to collect (party owes) / to pay (shop owes). */
export function Balance({ paise }: { paise: number }) {
  if (paise === 0) return <span className="bal bal-zero">Settled</span>;
  return (
    <span className={paise > 0 ? 'bal bal-collect' : 'bal bal-pay'}>
      <Money paise={Math.abs(paise)} /> <em>{paise > 0 ? 'to collect' : 'to pay'}</em>
    </span>
  );
}

export function StatusTag({ status }: { status: string }) {
  const label = status === 'paid' ? 'Paid' : status === 'partial' ? 'Part paid' : 'Unpaid';
  return <span className={`tag tag-${status}`}>{label}</span>;
}

export interface Shortcut {
  keys: string;
  label: string;
}

/** Shortcut hints along the bottom of a screen. */
export function ShortcutBar({ items }: { items: Shortcut[] }) {
  // shown only when Settings > General > "Show keyboard shortcuts on screen" is on
  if (!useShowShortcuts() || !CAN.keyHints) return null;
  return (
    <div className="shortcut-bar">
      {items.map((s) => (
        <span key={s.keys + s.label}>
          <Kbd>{s.keys}</Kbd> {s.label}
        </span>
      ))}
    </div>
  );
}

/** Title and buttons of a screen. The Privacy button is on every screen with names or amounts (privacy={false}: not here). personal: the title is a name, blurred too. */
export function PageHeader({ title, children, sub, privacy = true, personal }: { title: string; sub?: ReactNode; children?: ReactNode; privacy?: boolean; personal?: boolean }) {
  return (
    <header className={`page-header ${personal ? 'has-name' : ''}`}>
      <div>
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      <div className="page-actions">
        {privacy && <PrivacyButton />}
        {children}
      </div>
    </header>
  );
}

/** The save buttons of a form, always in sight at the bottom right (the main button last). */
export function FormActions({ children }: { children: ReactNode }) {
  return <footer className="form-actions">{children}</footer>;
}

/** Up/Down row selection for a list; Enter calls onOpen. Focus the returned ref to start. */
export function useRowNav<T>(rows: T[], onOpen: (row: T) => void) {
  const [sel, setSel] = useState(0);
  const tableRef = useRef<HTMLTableSectionElement>(null);
  useEffect(() => {
    if (sel >= rows.length) setSel(Math.max(0, rows.length - 1));
  }, [rows.length, sel]);
  useEffect(() => {
    tableRef.current?.querySelector('tr.sel')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel((s) => Math.min(s + 1, rows.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSel((s) => Math.max(s - 1, 0));
    } else if (e.key === 'PageDown') {
      e.preventDefault();
      setSel((s) => Math.min(s + 15, rows.length - 1));
    } else if (e.key === 'PageUp') {
      e.preventDefault();
      setSel((s) => Math.max(s - 15, 0));
    } else if (e.key === 'Enter' && !e.ctrlKey && !e.altKey && rows[sel]) {
      e.preventDefault();
      onOpen(rows[sel]);
    }
  };
  return { sel, setSel, onKeyDown, tableRef, selected: rows[sel] as T | undefined };
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}
