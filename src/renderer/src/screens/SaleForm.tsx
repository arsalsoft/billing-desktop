import { useEffect, useMemo, useRef, useState } from 'react';
import type { BillDetail, BillRow, ItemOption, PartyOption, SaleInput } from '../../../shared/api-types';
import { unitChoices, unitRate } from '../../../shared/units';
import { calcBill, lineTotal, type DiscountMode } from '../../../shared/bill-math';
import { addDays, formatAmount, formatDate, formatQty, isoDate, secondsNow } from '../../../shared/format';
import { api, newId } from '../api';
import { Balance, FormActions, Money, PageHeader, ShortcutBar, StatusTag } from '../components/common';
import { DateField, MoneyField, PercentField, QtyField, TimeField } from '../components/fields';
import { SearchSelect } from '../components/SearchSelect';
import { useKeys } from '../keys';
import { FORM_KEYS, keyLabel } from '../../../shared/shortcuts';
import { useUi } from '../ui';
import { canReceipt, useReceipts, type ReceiptAction } from '../printing';
import { CAN, withKeys } from '../platform';
import { saleTabs } from '../sale-tabs';
import { BILL_KINDS, type BillKind } from '../../../shared/bill-kinds';
import { billRoute } from '../bill-routes';
import { Kbd } from '../shortcut-labels';
import { useAuth } from '../auth';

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
  /** The item's own (base) unit: stock counts in it; other units convert to it. */
  baseUnitId: string | null;
  /** The item's purchase price when picked (purchase bills: ask to update it). */
  itemPurchasePaise?: number;
}

/** Cash: counter party (or walk-in), paid in full. Credit: a real party, nothing received by default. */
export type SaleMode = 'cash' | 'credit';

export interface Form {
  mode: SaleMode;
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
  /** A return's original bill, or the document this bill is made from */
  sourceId: string | null;
  sourceRef: string | null;
  /** Documents: open / converted (and into which bill) */
  docStatus: 'open' | 'converted' | null;
  convertedToId: string | null;
  convertedToRef: string | null;
  /** Cheque number when paid by cheque */
  reference: string;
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
  baseUnitId: null,
});

const SALE_MODE_KEY = 'sale.mode';
/** The last Cash / Credit choice on this computer; Credit when none was made yet. */
export function lastSaleMode(): SaleMode {
  try {
    return localStorage.getItem(SALE_MODE_KEY) === 'cash' ? 'cash' : 'credit';
  } catch {
    return 'credit';
  }
}
function rememberSaleMode(mode: SaleMode) {
  try {
    localStorage.setItem(SALE_MODE_KEY, mode);
  } catch {
    /* not remembered: fine */
  }
}

/**
 * Every kind of bill: sale, purchase, estimate, sale / purchase order, delivery challan, sale /
 * purchase return. What differs comes from shared/bill-kinds (side, money, numbering).
 * fromDoc: a new sale / purchase made from that document (same lines; the document is converted).
 */
export function SaleForm({ id, kind = 'sale', tabId, fromDoc }: { id?: string; kind?: BillKind; tabId?: string; fromDoc?: string }) {
  const info = BILL_KINDS[kind];
  const isSale = kind === 'sale';
  const { isOwner } = useAuth();
  /** Supplier side: purchase prices, a supplier must be picked. */
  const isPurchase = info.side === 'supplier';
  /** A new sale in a tab of the sale screen: its form is remembered while away. */
  const tab = tabId ? saleTabs.tabs.find((t) => t.id === tabId) : undefined;
  /** Whether this tab came back with a form (read before any effect remembers the new one). */
  const restored = useRef(!!tab?.form).current;
  const ui = useUi();
  const settings = ui.settings!;
  const lookups = ui.lookups!;
  const blank = (): Form => {
    const today = isoDate();
    return {
      mode: isSale ? lastSaleMode() : 'credit',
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
      sourceId: null,
      sourceRef: null,
      docStatus: null,
      convertedToId: null,
      convertedToRef: null,
      reference: '',
    };
  };
  const [f, setF] = useState<Form>(() => (tab?.form as Form | null) ?? blank());
  const [loading, setLoading] = useState(!!id);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(() => !!tab?.dirty);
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
    // A bill in a tab stays open when leaving the screen: no question then.
    if (tabId) return;
    ui.setLeaveGuard(() => dirtyRef.current);
    return () => ui.setLeaveGuard(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (tabId) saleTabs.remember(tabId, f, dirty, f.party && f.party.id !== settings.counterPartyId ? f.party.name : f.nameOnBill || (!f.party ? f.partyText : ''));
  }, [f, dirty, tabId]); // eslint-disable-line react-hooks/exhaustive-deps

  const update = (patch: Partial<Form> | ((f: Form) => Partial<Form>)) => {
    setDirty(true);
    setF((cur) => ({ ...cur, ...(typeof patch === 'function' ? patch(cur) : patch) }));
  };

  /** New bills start with the counter party (if the shop has one), ready for items. */
  const startNew = async () => {
    // Credit (the default, like the old program): the party is picked first.
    if (!isSale || lastSaleMode() === 'credit') {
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
    if (!id && restored) {
      requestAnimationFrame(() => {
        const empty = [...document.querySelectorAll<HTMLInputElement>('.lines tbody tr td:nth-child(2) input')].find((el) => !el.value);
        (empty ?? partyRef.current)?.focus();
      });
      return;
    }
    if (!id && !fromDoc) {
      startNew();
      return;
    }
    (async () => {
      const bill = (await ui.run(api.bill((id ?? fromDoc)!))) as BillDetail | null | undefined;
      if (!bill) {
        setLoading(false);
        return;
      }
      const party = bill.partyId ? await api.partyOption(bill.partyId) : null;
      const rates = bill.partyId && !isPurchase ? await api.partyRates(bill.partyId) : {};
      const items = await Promise.all([...new Set(bill.lines.map((l) => l.itemId).filter(Boolean) as string[])].map((i) => api.item(i)));
      const stockOf = new Map(items.filter(Boolean).map((i) => [i!.id, i!.stockMilli]));
      const purchaseOf = new Map(items.filter(Boolean).map((i) => [i!.id, i!.purchasePricePaise]));
      const baseOf = new Map(items.filter(Boolean).map((i) => [i!.id, i!.unitId]));
      const counterBill = !bill.partyId || bill.partyId === settings.counterPartyId;
      const originalQty: Record<string, number> = {};
      for (const l of bill.lines) if (l.itemId) originalQty[l.itemId] = (originalQty[l.itemId] ?? 0) + l.quantityMilli;
      const discountMode: DiscountMode =
        calcBill({ lines: bill.lines, discountMode: 'percent', discountPctMilli: bill.discountPctMilli, discountPaise: 0, roundOff: false })
          .discountPaise === bill.discountPaise
          ? 'percent'
          : 'amount';
      setF({
        mode: counterBill || bill.paidPaise >= bill.totalPaise ? 'cash' : 'credit',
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
          baseUnitId: l.itemId ? (baseOf.get(l.itemId) ?? null) : null,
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
        sourceId: bill.sourceId,
        sourceRef: bill.sourceRef,
        docStatus: bill.docStatus,
        convertedToId: bill.convertedToId,
        convertedToRef: bill.convertedToRef,
        reference: bill.reference ?? '',
      });
      if (fromDoc) {
        // A new bill from the document: same party and lines, today's date, nothing paid yet.
        const today = isoDate();
        setF((cur) => ({
          ...cur,
          id: newId(),
          version: undefined,
          refNumber: null,
          deleted: false,
          linkedPaise: 0,
          linkCount: 0,
          txnDate: today,
          txnTime: secondsNow(),
          dueDate: addDays(today, cur.party?.paymentTermDays ?? 0),
          receivedPaise: 0,
          receivedTouched: false,
          paymentTypeId: settings.defaultPaymentTypeId,
          originalQty: {},
          sourceId: fromDoc,
          sourceRef: bill.refNumber,
          docStatus: null,
          convertedToId: null,
          convertedToRef: null,
          reference: '',
          mode: !cur.party || cur.party.id === settings.counterPartyId ? 'cash' : 'credit',
          lines: cur.lines.map((l) => ({ ...l, key: newId(), id: undefined })),
        }));
        setDirty(true);
      }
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
  // Received follows the total on a cash sale and stays 0 on a credit sale, until typed.
  // Documents take no money. A sale: follows the total when Cash, 0 when Credit. Others: a walk-in
  // or counter customer settles at once; a party's entry goes on its account. Until typed.
  const received = !info.money
    ? 0
    : f.receivedTouched
      ? f.receivedPaise
      : isSale
        ? f.mode === 'cash'
          ? math.totalPaise
          : 0
        : !isPurchase && (walkIn || isCounter)
          ? math.totalPaise
          : 0;
  const due = math.totalPaise - received - f.linkedPaise;
  // A purchase lowers the party's balance (we owe them); a sale raises it.
  // + = the party owes more: sale and purchase return; - = purchase and sale return; documents 0
  const effectSign = !info.money ? 0 : kind === 'sale' || kind === 'purchase_return' ? 1 : -1;
  const balanceAfter = f.party ? f.party.balancePaise + (f.version ? 0 : effectSign * (math.totalPaise - received)) : 0;

  const shortStock = useMemo(() => {
    const want: Record<string, number> = {};
    const baseQty = (l: Line) => Math.round(l.quantityMilli / (unitRate(l.baseUnitId, l.unitId, lookups.conversions) ?? 1));
    for (const l of f.lines) if (l.itemId) want[l.itemId] = (want[l.itemId] ?? 0) + baseQty(l);
    const out = new Set<string>();
    for (const l of f.lines) {
      if (!l.itemId) continue;
      const available = l.stockMilli + (f.originalQty[l.itemId] ?? 0);
      if (want[l.itemId] > available) out.add(l.key);
    }
    return out;
  }, [f.lines, f.originalQty, lookups.conversions]);

  // ---------------------------------------------------------------- party
  const pickParty = async (p: PartyOption) => {
    if (isSale && f.mode === 'credit' && p.id === settings.counterPartyId) {
      ui.toast('A credit sale needs the customer\'s own party. Switch to Cash for a counter sale.', 'warn');
      return;
    }
    const rates = isPurchase ? {} : await api.partyRates(p.id);
    update((cur) => ({
      // A party's own name means the bill goes on its account (Credit); the counter party means Cash.
      mode: !isSale ? cur.mode : p.id === settings.counterPartyId ? 'cash' : 'credit',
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
      mode: 'cash',
      party: null,
      partyText: name,
      nameOnBill: '',
      rates: {},
      dueDate: cur.dueTouched ? cur.dueDate : cur.txnDate,
    }));
    focusCell(f.lines[0].key, 'item');
  };

  /** Cash: the counter party (or walk-in), paid in full. Credit: pick the party, nothing received. */
  const setMode = async (mode: SaleMode) => {
    if (!isSale || f.mode === mode || f.deleted) return;
    rememberSaleMode(mode);
    if (mode === 'credit') {
      const keepParty = f.party && f.party.id !== settings.counterPartyId;
      update((cur) => ({ mode, receivedTouched: false, receivedPaise: 0, ...(keepParty ? {} : { party: null, partyText: '', nameOnBill: '', rates: {} }) }));
      requestAnimationFrame(() => partyRef.current?.focus());
      return;
    }
    update({ mode, receivedTouched: false });
    if (!f.party) {
      const counter = settings.counterPartyId ? await api.partyOption(settings.counterPartyId) : null;
      if (counter) {
        const rates = await api.partyRates(counter.id);
        update((cur) => (cur.party ? {} : { party: counter, partyText: counter.name, rates }));
        // like a new cash sale: ready for items (Alt+A goes back to the party box, text selected)
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.lines tbody input')?.focus());
      }
    }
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
      baseUnitId: it.unitId,
    });
    focusCell(key, 'qty');
  };

  /** Another unit for a line: quantity and price convert, so the amount stays the same. */
  const changeUnit = (l: Line, unitId: string) => {
    const from = unitRate(l.baseUnitId, l.unitId, lookups.conversions) ?? 1;
    const to = unitRate(l.baseUnitId, unitId, lookups.conversions);
    if (to === null) return;
    setLine(l.key, {
      unitId,
      unitShort: lookups.units.find((u) => u.id === unitId)?.shortName ?? null,
      quantityMilli: Math.round((l.quantityMilli * to) / from),
      pricePaise: Math.round((l.pricePaise * from) / to),
    });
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
    if (loading || !canReceipt(action)) return;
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
    if (isSale && f.mode === 'credit' && (!f.party || isCounter)) {
      ui.toast('A credit sale needs the customer: pick the party (or switch to Cash).', 'error');
      partyRef.current?.focus();
      return;
    }
    if (f.lines.some((l) => !l.itemId && l.itemText.trim())) {
      ui.toast('One line has an item name that was not picked from the list.', 'error');
      return;
    }
    // Purchase: the price paid can become the item's purchase price.
    let updateItemPrices = false;
    if (kind === 'purchase') {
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
      refNumber: info.number === 'typed' ? f.refNumber : undefined,
      sourceId: f.version === undefined || info.returnOf ? f.sourceId : undefined,
      reference: f.reference,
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
      ui.toast(`${info.label} ${r.refNumber ?? ''} saved — ${formatAmount(math.totalPaise)}`);
      for (const w of r.warnings) ui.toast(w, 'warn');
      // New sale bills print straight away when the shop wants that; any failure leaves the bill saved.
      // (the receipt request 'sale' covers sale and purchase bills; only sales print by themselves)
      if (then) receipts.run(then, { kind: 'sale', id: r.id });
      else if (isSale && isNew) receipts.afterSave({ kind: 'sale', id: r.id }, billRoute(kind, r.id), !andNew);
    }
    setDirty(false);
    dirtyRef.current = false;
    if (tabId && andNew) {
      // the tab starts over as a fresh bill
      saleTabs.restart(tabId);
      setF(blank());
      savingRef.current = false;
      startNew();
    } else if (tabId && saleTabs.tabs.length > 1) {
      // other bills are waiting: close this tab and show the one before
      saleTabs.close(tabId);
    } else if (tabId) {
      saleTabs.close(tabId);
      ui.back();
    } else if (andNew && f.version === undefined) {
      setF(blank());
      savingRef.current = false;
      startNew();
    } else if (andNew) {
      ui.replace(billRoute(kind)); // savingRef stays set: this form is done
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
      ui.replace(billRoute(kind, f.id));
    }
  };

  /** A document becomes a sale / purchase: a new bill with the same lines (saved when the user saves it). */
  const convert = () => {
    if (!info.document || !info.convertsTo || isNew || f.docStatus === 'converted') return;
    if (dirty) {
      ui.toast('Save the changes first.', 'warn');
      return;
    }
    ui.go({ name: info.convertsTo, fromDoc: f.id });
  };

  // Returns: the party's bills of the kind returned (newest first), to pick the original one.
  const [originals, setOriginals] = useState<BillRow[]>([]);
  useEffect(() => {
    if (!info.returnOf || !f.party) {
      setOriginals([]);
      return;
    }
    let live = true;
    api.listBills({ txnType: info.returnOf, partyId: f.party.id, limit: 100 }).then((l) => live && setOriginals(l.rows));
    return () => {
      live = false;
    };
  }, [f.party?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Picking the original bill copies its lines when the return has none yet. */
  const pickOriginal = async (billId: string | null) => {
    const o = originals.find((x) => x.id === billId);
    update({ sourceId: billId, sourceRef: o?.refNumber ?? null });
    if (!billId || f.lines.some((l) => l.itemId)) return;
    const b = await api.bill(billId);
    if (!b) return;
    const items = await Promise.all([...new Set(b.lines.map((l) => l.itemId).filter(Boolean) as string[])].map((i) => api.item(i)));
    const byId = new Map(items.filter(Boolean).map((i) => [i!.id, i!]));
    update({
      lines: b.lines
        .filter((l) => l.itemId && !l.itemDeleted)
        .map((l) => ({
          ...emptyLine(),
          itemId: l.itemId,
          itemText: l.itemName,
          quantityMilli: l.quantityMilli,
          unitId: l.unitId,
          unitShort: l.unitShort,
          pricePaise: l.pricePaise,
          priceTouched: true,
          stockMilli: byId.get(l.itemId!)?.stockMilli ?? 0,
          baseUnitId: byId.get(l.itemId!)?.unitId ?? null,
        })),
    });
  };
  const isCheque = lookups.paymentTypes.find((p) => p.id === f.paymentTypeId)?.kind === 'cheque';

  useKeys({
    'ctrl+shift+c': () => convert(),
    [FORM_KEYS.save]: () => save(false),
    [FORM_KEYS.saveAndNew]: () => save(true),
    [FORM_KEYS.print]: () => receiptAction('print'),
    [FORM_KEYS.pdf]: () => receiptAction('pdf'),
    [FORM_KEYS.share]: () => receiptAction('share'),
    [FORM_KEYS.delete]: () => remove(),
    'alt+a': () => partyRef.current?.focus(),
    [FORM_KEYS.cashCredit]: () => setMode(f.mode === 'cash' ? 'credit' : 'cash'),
    'ctrl+r': () => restore(),
  });

  if (loading) return <div className="loading">Loading bill…</div>;
  // A salesman cannot change an entry from before today (the main process refuses it too).
  const pastForSalesman = !isOwner && !isNew && f.txnDate < isoDate();
  const readOnly = f.deleted || pastForSalesman;

  return (
    <div className="screen sale-screen">
      <PageHeader
        title={f.version === undefined ? `New ${info.label.toLowerCase()}` : `${info.label} ${f.refNumber ?? ''}`}
        sub={
          <>
            {isSale && (
              <span className="mode-switch" role="radiogroup" aria-label="Cash or credit sale">
                <button type="button" role="radio" aria-checked={f.mode === 'cash'} className={f.mode === 'cash' ? 'on' : ''} disabled={f.deleted} onClick={() => setMode('cash')}>
                  Cash
                </button>
                <button type="button" role="radio" aria-checked={f.mode === 'credit'} className={f.mode === 'credit' ? 'on' : ''} disabled={f.deleted} onClick={() => setMode('credit')}>
                  Credit
                </button>
                <Kbd>Alt+C</Kbd>
              </span>
            )}
            {f.deleted ? (
              <span className="tag tag-deleted">Deleted</span>
            ) : info.document ? (
              f.version !== undefined && <span className={`tag ${f.docStatus === 'converted' ? 'tag-paid' : 'tag-partial'}`}>{f.docStatus === 'converted' ? 'Converted' : 'Open'}</span>
            ) : (
              f.version !== undefined && <StatusTag status={due <= 0 ? 'paid' : due >= math.totalPaise ? 'unpaid' : 'partial'} />
            )}
            {pastForSalesman && <span className="muted">From before today: only the owner can change it.</span>}
            {info.document && f.convertedToId && (
              <button type="button" className="btn btn-link" onClick={() => ui.go(billRoute(info.convertsTo!, f.convertedToId!))}>
                {BILL_KINDS[info.convertsTo!].label} {f.convertedToRef ?? ''}
              </button>
            )}
            {!info.document && !info.returnOf && f.sourceId && <span className="muted">from no. {f.sourceRef ?? ''}</span>}
          </>
        }
      >
        {!isNew && CAN.pdfShare && (
          <>
            <button type="button" className="btn" onClick={() => receiptAction('share')} title="Saves a PDF and opens its folder">
              Share <Kbd>Alt+W</Kbd>
            </button>
            <button type="button" className="btn" onClick={() => receiptAction('pdf')}>
              PDF <Kbd>Alt+F</Kbd>
            </button>
          </>
        )}
        {f.deleted ? (
          <>
            {CAN.print && (
              <button type="button" className="btn" onClick={() => receiptAction('print')}>
                Print <Kbd>Ctrl+P</Kbd>
              </button>
            )}
            <button type="button" className="btn btn-primary" onClick={restore}>
              Restore <Kbd>Ctrl+R</Kbd>
            </button>
          </>
        ) : (
          <>
            {info.document && !isNew && f.docStatus !== 'converted' && (
              <button type="button" className="btn btn-primary" onClick={convert} title={`Opens a new ${BILL_KINDS[info.convertsTo!].label.toLowerCase()} with these lines`}>
                Convert to {info.convertsTo} <Kbd>Ctrl+Shift+C</Kbd>
              </button>
            )}
            {!isNew && isOwner && (
              <button type="button" className="btn btn-danger-outline" onClick={remove}>
                Delete <Kbd>Alt+Del</Kbd>
              </button>
            )}
          </>
        )}
      </PageHeader>

      <fieldset className="sale-body" disabled={readOnly}>
        <section className="sale-top card">
          <div className="party-col">
            <label className="field party-field">
              <span>{isPurchase ? 'Supplier (name or phone)' : 'Party (name or phone)'}</span>
              <SearchSelect<PartyOption>
                ref={partyRef}
                value={f.partyText}
                onChange={(t) => update({ partyText: t, party: null, nameOnBill: '', rates: {} })}
                search={(t) => api.searchParties(t)}
                onPick={pickParty}
                optionKey={(p) => p.id}
                placeholder={isPurchase ? 'Type the supplier name or phone' : isSale && f.mode === 'credit' ? 'Credit sale: type the party name or phone' : 'Type a party name or phone, or a walk-in name'}
                renderOption={(p) => (
                  <div className="opt">
                    <span>
                      <b>{p.name}</b> {p.phone && <small>{p.phone}</small>}
                    </span>
                    <Balance paise={p.balancePaise} />
                  </div>
                )}
                extra={(t) => isSale && f.mode === 'credit' ? null : isPurchase ? ({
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
                onEmptyEnter={isPurchase || (isSale && f.mode === 'credit') ? undefined : () => pickWalkIn('')}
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
                    {isSale && f.party.creditLimitPaise !== null && balanceAfter > f.party.creditLimitPaise && (
                      <div className="warn-text">
                        Over the credit limit of Rs {formatAmount(f.party.creditLimitPaise)} by Rs {formatAmount(balanceAfter - f.party.creditLimitPaise)} (you can still save).
                      </div>
                    )}
                  </>
                ) : (
                  <span className="muted">
                    {isPurchase
                      ? 'Pick the supplier, or type a new name to add one'
                      : isSale && f.mode === 'credit'
                        ? 'Pick the party who will pay later'
                        : f.partyText.trim()
                          ? 'Walk-in (not a saved party): must be paid in full'
                          : 'Walk-in customer'}
                  </span>
                )}
              </div>
            </label>
            <label className="desc-line">
              <span>Description</span>
              <textarea
                rows={1}
                value={f.description}
                placeholder="Optional. The box grows as you type."
                onChange={(e) => update({ description: e.target.value })}
              />
            </label>
          </div>
          <label className="field">
            <span>{info.number === 'typed' ? 'Supplier bill no.' : `${info.document || info.returnOf ? info.label : 'Bill'} no.`}</span>
            {info.number === 'typed' ? (
              <input value={f.refNumber ?? ''} onChange={(e) => update({ refNumber: e.target.value })} aria-label="Supplier bill number" />
            ) : (
              <input value={f.refNumber ?? ''} placeholder="Next number" readOnly tabIndex={-1} className="readonly" />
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
          {info.money && !info.returnOf && (
            <label className="field">
              <span>Due date</span>
              <DateField value={f.dueDate} onValue={(d) => update({ dueDate: d, dueTouched: true })} />
            </label>
          )}
          {info.returnOf && (
            <label className="field">
              <span>Original bill (optional)</span>
              <select value={f.sourceId ?? ''} onChange={(e) => pickOriginal(e.target.value || null)} disabled={!f.party} aria-label="Original bill">
                <option value="">{f.party ? 'None' : 'Pick the party first'}</option>
                {f.sourceId && !originals.some((o) => o.id === f.sourceId) && <option value={f.sourceId}>No. {f.sourceRef}</option>}
                {originals.map((o) => (
                  <option key={o.id} value={o.id}>
                    No. {o.refNumber ?? '—'} · {formatDate(o.txnDate)} · {formatAmount(o.totalPaise)}
                  </option>
                ))}
              </select>
            </label>
          )}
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
                      placeholder="Item (name or code)"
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
                    {isSale && shortStock.has(l.key) && (
                      <div className="line-warn">Only {formatQty(l.stockMilli + (f.originalQty[l.itemId!] ?? 0))} in stock</div>
                    )}
                    {l.itemId && f.rates[l.itemId] !== undefined && l.pricePaise === f.rates[l.itemId] && (
                      <div className="line-note">Special rate for this party</div>
                    )}
                    {l.itemId && l.baseUnitId && l.unitId && l.unitId !== l.baseUnitId && (() => {
                      const rate = unitRate(l.baseUnitId, l.unitId, lookups.conversions);
                      const base = lookups.units.find((u) => u.id === l.baseUnitId)?.shortName ?? '';
                      return rate ? (
                        <div className="line-note muted">
                          1 {base} = {formatQty(rate * 1000)} {l.unitShort} · Rs {formatAmount(Math.round(l.pricePaise * rate))} per {base}
                        </div>
                      ) : null;
                    })()}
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
                  <td className="c-unit">
                    {(() => {
                      const choices = unitChoices(l.baseUnitId, lookups.units, lookups.conversions);
                      if (!l.itemId || choices.length < 2) return l.unitShort ?? '';
                      return (
                        <select value={l.unitId ?? ''} onChange={(e) => changeUnit(l, e.target.value)} aria-label={`Unit line ${i + 1}`} tabIndex={-1}>
                          {choices.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.shortName}
                            </option>
                          ))}
                        </select>
                      );
                    })()}
                  </td>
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
                    <button type="button" className="icon-btn" title={withKeys('Remove line', 'Ctrl+Delete')} tabIndex={-1} onClick={() => removeLine(l.key)}>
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
          <div className="card totals-card">
            <div className="totals-part">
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
            </div>
            <div className="totals-part">
              <div className="t-row total-row">
                <span>Total</span>
                <Money paise={math.totalPaise} />
              </div>
              {info.money && (<>
              <div className="t-row">
                <span>{kind === 'purchase' ? 'Paid now' : kind === 'sale_return' ? 'Paid back now' : kind === 'purchase_return' ? 'Received back now' : 'Received now'}</span>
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
              {isCheque && received > 0 && (
                <div className="t-row">
                  <span>Cheque no.</span>
                  <input className="cheque-no" value={f.reference} onChange={(e) => update({ reference: e.target.value })} aria-label="Cheque number" />
                </div>
              )}
              {f.linkedPaise > 0 && (
                <div className="t-row muted">
                  <span>Paid later or returned (linked)</span>
                  <Money paise={f.linkedPaise} />
                </div>
              )}
              {info.returnOf ? (
                <div className="t-row due-row advance">
                  <span>{kind === 'sale_return' ? 'Off the customer\'s balance' : 'Off what the shop owes'}</span>
                  <Money paise={Math.max(0, due)} />
                </div>
              ) : (
                <div className={`t-row due-row ${due < 0 ? 'advance' : ''}`}>
                  <span>{due < 0 ? 'Advance (in party\'s favour)' : 'Balance due'}</span>
                  <Money paise={Math.abs(due)} />
                </div>
              )}
              {walkIn && due > 0 && <div className="warn-text">{kind === 'sale_return' ? 'A walk-in return must be paid back in full.' : 'A walk-in sale must be paid in full.'}</div>}
              {isCounter && due > 0 && (
                <div className="warn-text">
                  Rs {formatAmount(due)} left unpaid is added to the balance of {f.party!.name}.
                </div>
              )}
              {f.dueDate && due > 0 && !info.returnOf && <div className="muted small">Due on {formatDate(f.dueDate)}</div>}
              </>)}
              {info.document && <div className="muted small">{info.label}: no stock and no balance change until it is converted.</div>}
            </div>
          </div>
        </section>
      </fieldset>

      {!f.deleted && (
        <FormActions>
          {CAN.print && (
            <button type="button" className="btn" disabled={saving} onClick={() => receiptAction('print')}>
              {isNew || dirty ? 'Save and print' : 'Print'} <Kbd>Ctrl+P</Kbd>
            </button>
          )}
          <button type="button" className="btn" disabled={saving} onClick={() => save(true)}>
            Save and new <Kbd>{keyLabel(FORM_KEYS.saveAndNew)}</Kbd>
          </button>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => save(false)}>
            Save <Kbd>Ctrl+S</Kbd>
          </button>
        </FormActions>
      )}

      <ShortcutBar
        items={[
          ...(isSale ? [{ keys: 'Alt+C', label: 'cash / credit' }] : []),
          ...(tabId ? [{ keys: 'Ctrl+T', label: 'another bill' }, { keys: 'Ctrl+Tab', label: 'next bill' }, { keys: 'Ctrl+W', label: 'close bill' }] : []),
          { keys: 'Alt+A', label: 'party' },
          { keys: 'Enter', label: 'next field / pick' },
          { keys: '↑ ↓', label: 'move in list or lines' },
          { keys: 'Enter on empty item', label: 'go to discount' },
          { keys: 'Ctrl+Del', label: 'remove line' },
          { keys: 'Ctrl+S', label: 'save' },
          { keys: keyLabel(FORM_KEYS.saveAndNew), label: 'save and new' },
          { keys: 'Ctrl+P', label: isNew ? 'save and print' : 'print' },
          { keys: 'Esc', label: 'back' },
        ]}
      />
    </div>
  );
}

/** The sale screen for new bills: several bills open at once as tabs ("Sale 1", "Sale 2", +). */
export function SaleTabs() {
  const ui = useUi();
  const [, setTick] = useState(0);
  useEffect(() => saleTabs.subscribe(() => setTick((n) => n + 1)), []);
  const active = saleTabs.current;

  const close = async (id: string) => {
    const t = saleTabs.tabs.find((x) => x.id === id);
    if (!t) return;
    if (t.dirty) {
      const ok = await ui.confirm(`Close Sale ${t.no} without saving?`, {
        danger: true,
        yes: 'Close, do not save',
        body: <p>This bill has not been saved. Its items and amounts will be lost.</p>,
      });
      if (!ok) return;
    }
    saleTabs.close(id);
  };

  useKeys({
    [FORM_KEYS.newTab]: () => saleTabs.add(),
    [FORM_KEYS.closeTab]: () => close(saleTabs.active),
    [FORM_KEYS.nextTab]: () => saleTabs.cycle(1),
    'ctrl+shift+tab': () => saleTabs.cycle(-1),
  });

  return (
    <div className="sale-tabs-screen">
      <div className="bill-tabs" role="tablist" aria-label="Open bills">
        {saleTabs.tabs.map((t) => (
          <div key={t.id} role="tab" aria-selected={t.id === active.id} className={`bill-tab ${t.id === active.id ? 'active' : ''}`} onClick={() => saleTabs.activate(t.id)}>
            <span>
              Sale {t.no}
              {t.party && <small> · {t.party}</small>}
              {t.dirty && <i className="dirty-dot" title="Not saved" />}
            </span>
            <button
              type="button"
              className="icon-btn"
              title={withKeys('Close this bill', 'Ctrl+W')}
              tabIndex={-1}
              onClick={(e) => {
                e.stopPropagation();
                close(t.id);
              }}
            >
              ×
            </button>
          </div>
        ))}
        <button type="button" className="btn btn-small bill-tab-add" onClick={() => saleTabs.add()} title="Another bill">
          + <Kbd>Ctrl+T</Kbd>
        </button>
      </div>
      <SaleForm key={active.id} tabId={active.id} />
    </div>
  );
}
