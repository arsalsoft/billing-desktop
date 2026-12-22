import { PRODUCT_NAME } from '../../shared/brand';
import logo from './assets/logo-dark.png';
import { dialogOpen, comboOf } from './keys';
import { useEffect, useRef, useState } from 'react';
import { BillsScreen } from './screens/Bills';
import { HomeScreen } from './screens/Home';
import { ItemForm, ItemScreen, ItemsScreen } from './screens/Items';
import { PartiesScreen, PartyForm, PartyScreen } from './screens/Parties';
import { PaymentForm } from './screens/PaymentForm';
import { ReportsScreen } from './screens/Reports';
import { SaleForm, SaleTabs } from './screens/SaleForm';
import { ExpenseForm } from './screens/ExpenseForm';
import { ExpensesScreen } from './screens/Expenses';
import { RecordsScreen } from './screens/Records';
import { DocumentsScreen } from './screens/Documents';
import { CashBankScreen } from './screens/CashBank';
import { SettingsScreen } from './screens/Settings';
import { UiProvider, useUi, type Route } from './ui';
import { LicenseGate } from './LicenseGate';
import { AuthGate, useAuth } from './auth';
import { UpdateBanner } from './updates';
import { backupDot, useBackupStatus } from './backup';
import { Kbd } from './shortcut-labels';
import { usePrivacy } from './privacy';
import { ReceiptView } from './components/ReceiptView';
import { IS_PHONE } from './platform';
import type { BackupStatus } from '../../shared/ipc';

export function App() {
  // Nothing of the shop opens (or is even read) until this computer is activated.
  return (
    <LicenseGate>
      <AuthGate>
        <UiProvider>{IS_PHONE ? <PhoneShell /> : <Shell />}</UiProvider>
      </AuthGate>
    </LicenseGate>
  );
}

interface NavItem {
  keys: string;
  combo: string;
  label: string;
  route: Route;
  match: Route['name'][];
  /** Not for a salesman (purchase prices, profit, money, settings) */
  ownerOnly?: boolean;
  /** Used all day: above the line */
  main?: boolean;
}

/** Screens a salesman cannot open. */
const OWNER_SCREENS: Route['name'][] = ['purchase', 'expense', 'expenses', 'records', 'reports', 'settings', 'cashbank', 'itemForm'];

const NAV: NavItem[] = [
  { keys: 'Alt+H', combo: 'alt+h', label: 'Home', route: { name: 'home' }, match: ['home'], main: true },
  { keys: 'Alt+S', combo: 'alt+s', label: 'New sale', route: { name: 'sale' }, match: ['sale'], main: true },
  { keys: 'Alt+I', combo: 'alt+i', label: 'Items', route: { name: 'items' }, match: ['items', 'item', 'itemForm'], main: true },
  { keys: 'Alt+N', combo: 'alt+n', label: 'Parties', route: { name: 'parties' }, match: ['parties', 'party', 'partyForm'], main: true },
  { keys: 'Alt+R', combo: 'alt+r', label: 'Reports', route: { name: 'reports' }, match: ['reports'], ownerOnly: true, main: true },
  { keys: 'Alt+P', combo: 'alt+p', label: 'Payments', route: { name: 'payment', kind: 'in' }, match: ['payment'] },
  { keys: 'Alt+X', combo: 'alt+x', label: 'Expenses', route: { name: 'expenses' }, match: ['expenses', 'expense'], ownerOnly: true },
  { keys: 'Alt+E', combo: 'alt+e', label: 'Records', route: { name: 'records' }, match: ['records'], ownerOnly: true },
  { keys: 'Alt+B', combo: 'alt+b', label: 'Bills', route: { name: 'bills' }, match: ['bills'] },
  { keys: 'Alt+U', combo: 'alt+u', label: 'Purchase', route: { name: 'purchase' }, match: ['purchase'], ownerOnly: true },
  { keys: 'Alt+Q', combo: 'alt+q', label: 'Documents', route: { name: 'documents' }, match: ['documents', 'doc'] },
  { keys: 'Alt+K', combo: 'alt+k', label: 'Cash & bank', route: { name: 'cashbank' }, match: ['cashbank'], ownerOnly: true },
  { keys: 'Alt+T', combo: 'alt+t', label: 'Settings', route: { name: 'settings' }, match: ['settings'], ownerOnly: true },
];
/** Keys that go straight to a screen without a menu entry of its own. */
const MORE_KEYS: Pick<NavItem, 'combo' | 'route' | 'ownerOnly'>[] = [{ combo: 'alt+o', route: { name: 'payment', kind: 'out' }, ownerOnly: true }];

const isActive = (n: NavItem, r: Route): boolean => n.match.includes(r.name);
/** The first entry below the line. */
const afterLine = (items: NavItem[], i: number): boolean => i > 0 && !items[i].main && !!items[i - 1].main;

/** The receipt over whatever screen is open (after a save, or from Records, Bills and Parties). */
function ShownReceipt() {
  const ui = useUi();
  return ui.shownReceipt && ui.receipt ? <ReceiptView shown={ui.shownReceipt} onClose={ui.closeReceipt} /> : null;
}

function Shell() {
  const ui = useUi();
  const auth = useAuth();
  const { route } = ui;
  const privacy = usePrivacy();
  const nav = NAV.filter((n) => auth.isOwner || !n.ownerOnly);
  const navRef = useRef<Pick<NavItem, 'combo' | 'route'>[]>(nav);
  navRef.current = [...nav, ...MORE_KEYS.filter((n) => auth.isOwner || !n.ownerOnly)];

  // App-wide shortcuts on window. Screens listen on document, so they see keys first.
  const uiRef = useRef(ui);
  uiRef.current = ui;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dialogOpen() || e.defaultPrevented) return;
      const combo = comboOf(e);
      const nav = navRef.current.find((n) => n.combo === combo);
      if (nav) {
        e.preventDefault();
        uiRef.current.go(nav.route);
      } else if (combo === 'escape') {
        e.preventDefault();
        uiRef.current.back();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Main">
        <div className="brand">
          <img src={logo} alt={PRODUCT_NAME} />
        </div>
        <ul>
          {nav.map((n, i) => (
            <li key={n.combo} className={afterLine(nav, i) ? 'after-line' : ''}>
              <button type="button" className={isActive(n, route) ? 'active' : ''} onClick={() => ui.go(n.route)}>
                <span>{n.label}</span>
                <Kbd>{n.keys}</Kbd>
              </button>
            </li>
          ))}
        </ul>
        <div className="sidebar-foot">
          {auth.user && (
            <div className="sidebar-user">
              <span>
                {auth.user.name} <small>({auth.user.role === 'owner' ? 'owner' : 'salesman'})</small>
              </span>
              <button type="button" onClick={() => auth.logout()} title="Log out (the next person logs in with their PIN)">
                Log out
              </button>
            </div>
          )}
          <BackupDot />
          <div>
            {PRODUCT_NAME} <span className="mono">v{ui.info?.version}</span>
          </div>
        </div>
      </nav>
      <main className={`content ${privacy && route.name !== 'settings' ? 'privacy-on' : ''}`} key={ui.routeKey}>
        <UpdateBanner />
        {!ui.lookups || !ui.settings || !ui.receipt ? (
          <div className="loading">Loading…</div>
        ) : !auth.isOwner && OWNER_SCREENS.includes(route.name) ? (
          <div className="loading">Only the owner can open this screen.</div>
        ) : (
          <Screen route={route} />
        )}
      </main>
      <ShownReceipt />
    </div>
  );
}

function Screen({ route }: { route: Route }) {
  switch (route.name) {
    case 'home':
      return <HomeScreen />;
    case 'sale':
      // new bills open in tabs; an existing bill opens on its own
      if (route.fromDoc) return <SaleForm fromDoc={route.fromDoc} />;
      return route.id ? <SaleForm id={route.id} /> : <SaleTabs />;
    case 'purchase':
      return <SaleForm id={route.id} kind="purchase" fromDoc={route.fromDoc} />;
    case 'doc':
      return <SaleForm key={`${route.kind}:${route.id ?? 'new'}`} id={route.id} kind={route.kind} />;
    case 'documents':
      return <DocumentsScreen tab={route.tab} />;
    case 'cashbank':
      return <CashBankScreen />;
    case 'expenses':
      return <ExpensesScreen />;
    case 'expense':
      return <ExpenseForm id={route.id} />;
    case 'records':
      return <RecordsScreen kinds={route.kinds} />;
    case 'payment':
      return <PaymentForm kind={route.kind} id={route.id} partyId={route.partyId} />;
    case 'parties':
      return <PartiesScreen id={route.id} />;
    case 'party':
      return <PartyScreen id={route.id} />;
    case 'partyForm':
      return <PartyForm id={route.id} />;
    case 'items':
      return <ItemsScreen low={route.low} id={route.id} />;
    case 'item':
      return <ItemScreen id={route.id} />;
    case 'itemForm':
      return <ItemForm id={route.id} />;
    case 'bills':
      return <BillsScreen tab={route.tab} />;
    case 'reports':
      return <ReportsScreen tab={route.tab} dueFilter={route.dueFilter} itemId={route.itemId} preset={route.preset} />;
    case 'settings':
      return <SettingsScreen />;
  }
}

/** Small backup light in the sidebar: green synced, amber waiting, red problem. */
function BackupDot() {
  const ui = useUi();
  const s = useBackupStatus();
  const dot = backupDot(s);
  return (
    <button type="button" className="backup-dot" title={dot.text} onClick={() => ui.go({ name: 'settings' })}>
      <span className={`dot dot-${dot.color}`} /> {dot.text}
    </button>
  );
}

// ------------------------------------------------------------------ phone

/** The phone's sync state (the phone bridge adds these to the backup status). */
type PhoneSync = BackupStatus & { ready: boolean; registered: boolean; progress: { read: number; total: number } | null; billPrefix: string | null };

function usePhoneSync(): PhoneSync | null {
  const [s, setS] = useState<PhoneSync | null>(null);
  useEffect(() => {
    const load = () =>
      window.shop.backup.status().then((r) => {
        if (r.ok) setS(r.value as PhoneSync);
      });
    load();
    const t = setInterval(load, 5000);
    const off = window.shop.backup.onChanged(load);
    return () => {
      clearInterval(t);
      off();
    };
  }, []);
  return s;
}

/** The phone's bottom tabs; everything else is under More. */
const PHONE_TABS: { label: string; route: Route; match: Route['name'][] }[] = [
  { label: 'Home', route: { name: 'home' }, match: ['home'] },
  { label: 'New sale', route: { name: 'sale' }, match: ['sale'] },
  { label: 'Items', route: { name: 'items' }, match: ['items', 'item', 'itemForm'] },
  { label: 'Parties', route: { name: 'parties' }, match: ['parties', 'party', 'partyForm'] },
];

function PhoneShell() {
  const ui = useUi();
  const auth = useAuth();
  const sync = usePhoneSync();
  const privacy = usePrivacy();
  const [more, setMore] = useState(false);
  const { route } = ui;
  useEffect(() => {
    if (!more) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        setMore(false);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [more]);
  // Android's back button arrives as Esc: one screen back, as on the desktop.
  const uiRef = useRef(ui);
  uiRef.current = ui;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !dialogOpen()) uiRef.current.back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!sync) return <div className="loading">Starting…</div>;
  if (!sync.ready) return <FirstSync s={sync} />;
  const go = (r: Route) => {
    setMore(false);
    ui.go(r);
  };
  const onTab = PHONE_TABS.some((t) => t.match.includes(route.name));
  return (
    <div className="phone-shell">
      <main className={`content ${privacy && ui.route.name !== 'settings' ? 'privacy-on' : ''}`} key={ui.routeKey}>
        <UpdateBanner />
        {!ui.lookups || !ui.settings || !ui.receipt ? (
          <div className="loading">Loading…</div>
        ) : !auth.isOwner && OWNER_SCREENS.includes(route.name) ? (
          <div className="loading">Only the owner can open this screen.</div>
        ) : (
          <Screen route={route} />
        )}
      </main>
      {more && <MoreMenu sync={sync} go={go} />}
      <ShownReceipt />
      <nav className="tabbar" aria-label="Main">
        {PHONE_TABS.map((t) => (
          <button key={t.label} type="button" className={!more && t.match.includes(route.name) ? 'active' : ''} onClick={() => go(t.route)}>
            {t.label}
          </button>
        ))}
        <button type="button" className={more || !onTab ? 'active' : ''} onClick={() => setMore(!more)}>
          More
        </button>
      </nav>
    </div>
  );
}

function MoreMenu({ sync, go }: { sync: PhoneSync; go: (r: Route) => void }) {
  const auth = useAuth();
  const ui = useUi();
  const dot = backupDot(sync);
  const items = NAV.filter((n) => (auth.isOwner || !n.ownerOnly) && !PHONE_TABS.some((t) => t.label === n.label));
  return (
    <div className="more-menu" role="menu">
      <ul>
        {items.map((n, i) => (
          <li key={n.label} className={afterLine(items, i) ? 'after-line' : ''}>
            <button type="button" onClick={() => go(n.route)}>
              {n.label}
            </button>
          </li>
        ))}
      </ul>
      <div className="more-foot">
        <button type="button" className="backup-dot" onClick={() => void window.shop.backup.sendNow()}>
          <span className={`dot dot-${dot.color}`} /> {dot.text}
        </button>
        <div className="muted small">
          {sync.deviceName}
          {sync.billPrefix ? ` · bills ${sync.billPrefix}1, ${sync.billPrefix}2…` : ''} · v{ui.info?.version}
        </div>
        {auth.user && (
          <button type="button" className="btn btn-small" onClick={() => auth.logout()}>
            Log out ({auth.user.name})
          </button>
        )}
      </div>
    </div>
  );
}

/** First open: the phone joins the shop and reads its whole history from Drive once. */
function FirstSync({ s }: { s: PhoneSync }) {
  const p = s.progress;
  const pct = p && p.total ? Math.min(100, Math.floor((p.read / p.total) * 100)) : null;
  return (
    <div className="lock-screen">
      <div className="lock-card first-sync">
        <h1>Getting the shop's data</h1>
        {s.state === 'offline' ? (
          <p>Connect to the internet. The first time, the phone gets the shop's data from Google Drive; after that it also works offline.</p>
        ) : s.state === 'signed-out' ? (
          <p className="lock-error">This app's access to the shop's Drive has ended. Call support for a new app.</p>
        ) : s.state === 'error' ? (
          <p className="lock-error">{s.lastError ?? 'Something went wrong.'}</p>
        ) : (
          <p className="muted">{!s.registered ? 'Joining the shop…' : p ? `${p.read.toLocaleString('en-IN')} of ${p.total.toLocaleString('en-IN')} changes` : 'Reading…'}</p>
        )}
        <div className="progress">
          <div style={{ width: `${pct ?? 0}%` }} />
        </div>
        {(s.state === 'offline' || s.state === 'error') && (
          <button type="button" className="btn btn-primary btn-big" onClick={() => void window.shop.backup.sendNow()}>
            Try again
          </button>
        )}
        <p className="muted small">Keep the app open until this is done.</p>
      </div>
    </div>
  );
}

