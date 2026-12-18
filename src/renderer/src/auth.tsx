// Optional PIN log-in. While no users are set up nobody logs in and everyone is the owner.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { PRODUCT_NAME } from '../../shared/brand';
import type { AuthStatus, AuthUser } from '../../shared/ipc';
import logo from './assets/logo-dark.png';
import { saleTabs } from './sale-tabs';

interface Auth {
  /** null: nobody logged in because no PINs are set up (the owner) */
  user: AuthUser | null;
  /** Owner: everything. Salesman: selling only (no purchase prices, profit, reports, settings, deletes). */
  isOwner: boolean;
  loginRequired: boolean;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<Auth>({ user: null, isOwner: true, loginRequired: false, logout: async () => undefined, refresh: async () => undefined });
export const useAuth = () => useContext(AuthContext);

export function AuthGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const refresh = useCallback(async () => setStatus(await window.shop.auth.status()), []);
  useEffect(() => {
    refresh();
  }, [refresh]);
  const logout = useCallback(async () => {
    await window.shop.auth.logout();
    saleTabs.reset(); // the next person does not see unsaved bills
    await refresh();
  }, [refresh]);

  if (!status) return <div className="loading">Starting…</div>;
  if (status.required && !status.user) return <LoginScreen status={status} onDone={refresh} />;
  const auth: Auth = { user: status.user, isOwner: !status.user || status.user.role === 'owner', loginRequired: status.required, logout, refresh };
  // remount the app for each person, so nothing of the last one stays on screen
  return (
    <AuthContext.Provider value={auth}>
      <div key={status.user?.id ?? 'owner'} className="auth-frame">
        {children}
      </div>
    </AuthContext.Provider>
  );
}

function LoginScreen({ status, onDone }: { status: AuthStatus; onDone: () => void }) {
  const [userId, setUserId] = useState(status.users[0]?.id ?? '');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const pinRef = useRef<HTMLInputElement>(null);
  useEffect(() => pinRef.current?.focus(), [userId]);
  const login = async () => {
    if (!userId || !pin) return;
    const r = await window.shop.auth.login(userId, pin);
    if (!r.ok) {
      setError(r.error);
      setPin('');
      pinRef.current?.focus();
      return;
    }
    onDone();
  };
  return (
    <div className="lock-screen login-screen">
      <div className="lock-card">
        <img src={logo} alt={PRODUCT_NAME} className="login-logo" />
        <h1>Who is working?</h1>
        <div className="login-users" role="radiogroup" aria-label="User">
          {status.users.map((u) => (
            <button key={u.id} type="button" role="radio" aria-checked={u.id === userId} className={`btn ${u.id === userId ? 'btn-primary' : ''}`} onClick={() => setUserId(u.id)}>
              {u.name}
              <small>{u.role === 'owner' ? 'Owner' : 'Salesman'}</small>
            </button>
          ))}
        </div>
        <label className="field">
          <span>PIN</span>
          <input
            ref={pinRef}
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            onKeyDown={(e) => e.key === 'Enter' && login()}
            aria-label="PIN"
          />
        </label>
        {error && <p className="lock-error">{error}</p>}
        <button type="button" className="btn btn-primary btn-big" onClick={login} disabled={!pin}>
          Log in
        </button>
      </div>
    </div>
  );
}
