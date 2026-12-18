import { PRODUCT_NAME } from '../../shared/brand';
import logo from './assets/logo-dark.png';
import { dialogOpen, comboOf } from './keys';
import { useEffect, useRef } from 'react';
import { BillsScreen } from './screens/Bills';
import { HomeScreen } from './screens/Home';
import { ItemForm, ItemScreen, ItemsScreen } from './screens/Items';
import { PartiesScreen, PartyForm, PartyScreen } from './screens/Parties';
import { PaymentForm } from './screens/PaymentForm';
import { ReportsScreen } from './screens/Reports';
import { SaleForm, SaleTabs } from './screens/SaleForm';
import { ExpenseForm } from './screens/ExpenseForm';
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

export function App() {
  // Nothing of the shop opens (or is even read) until this computer is activated.
  return (
    <LicenseGate>
      <AuthGate>
        <UiProvider>
          <Shell />
        </UiProvider>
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
}

/** Screens a salesman cannot open. */
const OWNER_SCREENS: Route['name'][] = ['purchase', 'expense', 'records', 'reports', 'settings', 'cashbank', 'itemForm'];

const NAV: NavItem[] = [
  { keys: 'Alt+H', combo: 'alt+h', label: 'Home', route: { name: 'home' }, match: ['home'] },
  { keys: 'Alt+S', combo: 'alt+s', label: 'New sale', route: { name: 'sale' }, match: ['sale'] },
  { keys: 'Alt+P', combo: 'alt+p', label: 'Payment in', route: { name: 'payment', kind: 'in' }, match: [] },
  { keys: 'Alt+O', combo: 'alt+o', label: 'Payment out', route: { name: 'payment', kind: 'out' }, match: [], ownerOnly: true },
  { keys: 'Alt+U', combo: 'alt+u', label: 'Purchase', route: { name: 'purchase' }, match: ['purchase'], ownerOnly: true },
  { keys: 'Alt+X', combo: 'alt+x', label: 'Expense', route: { name: 'expense' }, match: ['expense'], ownerOnly: true },
  { keys: 'Alt+Q', combo: 'alt+q', label: 'Documents', route: { name: 'documents' }, match: ['documents', 'doc'] },
  { keys: 'Alt+K', combo: 'alt+k', label: 'Cash & bank', route: { name: 'cashbank' }, match: ['cashbank'], ownerOnly: true },
  { keys: 'Alt+E', combo: 'alt+e', label: 'Records', route: { name: 'records' }, match: ['records'], ownerOnly: true },
  { keys: 'Alt+B', combo: 'alt+b', label: 'Bills', route: { name: 'bills' }, match: ['bills'] },
  { keys: 'Alt+N', combo: 'alt+n', label: 'Parties', route: { name: 'parties' }, match: ['parties', 'party', 'partyForm'] },
  { keys: 'Alt+I', combo: 'alt+i', label: 'Items', route: { name: 'items' }, match: ['items', 'item', 'itemForm'] },
  { keys: 'Alt+R', combo: 'alt+r', label: 'Reports', route: { name: 'reports' }, match: ['reports'], ownerOnly: true },
  { keys: 'Alt+T', combo: 'alt+t', label: 'Settings', route: { name: 'settings' }, match: ['settings'], ownerOnly: true },
];

function isActive(n: NavItem, r: Route): boolean {
  if (r.name === 'payment' && n.route.name === 'payment') return r.kind === n.route.kind;
  return n.match.includes(r.name);
}

function Shell() {
  const ui = useUi();
  const auth = useAuth();
  const { route } = ui;
  const nav = NAV.filter((n) => auth.isOwner || !n.ownerOnly);
  const navRef = useRef(nav);
  navRef.current = nav;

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
          {nav.map((n) => (
            <li key={n.combo}>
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
          <div>{PRODUCT_NAME}</div>
          <div>v{ui.info?.version}</div>
        </div>
      </nav>
      <main className="content" key={ui.routeKey}>
        <UpdateBanner />
        {!ui.lookups || !ui.settings || !ui.receipt ? (
          <div className="loading">Loading…</div>
        ) : !auth.isOwner && OWNER_SCREENS.includes(route.name) ? (
          <div className="loading">Only the owner can open this screen.</div>
        ) : (
          <Screen route={route} />
        )}
      </main>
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
      return <ReportsScreen tab={route.tab} dueFilter={route.dueFilter} />;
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
