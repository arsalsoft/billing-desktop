import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkPin, loginRequired } from '../src/db/flows/users';
import { checkCall, forSalesman, OWNER_ONLY_MESSAGE, type Session } from '../src/main/permissions';
import { makeShop, TODAY, type Shop } from './fixture';

let s: Shop;
beforeEach(() => (s = makeShop()));
afterEach(() => s.db.close());

const owner = (over = {}) => ({ id: randomUUID(), name: 'Arif', role: 'owner' as const, pin: '1234', active: true, ...over });

describe('users and PINs', () => {
  it('no users: no log-in; the PIN is kept only as a hash; right / wrong PIN', () => {
    expect(loginRequired(s.db)).toBe(false);
    const o = owner();
    s.api.saveUser(o);
    expect(loginRequired(s.db)).toBe(true);
    const row = s.db.prepare(`SELECT * FROM users WHERE id = ?`).get(o.id) as Record<string, string>;
    expect(JSON.stringify(row)).not.toContain('1234');
    expect(row.pin_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(checkPin(s.db, o.id, '1234')).toMatchObject({ name: 'Arif', role: 'owner' });
    expect(checkPin(s.db, o.id, '1235')).toBeNull();
    expect(checkPin(s.db, o.id, '')).toBeNull();
    expect(s.api.listUsers()[0]).not.toHaveProperty('pin_hash');
    // the audit log has the new user and a PIN change, never the hash
    const v = s.api.listUsers()[0].version;
    s.api.saveUser({ ...o, version: v, pin: '4321' });
    const log = s.api.auditLog({}).rows.filter((r) => r.table === 'users');
    expect(log.map((r) => [r.action, r.after])).toEqual([
      ['settings', { pin: '(changed)' }],
      ['settings', { name: 'Arif', role: 'owner', active: 1 }],
    ]);
    expect(JSON.stringify(s.db.prepare('SELECT * FROM audit_log').all())).not.toContain(row.pin_hash);
  });

  it('PIN rules, names, and always one active owner', () => {
    expect(() => s.api.saveUser(owner({ pin: '12' }))).toThrow(/4 to 6 digits/);
    expect(() => s.api.saveUser(owner({ pin: '' }))).toThrow(/PIN/);
    expect(() => s.api.saveUser(owner({ role: 'salesman' }))).toThrow(/active owner/);
    const o = owner();
    s.api.saveUser(o);
    const sm = { id: randomUUID(), name: 'Bilal', role: 'salesman' as const, pin: '9999', active: true };
    s.api.saveUser(sm);
    expect(() => s.api.saveUser({ ...sm, id: randomUUID(), name: 'bilal' })).toThrow(/already/);
    const v = s.api.listUsers().find((u) => u.id === o.id)!.version;
    expect(() => s.api.saveUser({ ...o, version: v, active: false, pin: '' })).toThrow(/active owner/);
    // a PIN change keeps working; empty keeps the old one
    s.api.saveUser({ ...o, version: v, pin: '' , name: 'Arif Khan' });
    expect(checkPin(s.db, o.id, '1234')).toMatchObject({ name: 'Arif Khan' });
  });
});

describe('what a salesman may do (checked in the main process)', () => {
  const salesman: Session = { id: 'u2', name: 'Bilal', role: 'salesman' };
  const ownerS: Session = { id: 'u1', name: 'Arif', role: 'owner' };
  const ctx = { today: TODAY, entryDate: (id: string) => (id === 'old' ? '2026-06-01' : id === 'new' ? TODAY : null) };
  const sale = (over = {}) => [{ kind: 'sale', id: 'x', txnDate: TODAY, ...over }];
  it('the owner (or nobody logged in) may do everything', () => {
    for (const m of ['report', 'deleteSale', 'saveAppSettings', 'auditLog']) {
      expect(checkCall(m, [], ownerS, ctx)).toBeNull();
      expect(checkCall(m, [], null, ctx)).toBeNull();
    }
  });
  it('no reports, settings, deletes, purchases, payments out, users or audit log', () => {
    for (const m of ['report', 'records', 'stockSummary', 'salesByDay', 'saveAppSettings', 'saveReceiptSettings', 'deleteSale', 'deleteParty', 'deletePayment', 'restoreSale', 'saveItem', 'adjustStock', 'saveExpense', 'listUsers', 'saveUser', 'auditLog', 'accounts', 'saveMoneyMove']) {
      expect(checkCall(m, [{}], salesman, ctx), m).toBe(OWNER_ONLY_MESSAGE);
    }
    expect(checkCall('saveSale', sale({ kind: 'purchase' }), salesman, ctx)).toBe(OWNER_ONLY_MESSAGE);
    expect(checkCall('saveSale', sale({ kind: 'purchase_return' }), salesman, ctx)).toBe(OWNER_ONLY_MESSAGE);
    expect(checkCall('savePayment', [{ kind: 'out', txnDate: TODAY }], salesman, ctx)).toBe(OWNER_ONLY_MESSAGE);
    expect(checkCall('listBills', [{ txnType: 'purchase' }], salesman, ctx)).toBe(OWNER_ONLY_MESSAGE);
  });
  it('sells today; no earlier date; no change to an entry from before today', () => {
    expect(checkCall('saveSale', sale(), salesman, ctx)).toBeNull();
    expect(checkCall('saveSale', sale({ kind: 'estimate' }), salesman, ctx)).toBeNull();
    expect(checkCall('savePayment', [{ kind: 'in', txnDate: TODAY }], salesman, ctx)).toBeNull();
    expect(checkCall('saveSale', sale({ txnDate: '2026-06-14' }), salesman, ctx)).toMatch(/before today/);
    expect(checkCall('saveSale', sale({ id: 'old', version: 1 }), salesman, ctx)).toMatch(/from before today/);
    expect(checkCall('saveSale', sale({ id: 'new', version: 1 }), salesman, ctx)).toBeNull();
    expect(checkCall('listBills', [{ txnType: 'sale' }], salesman, ctx)).toBeNull();
  });
  it('purchase prices are taken out of what a salesman gets back', () => {
    const items = forSalesman('listItems', s.api.listItems()) as { purchasePricePaise: number | null; salePricePaise: number }[];
    expect(items.every((i) => i.purchasePricePaise === null && i.salePricePaise > 0)).toBe(true);
    s.api.saveSale(s.sale({ kind: 'purchase', partyId: s.ids.other, refNumber: 'S-1' }));
    s.api.saveSale(s.sale());
    const hist = forSalesman('itemHistory', s.api.itemHistory(s.ids.apple)) as { txnType: string | null; kind: string; pricePaise: number | null }[];
    expect(hist.filter((h) => h.txnType === 'purchase' || h.kind === 'adjustment').every((h) => h.pricePaise === null)).toBe(true);
    expect(hist.find((h) => h.txnType === 'sale')!.pricePaise).toBe(10000);
    const home = forSalesman('home', s.api.home(null, null, null, null)) as { stockValuePaise: number | null };
    expect(home.stockValuePaise).toBeNull();
  });
});

describe('audit log through the app', () => {
  it('who changed a bill and a party, the deleted bill, with a date filter', () => {
    const sale = s.api.saveSale(s.sale());
    s.ds.actor = { id: 'u2', name: 'Bilal' };
    const bill = s.api.bill(sale.id)!;
    s.api.saveSale(s.sale({ id: sale.id, version: bill.version, description: 'extra bag' }));
    s.ds.actor = { id: 'u1', name: 'Arif' };
    s.api.deleteSale(sale.id);
    const log = s.api.auditLog({});
    const forBill = log.rows.filter((r) => r.rowId === sale.id);
    expect(forBill.map((r) => [r.action, r.userName])).toEqual([
      ['delete', 'Arif'],
      ['edit', 'Bilal'],
    ]);
    expect(forBill[1].after).toMatchObject({ description: 'extra bag' });
    expect(forBill[1].before).toMatchObject({ description: null });
    expect(s.api.auditLog({ from: '2000-01-01', to: '2000-01-02' }).count).toBe(0);
  });
});
