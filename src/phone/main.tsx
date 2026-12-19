// The phone app's start: the pass (built into the shop APK, or kept from before), the data
// worker and licence, then the same React screens as the desktop with the phone layout.
import { StrictMode, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App as CapApp } from '@capacitor/app';
import { choosePass, phonePassText, type PhonePass } from '../shared/phone-pass';
import { COMPANY } from '../shared/brand';
import { appStorage, ShopApp } from './native';
import { startPhone, type PhoneDev } from './bridge';
import { startCards } from './cards';
import { startTouch } from './touch';
import '../renderer/src/styles.css';
import './phone.css';

const PASS_KEY = 'phone-pass';

document.documentElement.classList.add('phone');
startTouch();
const root: Root = createRoot(document.getElementById('root')!);
const show = (node: ReactNode) => root.render(<StrictMode>{node}</StrictMode>);

function Stop({ title, text }: { title: string; text?: string }) {
  return (
    <div className="lock-screen">
      <div className="lock-card">
        <h1>{title}</h1>
        {text && <p className="muted">{text}</p>}
        <p className="muted small">Call {COMPANY}.</p>
      </div>
    </div>
  );
}

/**
 * The screenshot build (vite --mode screens, scripts/phone-screens.ts) only: a made-up shop on
 * the fake Google server, a list signed with a test key. Removed from the real app's build.
 */
async function devSetup(): Promise<PhoneDev | undefined> {
  if (import.meta.env.MODE !== 'screens') return undefined;
  const q = new URLSearchParams(location.search);
  const seedUrl = q.get('seed');
  return {
    seed: seedUrl ? await (await fetch(seedUrl)).arrayBuffer() : undefined,
    googleBase: q.get('google') ?? undefined,
    listBase: q.get('list') ?? undefined,
    publicKeyPem: q.get('pk') ?? undefined,
    noNetwork: !q.get('list'),
  };
}

async function start(): Promise<void> {
  show(<div className="loading">Starting…</div>);
  const [builtIn, kept] = await Promise.all([ShopApp.builtInPass().then((r) => r.text), appStorage.get(PASS_KEY)]);
  const chosen = choosePass(builtIn, kept);
  if (!chosen.ok) return show(<Stop title={chosen.error} />);
  const pass: PhonePass = chosen.pass;
  // The pass now lives in the app's private storage; the APK's copy is not needed again.
  if (chosen.keep) await appStorage.set(PASS_KEY, phonePassText(pass));

  const ui = await import('../renderer/src/ui');
  let parts;
  try {
    parts = await startPhone({ pass, unsavedWork: () => ui.anyUnsavedWork(), dev: await devSetup() });
  } catch (err) {
    return show(<Stop title="The shop data could not be opened." text={(err as Error).message} />);
  }
  window.shop = parts.bridge;

  // Android's back button works like Esc on the desktop; on Home it puts the app away.
  void CapApp.addListener('backButton', () => {
    const before = location.hash + document.body.innerHTML.length;
    // an open dialog closes (it hears Esc only from inside, and on the phone nothing in it has the cursor)
    const dialog = [...document.querySelectorAll('.modal-backdrop .modal')].pop();
    if (dialog) return void dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    if (document.querySelector('.home-screen') && before === location.hash + document.body.innerHTML.length) void CapApp.minimizeApp();
  });
  // Back in the app: sync now and check the shop list.
  void CapApp.addListener('resume', () => {
    void window.shop.backup.online();
    void window.shop.license.checkNow();
  });

  const [{ App }, { startLanguage }] = await Promise.all([import('../renderer/src/App'), import('../renderer/src/i18n')]);
  startLanguage();
  startCards();
  show(<App />);
}

void start();
