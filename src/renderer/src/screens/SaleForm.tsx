import { useEffect, useMemo, useRef, useState } from 'react';
import type { BillDetail, ItemOption, PartyOption, SaleInput } from '../../../shared/api-types';
import { calcBill, lineTotal, type DiscountMode } from '../../../shared/bill-math';
import { addDays, formatAmount, formatDate, formatQty, isoDate, secondsNow } from '../../../shared/format';
import { api, newId } from '../api';
import { Balance, Money, PageHeader, ShortcutBar, StatusTag } from '../components/common';
import { DateField, MoneyField, PercentField, QtyField, TimeField } from '../components/fields';
import { SearchSelect } from '../components/SearchSelect';
import { useKeys } from '../keys';
import { FORM_KEYS, keyLabel } from '../../../shared/shortcuts';
import { useUi } from '../ui';
import { useReceipts, type ReceiptAction } from '../printing';

interface Line {
  key: string;
  id?: string; // saved line id when editing
  itemId: string | null;
  itemText: string;
  quantityMilli: number;
  unitId: string | null;
  unitShort: string | null;
  pricePaise: number;
  priceTouched: boolean;
  stockMilli: number;
  /** The item's purchase price when picked (purchase bills: ask to update it). */
  itemPurchasePaise?: number;
}

interface Form {
  id: string;
  version?: number;
  refNumber: string | null;
  deleted: boolean;
  linkedPaise: number;
  linkCount: number;
  party: PartyOption | null;
  partyText: string;
  /** Customer name typed on a counter-party bill (printed on the receipt). */
  nameOnBill: string;
  rates: Record<string, number>;
  txnDate: string;
  txnTime: number;
  dueDate: string;
  dueTouched: boolean;
  description: string;
  lines: Line[];
  discountMode: DiscountMode;
  discountPctMilli: number;
  discountPaise: number;
  roundOff: boolean;
  receivedPaise: number;
  receivedTouched: boolean;
  paymentTypeId: string | null;
  /** Quantity of each item already on this bill when it was opened (for the stock warning). */
  originalQty: Record<string, number>;
}

const emptyLine = (): Line => ({
  key: newId(),
  itemId: null,
  itemText: '',
  quantityMilli: 1000,
  unitId: null,
  unitShort: null,
  pricePaise: 0,
  priceTouched: false,
  stockMilli: 0,
});

/** Sale bills, and purchase bills (kind = 'purchase': supplier, supplier bill no., purchase prices). */
export function SaleForm({ id, kind = 'sale' }: { id?: string; kind?: 'sale' | 'purchase' }) {
  const isPurchase = kind === 'purchase';
  const ui = useUi();
  const settings = ui.settings!;
  const lookups = ui.lookups!;
  const blank = (): Form => {
    const today = isoDate();
    return {
      id: newId(),
      refNumber: null,
      deleted: false,
      linkedPaise: 0,
      linkCount: 0,
      party: null,
      partyText: '',
      nameOnBill: '',
      rates: {},
      txnDate: today,
      txnTime: secondsNow(),
      dueDate: today,
      dueTouched: false,
      description: '',
      lines: [emptyLine()],
      discountMode: 'percent',
      discountPctMilli: 0,
      discountPaise: 0,
      roundOff: settings.roundOffDefault,
      receivedPaise: 0,
      receivedTouched: false,
      paymentTypeId: settings.defaultPaymentTypeId,
      originalQty: {},
    };
  };
  const [f, setF] = useState<Form>(blank);
  const [loading, setLoading] = useState(!!id);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const savingRef = useRef(false);
  const partyRef = useRef<HTMLInputElement>(null);
  const discountRef = useRef<HTMLInputElement>(null);
  const receivedRef = useRef<HTMLInputElement>(null);
  const cellRefs = useRef(new Map<string, HTMLInputElement | null>());
  const cellRef = (key: string, col: string) => (el: HTMLInputElement | null) => {
    cellRefs.current.set(`${key}:${col}`, el);
  };
  const focusCell = (key: string, col: string) =>
    requestAnimationFrame(() => {
      const el = cellRefs.current.get(`${key}:${col}`);
      el?.focus();
      el?.select?.();
    });

  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  useEffect(() => {
    ui.setLeaveGuard(() => dirtyRef.current);
    return () => ui.setLeaveGuard(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const update = (patch: Partial<Form> | ((f: Form) => Partial<Form>)) => {
    setDirty(true);
    setF((cur) => ({ ...cur, ...(typeof patch === 'function' ? patch(cur) : patch) }));
  };

  /** New bills start with the counter party (if the shop has one), ready for items. */
  const startNew = async () => {
    if (isPurchase) {
      requestAnimationFrame(() => partyRef.current?.focus());
      return;
    }
    const counterId = settings.counterPartyId;
    const counter = counterId ? await api.partyOption(counterId) : null;
    if (!counter) {
      requestAnimationFrame(() => partyRef.current?.focus());
      return;
    }
    const rates = await api.partyRates(counter.id);
    // Only if the user has not started typing or picking a party meanwhile.
    setF((cur) => (cur.party || cur.partyText ? cur : { ...cur, party: counter, partyText: counter.name, rates }));
    requestAnimationFrame(() => {
      // Do not pull the cursor away from where the user already is (e.g. Alt+A to the party box).
      const active = document.activeElement;
      if (active && active !== document.body) return;
      document.querySelector<HTMLInputElement>('.lines tbody input')?.focus();
    });
  };

  // ------------------------------------------------------------- load bill
  useEffect(() => {
    if (!id) {
      startNew();
      return;
    }
    (async () => {
      const bill = (await ui.run(api.bill(id))) as BillDetail | null | undefined;
      if (!bill) {
        setLoading(false);
        return;
      }
      const party = bill.partyId ? await api.partyOption(bill.partyId) : null;
      const rates = bill.partyId && !isPurchase ? await api.partyRates(bill.partyId) : {};
      const items = await Promise.all([...new Set(bill.lines.map((l) => l.itemId).filter(Boolean) as string[])].map((i) => api.item(i)));
      const stockOf = new Map(items.filter(Boolean).map((i) => [i!.id, i!.stockMilli]));
      const purchaseOf = new Map(items.filter(Boolean).map((i) => [i!.id, i!.purchasePricePaise]));
      const originalQty: Record<string, number> = {};
      for (const l of bill.lines) if (l.itemId) originalQty[l.itemId] = (originalQty[l.itemId] ?? 0) + l.quantityMilli;
      const discountMode: DiscountMode =
        calcBill({ lines: bill.lines, discountMode: 'percent', discountPctMilli: bill.discountPctMilli, discountPaise: 0, roundOff: false })
          .discountPaise === bill.discountPaise
          ? 'percent'
          : 'amount';
      setF({
        id: bill.id,
        version: bill.version,
        refNumber: bill.refNumber,
        deleted: bill.deleted,
        linkedPaise: bill.linkedPaise,
        linkCount: bill.links.length,
        party,
        partyText: bill.partyId ? (party?.name ?? bill.partyName) : (bill.walkInName ?? ''),
        nameOnBill: bill.partyId ? (bill.walkInName ?? '') : '',
        rates,
        txnDate: bill.txnDate,
        txnTime: bill.txnTimeSeconds ?? 0,
        dueDate: bill.dueDate ?? bill.txnDate,
        dueTouched: true,
        description: bill.description ?? '',
        lines: bill.lines.map((l) => ({
          key: newId(),
          id: l.id,
          itemId: l.itemId,
          itemText: l.itemName + (l.itemDeleted ? ' (deleted item)' : ''),
          quantityMilli: l.quantityMilli,
          unitId: l.unitId,
          unitShort: l.unitShort,
          pricePaise: l.pricePaise,
          priceTouched: true,
          stockMilli: l.itemId ? (stockOf.get(l.itemId) ?? 0) : 0,
          itemPurchasePaise: l.itemId ? purchaseOf.get(l.itemId) : undefined,
        })),
        discountMode,
        discountPctMilli: bill.discountPctMilli,
        discountPaise: bill.discountPaise,
        // Keep the bill's own choice: on if it had a round off, or if its total is already whole.
        roundOff: bill.roundOffPaise !== 0 || (bill.totalPaise % 100 === 0 && settings.roundOffDefault),
        receivedPaise: bill.paidPaise,
        receivedTouched: true,
        paymentTypeId: bill.paymentTypeId,
        originalQty,
      });
      setLoading(false);
      if (!bill.deleted) requestAnimationFrame(() => partyRef.current?.focus());
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // ------------------------------------------------------------------ math
  const validLines = f.lines.filter((l) => l.itemId && l.quantityMilli > 0);
  const math = calcBill({
    lines: validLines,
    discountMode: f.discountMode,
    discountPctMilli: f.discountPctMilli,
    discountPaise: f.discountPaise,
    roundOff: f.roundOff,
  });
  const walkIn = !f.party;
  const isCounter = !isPurchase && !!f.party && f.party.id === settings.counterPartyId;
  // Received follows the total for walk-in and counter sales, and stays 0 for a credit party, until typed.
  const received = f.receivedTouched ? f.receivedPaise : !isPurchase && (walkIn || isCounter) ? math.totalPaise : 0;
  const due = math.totalPaise - received - f.linkedPaise;
  // A purchase lowers the party's balance (we owe them); a sale raises it.
  const balanceAfter = f.party ? f.party.balancePaise + (f.version ? 0 : (isPurchase ? -1 : 1) * (math.totalPaise - received)) : 0;

  const shortStock = useMemo(() => {
    const want: Record<string, number> = {};
    for (const l of f.lines) if (l.itemId) want[l.itemId] = (want[l.itemId] ?? 0) + l.quantityMilli;
    const out = new Set<string>();
    for (const l of f.lines) {
      if (!l.itemId) continue;
      const available = l.stockMilli + (f.originalQty[l.itemId] ?? 0);
      if (want[l.itemId] > available) out.add(l.key);
    }
    return out;
  }, [f.lines, f.originalQty]);

  // ---------------------------------------------------------------- party
  const pickParty = async (p: PartyOption) => {
    const rates = isPurchase ? {} : await api.partyRates(p.id);
    update((cur) => ({
      party: p,
      partyText: p.name,
      rates,
      dueDate: cur.dueTouched ? cur.dueDate : addDays(cur.txnDate, p.paymentTermDays ?? 0),
      // Re-price lines whose price was not typed.
      lines: cur.lines.map((l) => (l.itemId && !l.priceTouched && rates[l.itemId] !== undefined ? { ...l, pricePaise: rates[l.itemId] } : l)),
    }));
    focusCell(f.lines[0].key, 'item');
  };
  /** Purchase: a new supplier from the typed name, then picked. */
  const addSupplier = async (name: string) => {
    const r = await ui.run(
      api.saveParty({
        id: newId(), name, phone: null, address: null, partyType: 'supplier', paymentTermId: null,
        openingBalancePaise: 0, openingBalanceDate: f.txnDate, rates: [],
      }),
    );
    if (!r) return;
    const p = await api.partyOption(r.id);
    if (p) {
      ui.toast(`Supplier ${name} added`);
      await pickParty(p);
    }
  };

  const pickWalkIn = async (name: string) => {
    // With a counter party, a typed name goes on a counter-party bill; without one, a plain walk-in.
    const counter = settings.counterPartyId ? await api.partyOption(settings.counterPartyId) : null;
    if (counter) {
      await pickParty(counter);
      update({ nameOnBill: name });
      return;
    }
    update((cur) => ({
      party: null,
      partyText: name,
      nameOnBill: '',
      rates: {},
      dueDate: cur.dueTouched ? cur.dueDate : cur.txnDate,
    }));
    focusCell(f.lines[0].key, 'item');
  };

  // ---------------------------------------------------------------- lines
  const setLine = (key: string, patch: Partial<Line>) =>
    update((cur) => ({ lines: cur.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) }));

  const pickItem = (key: string, it: ItemOption) => {
    const special = f.rates[it.id];
    setLine(key, {
      itemId: it.id,
      itemText: it.name,
      unitId: it.unitId,
      unitShort: it.unitShort,
      pricePaise: isPurchase ? it.purchasePricePaise : (special ?? it.salePricePaise),
      itemPurchasePaise: it.purchasePricePaise,
      priceTouched: false,
      stockMilli: it.stockMilli,
    });
    focusCell(key, 'qty');
  };

  const addLineAfter = (key: string) => {
    const line = emptyLine();
    update((cur) => {
      const i = cur.lines.findIndex((l) => l.key === key);
      const lines = [...cur.lines];
      lines.splice(i + 1, 0, line);
      return { lines };
    });
    focusCell(line.key, 'item');
  };

  const removeLine = (key: string) => {
    const i = f.lines.findIndex((l) => l.key === key);
    if (f.lines.length === 1) {
      const line = emptyLine();
      update({ lines: [line] });
      focusCell(line.key, 'item');
      return;
    }
    update((cur) => ({ lines: cur.lines.filter((l) => l.key !== key) }));
    const next = f.lines[i - 1] ?? f.lines[i + 1];
    focusCell(next.key, 'item');
  };

  const lineKeys = (key: string, col: 'item' | 'qty' | 'price') => (e: React.KeyboardEvent<HTMLInputElement>) => {
    const i = f.lines.findIndex((l) => l.key === key);
    if ((e.ctrlKey || e.metaKey) && e.key === 'Delete') {
      e.preventDefault();
      removeLine(key);
    } else if (e.key === 'Enter' && !e.ctrlKey && !e.altKey && col !== 'item') {
      e.preventDefault();
      if (col === 'qty') focusCell(key, 'price');
      else if (i === f.lines.length - 1) addLineAfter(key);
      else focusCell(f.lines[i + 1].key, 'item');
    } else if (e.key === 'ArrowDown' && col !== 'item' && i < f.lines.length - 1) {
      e.preventDefault();
      focusCell(f.lines[i + 1].key, col);
    } else if (e.key === 'ArrowUp' && col !== 'item' && i > 0) {
      e.preventDefault();
      focusCell(f.lines[i - 1].key, col);
    }
  };

  // ----------------------------------------------------------------- save
  const receipts = useReceipts();
  const isNew = f.version === undefined;

  /** Print / PDF / share this bill: straight away if it is saved and unchanged, else save first. */
  const receiptAction = (action: ReceiptAction) => {
    if (loading) return;
    if (!isNew && (!dirty || f.deleted)) {
      receipts.run(action, { kind: 'sale', id: f.id });
      return;
    }
    save(false, action);
  };

  const save = async (andNew: boolean, then?: ReceiptAction) => {
    if (savingRef.current || f.deleted || loading) return;
    if (validLines.length === 0) {
      ui.toast('Add at least one item.', 'error');
      focusCell(f.lines[0].key, 'item');
      return;
    }
    if (f.lines.some((l) => !l.itemId && l.itemText.trim())) {
      ui.toast('One line has an item name that was not picked from the list.', 'error');
      return;
    }
    // Purchase: the price paid can become the item's purchase price.
    let updateItemPrices = false;
    if (isPurchase) {
      const changed = validLines.filter((l) => l.itemPurchasePaise !== undefined && l.pricePaise !== l.itemPurchasePaise);
      if (changed.length > 0) {
        updateItemPrices = await ui.confirm('Update item purchase price?', {
          yes: 'Update',
          body: (
            <ul className="plain">
              {changed.map((l) => (
                <li key={l.key}>
                  {l.itemText}: {formatAmount(l.itemPurchasePaise!)} → <b>{formatAmount(l.pricePaise)}</b>
                </li>
              ))}
            </ul>
          ),
        });
      }
    }
    savingRef.current = true;
    setSaving(true);
    const input: SaleInput = {
      kind,
      refNumber: isPurchase ? f.refNumber : undefined,
      updateItemPrices,
      id: f.id,
      version: f.version,
      partyId: f.party?.id ?? null,
      walkInName: isPurchase ? null : f.party ? (isCounter ? f.nameOnBill.trim() || null : null) : f.partyText.trim() || null,
      txnDate: f.txnDate,
      txnTimeSeconds: f.txnTime,
      dueDate: f.dueDate < f.txnDate ? f.txnDate : f.dueDate,
      description: f.description,
      lines: validLines.map((l) => ({ id: l.id, itemId: l.itemId!, quantityMilli: l.quantityMilli, unitId: l.unitId, pricePaise: l.pricePaise })),
      discountMode: f.discountMode,
      discountPctMilli: f.discountPctMilli,
      discountPaise: f.discountPaise,
      roundOff: f.roundOff,
      receivedPaise: received,
      paymentTypeId: f.paymentTypeId,
    };
    const r = await ui.run(api.saveSale(input));
    setSaving(false);
    if (!r) {
      savingRef.current = false;
      return;
    }
    // A repeat save of the same bill (double press) changes nothing and says nothing.
    if (!r.duplicate) {
      ui.toast(`${isPurchase ? 'Purchase' : 'Bill'} ${r.refNumber ?? ''} saved — ${formatAmount(math.totalPaise)}`);
      for (const w of r.warnings) ui.toast(w, 'warn');
      // New sale bills print straight away when the shop wants that; any failure leaves the bill saved.
      if (!isPurchase) {
        if (then) receipts.run(then, { kind: 'sale', id: r.id });
        else if (isNew && ui.receipt!.printAfterSave) receipts.autoPrint({ kind: 'sale', id: r.id });
      }
    }
    setDirty(false);
    dirtyRef.current = false;
    if (andNew && f.version === undefined) {
      setF(blank());
      savingRef.current = false;
      startNew();
    } else if (andNew) {
      ui.replace({ name: kind }); // savingRef stays set: this form is done
    } else {
      ui.back(); // savingRef stays set: this form is done
    }
  };

  const remove = async () => {
    if (f.version === undefined || f.deleted) return;
    const ok = await ui.confirm(`Delete bill ${f.refNumber ?? ''}?`, {
      danger: true,
      yes: 'Delete',
      body: (
        <>
          <p>The bill moves to Deleted bills and can be restored. Its stock and balance are put back.</p>
          {f.linkCount > 0 && (
            <p className="warn-text">
              Rs {formatAmount(f.linkedPaise)} of payments is linked to this bill. The link is removed and the payment stays with the
              party as advance.
            </p>
          )}
        </>
      ),
    });
    if (!ok) return;
    const r = await ui.run(api.deleteSale(f.id));
    if (!r) return;
    ui.toast(`Bill ${f.refNumber ?? ''} deleted`);
    for (const w of r.warnings) ui.toast(w, 'warn');
    setDirty(false);
    dirtyRef.current = false;
    ui.back();
  };

  const restore = async () => {
    if (!f.deleted) return;
    const r = await ui.run(api.restoreSale(f.id).then(() => true));
    if (r) {
      ui.toast(`Bill ${f.refNumber ?? ''} restored`);
      ui.replace({ name: kind, id: f.id });
    }
  };

  useKeys({
    [FORM_KEYS.save]: () => save(false),
    [FORM_KEYS.saveAndNew]: () => save(true),
    ...(isPurchase
      ? {}
      : {
          [FORM_KEYS.print]: () => receiptAction('print'),
          [FORM_KEYS.pdf]: () => receiptAction('pdf'),
          [FORM_KEYS.share]: () => receiptAction('share'),
        }),
    'alt+d': () => remove(),
    'alt+a': () => partyRef.current?.focus(),
    'ctrl+r': () => restore(),
  });

  if (loading) return <div className="loading">Loading bill…</div>;
  const readOnly = f.deleted;

  return (
    <div className="screen sale-screen">
      <PageHeader
        title={isPurchase ? (f.version === undefined ? 'New purchase' : `Purchase bill ${f.refNumber ?? ''}`) : f.version === undefined ? 'New sale' : `Sale bill ${f.refNumber ?? ''}`}
        sub={f.deleted ? <span className="tag tag-deleted">Deleted</span> : f.version !== undefined && <StatusTag status={due <= 0 ? 'paid' : due >= math.totalPaise ? 'unpaid' : 'partial'} />}
      >
        {!isNew && !isPurchase && (
          <>
            <button type="button" className="btn" onClick={() => receiptAction('share')} title="Saves a PDF and opens its folder">
              Share <kbd>Alt+W</kbd>
            </button>
            <button type="button" className="btn" onClick={() => receiptAction('pdf')}>
              PDF <kbd>Alt+F</kbd>
            </button>
          </>
        )}
        {f.deleted ? (
          <>
            {!isPurchase && (
              <button type="button" className="btn" onClick={() => receiptAction('print')}>
                Print <kbd>Ctrl+P</kbd>
              </button>
            )}
            <button type="button" className="btn btn-primary" onClick={restore}>
              Restore <kbd>Ctrl+R</kbd>
            </button>
          </>
        ) : (
          <>
            {!isNew && (
              <button type="button" className="btn btn-danger-outline" onClick={remove}>
                Delete <kbd>Alt+D</kbd>
              </button>
            )}
            {!isPurchase && (
              <button type="button" className="btn" disabled={saving} onClick={() => receiptAction('print')}>
                {isNew || dirty ? 'Save and print' : 'Print'} <kbd>Ctrl+P</kbd>
              </button>
            )}
            <button type="button" className="btn" disabled={saving} onClick={() => save(true)}>
              Save and new <kbd>{keyLabel(FORM_KEYS.saveAndNew)}</kbd>
            </button>
            <button type="button" className="btn btn-primary" disabled={saving} onClick={() => save(false)}>
              Save <kbd>Ctrl+S</kbd>
            </button>
          </>
        )}
      </PageHeader>

      <fieldset className="sale-body" disabled={readOnly}>
        <section className="sale-top card">
          <label className="field party-field">
            <span>{isPurchase ? 'Supplier (name or phone)' : 'Party (name or phone)'}</span>
            <SearchSelect<PartyOption>
              ref={partyRef}
              value={f.partyText}
              onChange={(t) => update({ partyText: t, party: null, nameOnBill: '', rates: {} })}
              search={(t) => api.searchParties(t)}
              onPick={pickParty}
              optionKey={(p) => p.id}
              placeholder={isPurchase ? 'Type the supplier name or phone' : 'Type a party name or phone, or a walk-in name'}
              renderOption={(p) => (
                <div className="opt">
                  <span>
                    <b>{p.name}</b> {p.phone && <small>{p.phone}</small>}
                  </span>
                  <Balance paise={p.balancePaise} />
                </div>
              )}
              extra={(t) => isPurchase ? ({
                label: <span>Add new supplier: <b>{t}</b></span>,
                pick: () => addSupplier(t),
              }) : ({
                label: settings.counterPartyId ? (
                  <span>
                    Counter sale, name on bill: <b>{t}</b>
                  </span>
                ) : (
                  <span>
                    Walk-in customer: <b>{t}</b>
                  </span>
                ),
                pick: () => pickWalkIn(t),
              })}
              onEmptyEnter={isPurchase ? undefined : () => pickWalkIn('')}
            />
            <div className="party-info">
              {isCounter ? (
                <span className="counter-info">
                  <span className="tag tag-counter">Counter sale</span>
                  <input
                    className="name-on-bill"
                    value={f.nameOnBill}
                    placeholder="Customer name on bill (optional)"
                    aria-label="Customer name on bill"
                    onChange={(e) => update({ nameOnBill: e.target.value })}
                  />
                </span>
              ) : f.party ? (
                <>
                  Balance now <Balance paise={f.party.balancePaise} />
                  {f.version === undefined && math.totalPaise > 0 && (
                    <>
                      {' '}· after this bill <Balance paise={balanceAfter} />
                    </>
                  )}
                </>
              ) : (
                <span className="muted">
                  {isPurchase ? 'Pick the supplier, or type a new name to add one' : f.partyText.trim() ? 'Walk-in (not a saved party): must be paid in full' : 'Walk-in customer'}
                </span>
              )}
            </div>
          </label>
          <label className="field">
            <span>{isPurchase ? 'Supplier bill no.' : 'Bill no.'}</span>
            {isPurchase ? (
              <input value={f.refNumber ?? ''} onChange={(e) => update({ refNumber: e.target.value })} aria-label="Supplier bill number" />
            ) : (
              <input value={f.refNumber ?? 'Next number'} readOnly tabIndex={-1} className="readonly" />
            )}
          </label>
          <label className="field">
            <span>Date</span>
            <DateField
              value={f.txnDate}
              onValue={(d) =>
                update((cur) => ({ txnDate: d, dueDate: cur.dueTouched ? cur.dueDate : addDays(d, cur.party?.paymentTermDays ?? 0) }))
              }
            />
          </label>
          <label className="field small">
            <span>Time</span>
            <TimeField value={f.txnTime} onValue={(s) => update({ txnTime: s })} />
          </label>
          <label className="field">
            <span>Due date</span>
            <DateField value={f.dueDate} onValue={(d) => update({ dueDate: d, dueTouched: true })} />
          </label>
        </section>

        <section className="card lines-card">
          <table className="lines">
            <thead>
              <tr>
                <th className="c-no">#</th>
                <th>Item (name or code)</th>
                <th className="c-num">Qty</th>
                <th className="c-unit">Unit</th>
                <th className="c-num">Price / unit</th>
                <th className="c-num">Amount</th>
                <th className="c-x" />
              </tr>
            </thead>
            <tbody>
              {f.lines.map((l, i) => (
                <tr key={l.key}>
                  <td className="c-no">{i + 1}</td>
                  <td>
                    <SearchSelect<ItemOption>
                      ref={cellRef(l.key, 'item')}
                      value={l.itemText}
                      onChange={(t) => setLine(l.key, { itemText: t, itemId: null })}
                      search={(t) => api.searchItems(t)}
                      onPick={(it) => pickItem(l.key, it)}
                      optionKey={(it) => it.id}
                      ariaLabel={`Item line ${i + 1}`}
                      renderOption={(it) => (
                        <div className="opt">
                          <span>
                            <b>{it.name}</b> {it.code && <small>{it.code}</small>}
                          </span>
                          <span className="opt-right">
                            <Money paise={f.rates[it.id] ?? it.salePricePaise} />
                            {f.rates[it.id] !== undefined && <em className="special"> special</em>}
                            <small className={it.stockMilli <= 0 ? 'low' : ''}>
                              {' '}
                              · stock {formatQty(it.stockMilli)} {it.unitShort ?? ''}
                            </small>
                          </span>
                        </div>
                      )}
                      onEmptyEnter={() => discountRef.current?.focus()}
                      onKeyDown={lineKeys(l.key, 'item')}
                    />
                    {!isPurchase && shortStock.has(l.key) && (
                      <div className="line-warn">Only {formatQty(l.stockMilli + (f.originalQty[l.itemId!] ?? 0))} in stock</div>
                    )}
                    {l.itemId && f.rates[l.itemId] !== undefined && l.pricePaise === f.rates[l.itemId] && (
                      <div className="line-note">Special rate for this party</div>
                    )}
                  </td>
                  <td className="c-num">
                    <QtyField
                      ref={cellRef(l.key, 'qty')}
                      value={l.quantityMilli}
                      onValue={(q) => setLine(l.key, { quantityMilli: q })}
                      onKeyDown={lineKeys(l.key, 'qty')}
                      aria-label={`Quantity line ${i + 1}`}
                    />
                  </td>
                  <td className="c-unit">{l.unitShort ?? ''}</td>
                  <td className="c-num">
                    <MoneyField
                      ref={cellRef(l.key, 'price')}
                      value={l.pricePaise}
                      onValue={(p) => setLine(l.key, { pricePaise: p, priceTouched: true })}
                      onKeyDown={lineKeys(l.key, 'price')}
                      aria-label={`Price line ${i + 1}`}
                    />
                  </td>
                  <td className="c-num amount">{l.itemId ? formatAmount(lineTotal(l.quantityMilli, l.pricePaise)) : ''}</td>
                  <td className="c-x">
                    <button type="button" className="icon-btn" title="Remove line (Ctrl+Delete)" tabIndex={-1} onClick={() => removeLine(l.key)}>
                      ×
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!readOnly && (
            <button type="button" className="btn btn-link" tabIndex={-1} onClick={() => addLineAfter(f.lines[f.lines.length - 1].key)}>
              + Add line
            </button>
          )}
        </section>

        <section className="sale-bottom">
          <div className="card note-card">
            <label className="field">
              <span>Note</span>
              <textarea rows={3} value={f.description} onChange={(e) => update({ description: e.target.value })} />
            </label>
          </div>
          <div className="card totals-card">
            <div className="t-row">
              <span>Subtotal</span>
              <Money paise={math.subtotalPaise} />
            </div>
            <div className="t-row discount-row">
              <span>Discount</span>
              <span className="discount-inputs">
                <PercentField
                  ref={discountRef}
                  value={f.discountMode === 'percent' ? f.discountPctMilli : math.discountPctMilli}
                  onValue={(v) => update({ discountMode: 'percent', discountPctMilli: v })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      receivedRef.current?.focus();
                    }
                  }}
                  aria-label="Discount percent"
                />
                <em>%</em>
                <MoneyField
                  value={f.discountMode === 'amount' ? f.discountPaise : math.discountPaise}
                  blankZero
                  onValue={(v) => update({ discountMode: 'amount', discountPaise: v })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      receivedRef.current?.focus();
                    }
                  }}
                  aria-label="Discount amount"
                />
                <em>Rs</em>
              </span>
            </div>
            <div className="t-row">
              <label className="check">
                <input type="checkbox" checked={f.roundOff} onChange={(e) => update({ roundOff: e.target.checked })} /> Round off
              </label>
              <span className="muted">{math.roundOffPaise > 0 ? '+' : ''}{formatAmount(math.roundOffPaise)}</span>
            </div>
            <div className="t-row total-row">
              <span>Total</span>
              <Money paise={math.totalPaise} />
            </div>
            <div className="t-row">
              <span>{isPurchase ? 'Paid now' : 'Received now'}</span>
              <span className="received-inputs">
                <MoneyField
                  ref={receivedRef}
                  value={received}
                  onValue={(v) => update({ receivedPaise: v, receivedTouched: true })}
                  aria-label="Received now"
                />
                <select
                  value={f.paymentTypeId ?? ''}
                  onChange={(e) => update({ paymentTypeId: e.target.value || null })}
                  aria-label="Payment type"
                >
                  {lookups.paymentTypes.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </span>
            </div>
            {f.linkedPaise > 0 && (
              <div className="t-row muted">
                <span>Paid later (linked)</span>
                <Money paise={f.linkedPaise} />
              </div>
            )}
            <div className={`t-row due-row ${due < 0 ? 'advance' : ''}`}>
              <span>{due < 0 ? 'Advance (in party\'s favour)' : 'Balance due'}</span>
              <Money paise={Math.abs(due)} />
            </div>
            {walkIn && due > 0 && <div className="warn-text">A walk-in sale must be paid in full.</div>}
            {isCounter && due > 0 && (
              <div className="warn-text">
                Rs {formatAmount(due)} left unpaid is added to the balance of {f.party!.name}.
              </div>
            )}
            {f.dueDate && due > 0 && <div className="muted small">Due on {formatDate(f.dueDate)}</div>}
          </div>
        </section>
      </fieldset>

      <ShortcutBar
        items={[
          { keys: 'Alt+A', label: 'party' },
          { keys: 'Enter', label: 'next field / pick' },
          { keys: '↑ ↓', label: 'move in list or lines' },
          { keys: 'Enter on empty item', label: 'go to discount' },
          { keys: 'Ctrl+Del', label: 'remove line' },
          { keys: 'Ctrl+S', label: 'save' },
          { keys: keyLabel(FORM_KEYS.saveAndNew), label: 'save and new' },
          ...(isPurchase ? [] : [{ keys: 'Ctrl+P', label: isNew ? 'save and print' : 'print' }]),
          { keys: 'Esc', label: 'back' },
        ]}
      />
    </div>
  );
}
