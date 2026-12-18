import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SaleTabStore } from '../src/renderer/src/sale-tabs';
import { unitChoices, unitRate } from '../src/shared/units';
import { makeShop, stock, type Shop } from './fixture';

describe('several sale bills open as tabs', () => {
  let n = 0;
  const store = () => new SaleTabStore<{ total: number }>(() => `t${++n}`);
  it('starts with "Sale 1"; + adds "Sale 2" and shows it; forms are remembered per tab', () => {
    const s = store();
    expect(s.tabs.map((t) => t.no)).toEqual([1]);
    const first = s.active;
    s.remember(first, { total: 500 }, true, 'Ali');
    const second = s.add();
    expect(s.active).toBe(second.id);
    expect(s.tabs.map((t) => t.no)).toEqual([1, 2]);
    s.activate(first);
    expect(s.current.form).toEqual({ total: 500 });
    expect(s.current.party).toBe('Ali');
    expect(s.anyDirty()).toBe(true);
  });
  it('closing a tab shows the one before; the last tab starts over as Sale 1', () => {
    const s = store();
    const a = s.active;
    const b = s.add().id;
    const c = s.add().id;
    s.close(c);
    expect(s.active).toBe(b);
    s.cycle(1);
    expect(s.active).toBe(a);
    s.close(a);
    s.close(b);
    expect(s.tabs).toHaveLength(1);
    expect(s.tabs[0]).toMatchObject({ no: 1, form: null, dirty: false });
    expect(s.anyDirty()).toBe(false);
  });
  it('after "save and new" the tab starts over; listeners hear changes', () => {
    const s = store();
    let heard = 0;
    const stop = s.subscribe(() => heard++);
    s.remember(s.active, { total: 1 }, true, 'X');
    s.restart(s.active);
    expect(s.current).toMatchObject({ form: null, dirty: false, party: '' });
    stop();
    s.add();
    expect(heard).toBe(2);
  });
});

describe('units on bill lines', () => {
  let s: Shop;
  let kg: string;
  let gm: string;
  let rice: string;
  beforeEach(() => {
    s = makeShop();
    kg = s.ds.insert('units', { name: 'Kilograms', short_name: 'Kg' }).id;
    gm = s.ds.insert('units', { name: 'Grams', short_name: 'Gm' }).id;
    s.ds.insert('unit_conversions', { base_unit_id: kg, secondary_unit_id: gm, rate: 1000 });
    rice = s.api.saveItem({
      id: randomUUID(), name: 'Rice', code: null, categoryId: null, unitId: kg, salePricePaise: 20000,
      purchasePricePaise: 15000, openingStockMilli: 10_000, openingStockDate: '2026-06-01', minStockMilli: 0,
    }).id;
  });
  afterEach(() => s.db.close());

  it('an item offers its own unit and the units it converts to', () => {
    const { units, conversions } = s.api.lookups();
    expect(unitChoices(kg, units, conversions).map((u) => u.shortName)).toEqual(['Kg', 'Gm']);
    expect(unitChoices(s.ids.pcs, units, conversions).map((u) => u.shortName)).toEqual(['Pcs']);
    expect(unitRate(kg, gm, conversions)).toBe(1000);
    expect(unitRate(kg, kg, conversions)).toBe(1);
    expect(unitRate(kg, s.ids.pcs, conversions)).toBeNull();
  });

  it('a line in grams takes stock off in kilograms; the history shows the line as entered', () => {
    const r = s.api.saveSale(s.sale({ lines: [{ itemId: rice, quantityMilli: 500_000, unitId: gm, pricePaise: 20 }], receivedPaise: 10000 }));
    expect(s.api.bill(r.id)!.totalPaise).toBe(10000); // 500 g x Rs 0.20
    expect(stock(s, rice)).toBe(9_500); // 10 kg - 0.5 kg
    const last = s.api.itemHistory(rice).at(-1)!;
    expect(last).toMatchObject({ changeMilli: -500, qtyMilli: 500_000, unitShort: 'Gm', pricePaise: 20, status: 'paid', txnType: 'sale', txnId: r.id });
    // the same bill in kilograms
    s.api.saveSale(s.sale({ lines: [{ itemId: rice, quantityMilli: 1_500, unitId: kg, pricePaise: 20000 }] }));
    expect(stock(s, rice)).toBe(8_000);
  });
});

describe('categories and units: add and rename', () => {
  let s: Shop;
  beforeEach(() => (s = makeShop()));
  afterEach(() => s.db.close());
  it('adds, renames, refuses duplicates and empty names, counts items', () => {
    const seeds = s.api.saveCategory({ name: 'Seeds' }).id;
    expect(() => s.api.saveCategory({ name: 'seeds' })).toThrow(/already/);
    expect(() => s.api.saveCategory({ name: '  ' })).toThrow(/Enter/);
    s.api.saveCategory({ id: seeds, name: 'Seed packets' });
    expect(s.api.categories().map((c) => [c.name, c.items])).toEqual([['Fruit', 2], ['Seed packets', 0]]);
    const bag = s.api.saveUnit({ name: 'Bags', shortName: 'Bag' }).id;
    expect(() => s.api.saveUnit({ name: 'Other', shortName: 'pcs' })).toThrow(/already/);
    s.api.saveUnit({ id: bag, name: 'Bags of 50', shortName: 'Bag50' });
    expect(s.api.units().map((u) => [u.shortName, u.items])).toEqual([['Bag50', 0], ['Pcs', 2]]);
    expect(s.api.lookups().categories.map((c) => c.name)).toContain('Seed packets');
  });
});
