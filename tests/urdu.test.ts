import { describe, expect, it } from 'vitest';
import { UR_WORDS } from '../src/renderer/src/i18n-ur';

// translate() lives with the page watcher; it only needs localStorage-free code, so import it lazily
const load = () => import('../src/renderer/src/i18n');

describe('Urdu screens', () => {
  it('labels become Urdu; numbers stay Western digits; data is left as typed', async () => {
    const { translate } = await load();
    expect(translate('New sale')).toBe('نئی فروخت');
    expect(translate("You'll receive")).toBe('آپ کو ملنے ہیں');
    // tooltips keep the key name; date ranges keep the dates
    expect(translate('New sale (Alt+S)')).toBe('نئی فروخت (Alt+S)');
    expect(translate('This month (01/12/2026 – 31/12/2026)')).toBe('اس مہینے (01/12/2026 – 31/12/2026)');
    // counts and amounts
    expect(translate('66 entries')).toBe('66 اندراجات');
    expect(translate('Sales (3 bills)')).toBe('فروخت (3 بل)');
    expect(translate('Opening cash Rs 1,23,456.00')).toBe('ابتدائی نقدی 1,23,456.00 روپے');
    expect(translate('Close the day · 19/12/2026')).toBe('دن بند کریں · 19/12/2026');
    expect(translate('Statement: Cash')).toBe('کھاتہ: نقد');
    expect(translate('▼ 85.5% vs the period before')).toBe('▼ 85.5% پچھلی مدت کے مقابلے میں');
    // data and numbers: not labels
    expect(translate('Test Customer One')).toBeNull();
    expect(translate('5,12,290.00')).toBeNull();
    expect(translate('19/12/2026')).toBeNull();
    // Western digits only
    for (const v of Object.values(UR_WORDS)) expect(v, v).not.toMatch(/[۰-۹٠-٩]/);
  });
  it('the word list is not empty and has no blank Urdu', () => {
    const entries = Object.entries(UR_WORDS);
    expect(entries.length).toBeGreaterThan(700);
    expect(entries.filter(([, v]) => !v.trim())).toEqual([]);
  });
});
