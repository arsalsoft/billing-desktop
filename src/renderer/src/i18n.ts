// Screen language: English (as written in the code) or Urdu. In Urdu the layout runs right
// to left and every label is swapped for its Urdu text as it appears on screen (a watcher on
// the page, so no screen needs changing). Data (names, amounts, dates, numbers) is never in
// the word list, so it stays as typed; digits stay Western. Receipts and PDFs are made in
// their own window with their own language setting, so they are not touched.
import { UR_PATTERNS, UR_WORDS } from './i18n-ur';

export type Lang = 'en' | 'ur';
const KEY = 'ui.lang';

export function currentLang(): Lang {
  try {
    return localStorage.getItem(KEY) === 'ur' ? 'ur' : 'en';
  } catch {
    return 'en';
  }
}

/** Changes the language; the screen starts again in it (unsaved bills in tabs are kept). */
export function setLang(lang: Lang): void {
  localStorage.setItem(KEY, lang);
  window.location.reload();
}

const words = new Map(Object.entries(UR_WORDS));

/** The Urdu for a piece of screen text, or null when it is not a label (data, numbers). */
export function translate(text: string): string | null {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t || !/[A-Za-z]/.test(t)) return null;
  const exact = words.get(t);
  if (exact !== undefined) return exact;
  for (const [re, fn] of UR_PATTERNS) {
    const m = re.exec(t);
    if (m) {
      const out = fn(m, (x: string) => translate(x) ?? x);
      if (out !== null) return out;
    }
  }
  return null;
}

const SKIP = 'script, style, input, textarea, [data-no-translate], .mono';
const ATTRS = ['placeholder', 'title', 'aria-label'] as const;
/** What we last wrote, so our own change is not translated again. */
const written = new WeakMap<Node, string>();
const writtenAttr = new WeakMap<Element, Record<string, string>>();

function doText(node: Text) {
  if (written.get(node) === node.data) return;
  const parent = node.parentElement;
  if (!parent || parent.closest(SKIP)) return;
  const raw = node.data;
  const t = translate(raw);
  if (t === null) return;
  const lead = /^\s*/.exec(raw)![0];
  const trail = /\s*$/.exec(raw)![0];
  node.data = lead + t + trail;
  written.set(node, node.data);
}

function doAttrs(el: Element) {
  if (el.closest('script, style, [data-no-translate]')) return;
  const mine = writtenAttr.get(el) ?? {};
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (!v || mine[a] === v) continue;
    const t = translate(v);
    if (t === null) continue;
    el.setAttribute(a, t);
    mine[a] = t;
  }
  writtenAttr.set(el, mine);
}

function doTree(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) return doText(root as Text);
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const el = root as Element;
  doAttrs(el);
  for (const a of el.querySelectorAll('[placeholder],[title],[aria-label]')) doAttrs(a);
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) doText(n as Text);
}

/** Starts the Urdu screens (called once at start). English: nothing to do. */
export function startLanguage(): void {
  if (currentLang() !== 'ur') return;
  const html = document.documentElement;
  html.lang = 'ur';
  html.dir = 'rtl';
  html.classList.add('lang-ur');
  doTree(document.body);
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'characterData') doText(m.target as Text);
      else if (m.type === 'attributes') doAttrs(m.target as Element);
      else for (const n of m.addedNodes) doTree(n);
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [...ATTRS] });
}
