import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { AppInfo, AppSettings, Lookups } from '../../shared/api-types';
import type { ReceiptRequest, ReceiptSettings } from '../../shared/receipt/types';
import { api } from './api';
import { saleTabs } from './sale-tabs';
import type { ReportId } from '../../shared/report-catalog';
import type { Preset } from '../../shared/date-presets';
import type { BillKind } from '../../shared/bill-kinds';
import type { RecordKind } from '../../db/queries/records';
import { Kbd } from './shortcut-labels';

// ------------------------------------------------------------------- routes

export type Route =
  | { name: 'home' }
  | { name: 'sale'; id?: string; fromDoc?: string }
  | { name: 'purchase'; id?: string; fromDoc?: string }
  | { name: 'doc'; kind: BillKind; id?: string }
  | { name: 'documents'; tab?: BillKind }
  | { name: 'cashbank' }
  | { name: 'expenses' }
  | { name: 'expense'; id?: string }
  | { name: 'records'; kinds?: RecordKind[] }
  | { name: 'payment'; kind: 'in' | 'out'; id?: string; partyId?: string }
  | { name: 'parties'; id?: string }
  | { name: 'party'; id: string }
  | { name: 'partyForm'; id?: string }
  | { name: 'items'; low?: boolean; id?: string }
  | { name: 'item'; id: string }
  | { name: 'itemForm'; id?: string }
  | { name: 'bills'; tab?: BillsTab }
  | {
      name: 'reports';
      tab?: ReportId;
      dueFilter?: 'overdue' | 'today' | 'both';
      /** Item profit details: the item, and the range to start with (else the last one used) */
      itemId?: string;
      preset?: Preset;
    }
  | { name: 'settings' };

export type BillsTab = 'sale' | 'purchase' | 'payment_in' | 'payment_out' | 'deleted';

// -------------------------------------------------------------- app context

export interface ToastAction {
  label: string;
  run: () => void;
}

interface Toast {
  id: number;
  text: string;
  kind: 'ok' | 'warn' | 'error';
  actions: ToastAction[];
}

interface ConfirmRequest {
  title: string;
  body?: ReactNode;
  yes: string;
  danger?: boolean;
  resolve: (ok: boolean) => void;
}

interface Ui {
  info: AppInfo | null;
  lookups: Lookups | null;
  settings: AppSettings | null;
  receipt: ReceiptSettings | null;
  reloadLookups: () => Promise<void>;
  route: Route;
  /** Changes whenever a different screen is shown (used as a React key). */
  routeKey: string;
  /** Opens a screen on top of the current one. */
  go: (r: Route) => void;
  /** Replaces the current screen. */
  replace: (r: Route) => void;
  back: () => void;
  toast: (text: string, kind?: Toast['kind'], action?: ToastAction | ToastAction[]) => void;
  confirm: (title: string, opts?: { body?: ReactNode; yes?: string; danger?: boolean }) => Promise<boolean>;
  /** Shows a receipt on the screen; `open` is the screen where the entry can be changed. */
  showReceipt: (req: ReceiptRequest, open?: Route) => void;
  shownReceipt: { req: ReceiptRequest; open?: Route } | null;
  closeReceipt: () => void;
  /** Runs a request; shows its error as a toast and returns undefined on failure. */
  run: <T>(p: Promise<T>) => Promise<T | undefined>;
  /** A form with unsaved changes sets this; leaving the screen asks first. */
  setLeaveGuard: (fn: (() => boolean) | null) => void;
  /** True while a bill or form has unsaved changes. */
  hasUnsavedWork: () => boolean;
}

const UiContext = createContext<Ui | null>(null);

export function useUi(): Ui {
  const ui = useContext(UiContext);
  if (!ui) throw new Error('UiProvider missing');
  return ui;
}

/** The open form's "unsaved?" check, for code outside the app's screens (the licence gate). */
let activeGuard: (() => boolean) | null = null;
/** True while a bill or form has unsaved changes (in the open screen or another sale tab). */
export const anyUnsavedWork = () => !!activeGuard?.() || saleTabs.anyDirty();

export function UiProvider({ children }: { children: ReactNode }) {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [lookups, setLookups] = useState<Lookups | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [receipt, setReceipt] = useState<ReceiptSettings | null>(null);
  const [stack, setStack] = useState<Route[]>([{ name: 'home' }]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [ask, setAsk] = useState<ConfirmRequest | null>(null);
  const [shownReceipt, setShownReceipt] = useState<Ui['shownReceipt']>(null);
  const toastId = useRef(0);
  const guard = useRef<(() => boolean) | null>(null);
  const leaving = useRef(false);

  const reloadLookups = useCallback(async () => {
    const [l, s, r] = await Promise.all([api.lookups(), api.appSettings(), api.receiptSettings()]);
    setLookups(l);
    setSettings(s);
    setReceipt(r);
  }, []);

  useEffect(() => {
    window.shop.appInfo().then((i) => i && setInfo(i));
    reloadLookups();
  }, [reloadLookups]);

  const toast = useCallback((text: string, kind: Toast['kind'] = 'ok', action?: ToastAction | ToastAction[]) => {
    const id = ++toastId.current;
    const actions = action ? (Array.isArray(action) ? action : [action]) : [];
    setToasts((t) => [...t, { id, text, kind, actions }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), actions.length ? 15000 : kind === 'ok' ? 3500 : 8000);
  }, []);
  const dismiss = (id: number) => setToasts((t) => t.filter((x) => x.id !== id));

  const confirm = useCallback(
    (title: string, opts: { body?: ReactNode; yes?: string; danger?: boolean } = {}) =>
      new Promise<boolean>((resolve) => setAsk({ title, body: opts.body, yes: opts.yes ?? 'Yes', danger: opts.danger, resolve })),
    [],
  );

  const run = useCallback(
    async <T,>(p: Promise<T>): Promise<T | undefined> => {
      try {
        return await p;
      } catch (err) {
        toast((err as Error).message, 'error');
        return undefined;
      }
    },
    [toast],
  );

  /** Asks before leaving a form with unsaved changes. */
  const leave = async (then: () => void) => {
    if (leaving.current) return;
    if (guard.current?.()) {
      leaving.current = true;
      const ok = await confirm('Leave without saving?', { body: 'What you typed on this screen will be lost.', yes: 'Leave', danger: true });
      leaving.current = false;
      if (!ok) return;
    }
    guard.current = null;
    then();
  };

  const ui: Ui = {
    info,
    lookups,
    settings,
    receipt,
    reloadLookups,
    route: stack[stack.length - 1],
    routeKey: `${stack.length}:${JSON.stringify(stack[stack.length - 1])}`,
    go: (r) => leave(() => setStack((s) => [...s, r].slice(-30))),
    replace: (r) => leave(() => setStack((s) => [...s.slice(0, -1), r])),
    back: () => leave(() => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s))),
    // the open form, or a sale bill left unsaved in another tab
    hasUnsavedWork: () => !!guard.current?.() || saleTabs.anyDirty(),
    setLeaveGuard: (fn) => {
      guard.current = fn;
      activeGuard = fn;
    },
    toast,
    confirm,
    shownReceipt,
    showReceipt: (req, open) => setShownReceipt({ req, open }),
    closeReceipt: () => setShownReceipt(null),
    run,
  };

  return (
    <UiContext.Provider value={ui}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`}>
            {t.text}
            {t.actions.length > 0 && (
              <span className="toast-actions">
                {t.actions.map((a) => (
                  <button
                    key={a.label}
                    type="button"
                    className="toast-action"
                    onClick={() => {
                      a.run();
                      dismiss(t.id);
                    }}
                  >
                    {a.label}
                  </button>
                ))}
              </span>
            )}
          </div>
        ))}
      </div>
      {ask && (
        <ConfirmDialog
          req={ask}
          onDone={(ok) => {
            ask.resolve(ok);
            setAsk(null);
          }}
        />
      )}
    </UiContext.Provider>
  );
}

function ConfirmDialog({ req, onDone }: { req: ConfirmRequest; onDone: (ok: boolean) => void }) {
  const yesRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    yesRef.current?.focus();
    return () => prev?.focus?.();
  }, []);
  return (
    <Modal title={req.title} onClose={() => onDone(false)}>
      {req.body && <div className="modal-body">{req.body}</div>}
      <div className="modal-actions">
        <button type="button" className="btn" onClick={() => onDone(false)}>
          No <Kbd>Esc</Kbd>
        </button>
        <button type="button" ref={yesRef} className={req.danger ? 'btn btn-danger' : 'btn btn-primary'} onClick={() => onDone(true)}>
          {req.yes} <Kbd>Enter</Kbd>
        </button>
      </div>
    </Modal>
  );
}

/** A dialog. Esc closes it; keys inside it do not reach the screen behind. */
export function Modal({ title, onClose, children, wide, className }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; className?: string }) {
  return (
    <div
      className="modal-backdrop"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className={['modal', wide ? 'modal-wide' : '', className ?? ''].filter(Boolean).join(' ')} role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}
