// For scripts/phone-screens.ts: every phone screen at the narrow and wide ends of common phones
// (360 and 412 dp), with a screenshot and a check for anything cut off, off the edge or overlapping.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';

export const PHONE_WIDTHS = [360, 412];

/**
 * Problems on the screen as it is now:
 * - "off the edge": something visible reaches past the left or right side of the screen;
 * - "sideways scroll": the page (or a part of it) scrolls left and right;
 * - "text cut": text that does not fit and is clipped or shortened with "…";
 * - "overlap": two buttons / fields drawn over each other.
 * Tab rows that scroll sideways on purpose (.tabs, .bill-tabs) are allowed.
 */
export async function layoutProblems(page: Page): Promise<string[]> {
  // tsx keeps function names with a helper the page does not have
  await page.evaluate('window.__name = window.__name || ((f) => f)');
  return page.evaluate(() => {
    const W = document.documentElement.clientWidth;
    const allowedScroll = '.tabs, .bill-tabs';
    const out = new Set<string>();
    const name = (el: Element) => {
      const cls = typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/).join('.')}` : '';
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
      const label = el.getAttribute('aria-label') ?? '';
      return `${el.tagName.toLowerCase()}${cls}${text ? ` "${text}"` : label ? ` [${label}]` : ''}`;
    };
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      const st = getComputedStyle(el);
      return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0;
    };
    // on top (not under the More menu or a dialog): its middle point hits it or something inside it
    const onTop = (el: Element) => {
      const r = el.getBoundingClientRect();
      const x = Math.min(Math.max(r.left + r.width / 2, 0), W - 1);
      const y = r.top + r.height / 2;
      if (y < 0 || y >= window.innerHeight) return true; // below the fold: scrolls into view
      const hit = document.elementFromPoint(x, y);
      return !!hit && (hit === el || el.contains(hit) || hit.contains(el));
    };
    const all = [...document.querySelectorAll('body *')].filter(shown);
    for (const el of all) {
      if (el.closest(allowedScroll)) continue;
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      if ((r.right > W + 1 || r.left < -1) && onTop(el)) out.add(`off the edge: ${name(el)} (${Math.round(r.left)}..${Math.round(r.right)} of ${W})`);
      if ((st.overflowX === 'auto' || st.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1) out.add(`sideways scroll: ${name(el)} (${el.scrollWidth} in ${el.clientWidth})`);
      const clips = st.overflowX === 'hidden' || st.overflowX === 'clip' || st.textOverflow === 'ellipsis';
      if (clips && el.scrollWidth > el.clientWidth + 1 && (el.textContent ?? '').trim() && onTop(el)) out.add(`text cut: ${name(el)} (${el.scrollWidth} in ${el.clientWidth})`);
    }
    // covered: a list row, card or control with something else drawn over its middle (not a
    // pop-up, the tab bar, the save buttons over it or a message). Only where it can be seen: inside every box that clips it.
    const overlays = '.tabbar, .form-actions, .more-menu, .modal-backdrop, .search-list, .date-range-panel, .toasts';
    for (const el of all) {
      if (!el.matches('table.list tbody tr, .card, button, input, select, textarea') || !el.closest('main') || el.closest(overlays)) continue;
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      let seen = x >= 0 && x < W && y >= 0 && y < window.innerHeight;
      for (let p = el.parentElement; p && seen; p = p.parentElement) {
        if (getComputedStyle(p).overflow === 'visible') continue;
        const c = p.getBoundingClientRect();
        seen = x >= c.left && x <= c.right && y >= c.top && y <= c.bottom;
      }
      if (!seen) continue;
      const hit = document.elementFromPoint(x, y);
      if (!hit || hit === el || el.contains(hit) || hit.contains(el) || hit.closest(overlays)) continue;
      out.add(`covered: ${name(el)} under ${name(hit)}`);
    }
    if (document.documentElement.scrollWidth > W + 1) out.add(`sideways scroll: the page (${document.documentElement.scrollWidth} in ${W})`);
    const controls = all.filter((el) => el.matches('button, a, input, select, textarea') && !el.closest(allowedScroll) && onTop(el));
    for (let i = 0; i < controls.length; i++) {
      for (let j = i + 1; j < controls.length; j++) {
        const a = controls[i];
        const b = controls[j];
        if (a.contains(b) || b.contains(a)) continue;
        // the page scrolls under the tab bar and the save buttons, and the More menu covers it: not an overlap
        if (['.tabbar', '.form-actions', '.more-menu'].some((bar) => !!a.closest(bar) !== !!b.closest(bar))) continue;
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (w > 2 && h > 2) out.add(`overlap: ${name(a)} and ${name(b)}`);
      }
    }
    return [...out];
  });
}

/** Goes through every screen at each width: screenshots in <out>/<width>/, problems in the notes. */
export async function widthTour(app: ElectronApplication, page: Page, out: string, note: (l: string) => void): Promise<number> {
  let problems = 0;
  const tap = async (text: string, within = 'body') => {
    await page.locator(within).getByRole('button', { name: text, exact: true }).first().click();
    await page.waitForTimeout(350);
  };
  const firstRow = async () => {
    await page.waitForSelector('table.list tbody tr', { timeout: 15_000 });
    await page.locator('table.list tbody tr').first().click();
    await page.waitForTimeout(500);
  };
  /** Opens the first row (one tap in a list without a card). */
  const openFirstRow = async () => {
    await page.waitForSelector('table.list tbody tr', { timeout: 15_000 });
    await page.locator('table.list tbody tr').first().click();
    await page.waitForTimeout(700);
  };
  const more = (label: string) => async () => {
    await tap('More', '.tabbar');
    await tap(label, '.more-menu');
    await page.waitForTimeout(300);
  };
  const steps: [string, () => Promise<void>][] = [
    ['home', () => tap('Home', '.tabbar')],
    ['date-range-open', async () => {
      await page.locator('.home-actions .date-range-btn').click();
      await page.waitForTimeout(300);
    }],
    ['close-the-day', async () => {
      await page.locator('.home-actions .date-range-btn').click(); // closes the panel
      await tap('Close the day', '.home-actions');
    }],
    ['new-sale', async () => {
      // Android's back button: Esc to the open dialog (src/phone/main.tsx)
      await page.locator('.modal-backdrop .modal').last().dispatchEvent('keydown', { key: 'Escape', bubbles: true });
      await page.waitForTimeout(200);
      await tap('New sale', '.tabbar');
    }],
    ['parties', () => tap('Parties', '.tabbar')],
    ['party', firstRow],
    ['party-statement', async () => {
      await tap('Full record', '.pc-actions');
      await page.waitForTimeout(400);
    }],
    ['party-receipt', async () => {
      await tap('Show receipt', '.statement-actions');
      await page.waitForSelector('.receipt-view iframe', { timeout: 15_000 });
      await page.waitForTimeout(500);
    }],
    ['items', async () => {
      await tap('Close', '.receipt-view');
      await tap('Items', '.tabbar');
    }],
    ['item', firstRow],
    ['item-form', () => tap('New item', '.page-actions')],
    ['item-form-end', async () => {
      // the form scrolls behind the Save button, which stays in sight
      await page.evaluate(() => document.querySelector('.content')?.scrollTo(0, 1e6));
      await page.waitForTimeout(300);
    }],
    ['more', () => tap('More', '.tabbar')],
    ['bills', async () => {
      await tap('Bills', '.more-menu');
      await page.waitForTimeout(300);
    }],
    ['bill-receipt', async () => {
      // one tap shows the receipt, to show or to take a picture of
      await openFirstRow();
      await page.waitForSelector('.receipt-view iframe', { timeout: 15_000 });
      await page.waitForTimeout(500);
    }],
    ['bill-open', async () => {
      await tap('Open to change', '.receipt-view');
      await page.waitForSelector('.sale-screen', { timeout: 15_000 });
    }],
    ['payments', more('Payments')],
    ['money-paid', async () => {
      await page.locator('.pay-kind .pay-out').click();
      await page.waitForTimeout(300);
    }],
    ['purchase', more('Purchase')],
    ['expenses', more('Expenses')],
    ['expense', () => tap('Add expense', '.page-actions')],
    ['documents', more('Documents')],
    ['cash-bank', more('Cash & bank')],
    ['records', more('Records')],
    ['records-privacy', async () => {
      await page.locator('.privacy-btn').first().click();
      await page.waitForTimeout(300);
    }],
    ['reports', async () => {
      await page.locator('.privacy-btn').first().click();
      await more('Reports')();
    }],
    ['report-open', async () => {
      await page.locator('.report-list li li', { hasText: 'Day book' }).first().click();
      await page.waitForTimeout(600);
      await page.locator('.report-title').first().scrollIntoViewIfNeeded();
    }],
    ['item-profit', async () => {
      await more('Reports')();
      await page.locator('.report-list li li', { hasText: 'Item wise profit and loss' }).first().click();
      await page.waitForSelector('.report-table tbody tr', { timeout: 15_000 });
      await page.waitForTimeout(400);
      await page.locator('.report-title').first().scrollIntoViewIfNeeded();
    }],
    ['item-profit-details', async () => {
      // one tap on an item opens its profit, sale by sale
      await page.locator('.report-table tbody tr').first().click();
      await page.waitForSelector('text=Item profit details', { timeout: 15_000 });
      await page.waitForTimeout(600);
      await page.locator('.report-title').first().scrollIntoViewIfNeeded();
    }],
    ['settings', more('Settings')],
  ];
  for (const width of PHONE_WIDTHS) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 844), width);
    await page.waitForTimeout(400);
    const dir = join(out, String(width));
    mkdirSync(dir, { recursive: true });
    note(`Width ${width}:`);
    let n = 0;
    for (const [name, go] of steps) {
      try {
        await go();
      } catch (err) {
        note(`  ${name}: could not open (${(err as Error).message.split('\n')[0]})`);
        problems++;
        continue;
      }
      await page.waitForTimeout(250);
      const file = `${String(++n).padStart(2, '0')}-${name}.png`;
      await page.screenshot({ path: join(dir, file) });
      const found = await layoutProblems(page);
      problems += found.length;
      note(`  ${file}: ${found.length ? found.length + ' problem(s)' : 'OK'}`);
      for (const f of found) note(`    - ${f}`);
    }
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(390, 844));
  await tap('Home', '.tabbar').catch(() => undefined);
  return problems;
}
