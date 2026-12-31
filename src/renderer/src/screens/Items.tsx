import { useEffect, useMemo, useRef, useState } from 'react';
import type { CatalogRow, ItemBatch, ItemDetail, ItemHistoryRow, ItemRow } from '../../../shared/api-types';
import { formatAmount, formatDate, formatQty, isoDate } from '../../../shared/format';
import { api, newId } from '../api';
import { FormActions, Money, PageHeader, ShortcutBar, useRowNav } from '../components/common';
import { DateField, MoneyField, QtyField } from '../components/fields';
import { useKeys } from '../keys';
import { Modal, useUi } from '../ui';
import { FORM_KEYS } from '../../../shared/shortcuts';
import { DateRange, useDateRange } from '../components/DateRange';
import { rowClick, useShowEntry } from '../components/entries';
import { DownloadButton } from '../components/Download';
import { Kbd } from '../shortcut-labels';
import { useAuth } from '../auth';
import { presetRange } from '../../../shared/date-presets';
import type { ExportTable } from '../../../db/exports';
import type { PriceHistoryRow } from '../../../db/price-history';

// ------------------------------------------------------------- batches

/** Within this many days an expiry date is shown as a warning. */
const SOON_DAYS = 30;
const soonDate = () => {
  const d = new Date();
  return isoDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() + SOON_DAYS));
};
const expiryClass = (iso: string | null) => (!iso ? '' : iso < isoDate() ? 'expired' : iso <= soonDate() ? 'expiring' : '');

function Expiry({ date }: { date: string }) {
  const cls = expiryClass(date);
  return (
    <span className={cls}>
      {cls === 'expired' ? 'Expired' : 'Expiry'} {formatDate(date)}
    </span>
  );
}

// ---------------------------------------------------------------- list

type ItemsTab = 'items' | 'categories' | 'units';
const ITEM_TABS: { tab: ItemsTab; label: string; key: string }[] = [
  { tab: 'items', label: 'Items', key: '1' },
  { tab: 'categories', label: 'Categories', key: '2' },
  { tab: 'units', label: 'Units', key: '3' },
];

export function ItemsScreen({ low, id }: { low?: boolean; id?: string } = {}) {
  const [tab, setTab] = useState<ItemsTab>('items');
  useKeys(Object.fromEntries(ITEM_TABS.map((t) => [`alt+${t.key}`, () => setTab(t.tab)])));
  return (
    <div className="screen list-screen">
      <div className="tabs" role="tablist">
        {ITEM_TABS.map((t) => (
          <button key={t.tab} type="button" role="tab" aria-selected={tab === t.tab} className={tab === t.tab ? 'active' : ''} onClick={() => setTab(t.tab)}>
            {t.label} <Kbd>Alt+{t.key}</Kbd>
          </button>
        ))}
      </div>
      {tab === 'items' && <ItemsPanes low={low} id={id} />}
      {tab === 'categories' && <CatalogEditor kind="category" />}
      {tab === 'units' && <CatalogEditor kind="unit" />}
    </div>
  );
}

/** Two panes: items on the left; the selected item and its entries on the right. */
function ItemsPanes({ low, id: initialId }: { low?: boolean; id?: string }) {
  const ui = useUi();
  const { isOwner } = useAuth();
  const [search, setSearch] = useState('');
  const [lowOnly, setLowOnly] = useState(!!low);
  const [expiring, setExpiring] = useState(false);
  const [all, setRows] = useState<ItemRow[]>([]);
  const rows = useMemo(() => (expiring ? all.filter((r) => expiryClass(r.expiryDate)).sort((a, b) => a.expiryDate!.localeCompare(b.expiryDate!)) : all), [all, expiring]);
  const [loaded, setLoaded] = useState(false);
  const [reload, setReload] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);

  useEffect(() => {
    let live = true;
    api.listItems(search, lowOnly).then((r) => {
      if (!live) return;
      setRows(r);
      setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [search, lowOnly, reload]);

  const nav = useRowNav(rows, (i) => ui.go({ name: 'item', id: i.id }));
  const picked = useRef(false);
  useEffect(() => {
    if (!loaded || picked.current || !initialId) return;
    picked.current = true;
    const i = rows.findIndex((r) => r.id === initialId);
    if (i >= 0) nav.setSel(i);
  }, [loaded, rows, initialId]); // eslint-disable-line react-hooks/exhaustive-deps

  useKeys({
    'ctrl+f': () => searchRef.current?.focus(),
    'ctrl+n': () => ui.go({ name: 'itemForm' }),
    'ctrl+l': () => setLowOnly((v) => !v),
  });

  return (
    <>
      <PageHeader title="Items" sub={`${rows.length} items${lowOnly ? ' at or below their minimum stock' : ''}`}>
        <DownloadButton request={() => ({ kind: 'items', search, lowOnly })} />
        {isOwner && (
          <button type="button" className="btn btn-primary" onClick={() => ui.go({ name: 'itemForm' })}>
            New item <Kbd>Ctrl+N</Kbd>
          </button>
        )}
      </PageHeader>
      <div className="panes">
        <section className="card pane-left">
          <input
            ref={searchRef}
            autoFocus
            className="search"
            placeholder="Search name, code, category or batch"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                tableRef.current?.focus();
                nav.onKeyDown(e);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                tableRef.current?.focus();
              }
            }}
          />
          <div className="pane-sub">
            <label className="check">
              <input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} /> Low stock only <Kbd>Ctrl+L</Kbd>
            </label>
            <label className="check">
              <input type="checkbox" checked={expiring} onChange={(e) => setExpiring(e.target.checked)} /> Expiring soon
            </label>
          </div>
          <div className="table-wrap">
            <table className="list pane-list" tabIndex={0} ref={tableRef} onKeyDown={nav.onKeyDown} aria-label="Items">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="c-num">Quantity</th>
                </tr>
              </thead>
              <tbody ref={nav.tableRef}>
                {rows.map((it, i) => (
                  <tr key={it.id} className={i === nav.sel ? 'sel' : ''} onClick={() => nav.setSel(i)} onDoubleClick={() => ui.go({ name: 'item', id: it.id })}>
                    <td className="ellipsis">
                      {it.name}
                      {(it.expiryDate || it.batchNos) && (
                        <small className="batch-line">
                          {it.expiryDate && <Expiry date={it.expiryDate} />}
                          {it.batchNos && <span className="muted">Batch {it.batchNos}</span>}
                        </small>
                      )}
                    </td>
                    <td className={`c-num ${it.lowStock ? 'low' : ''}`}>
                      {formatQty(it.stockMilli)} <small className="muted">{it.unitShort ?? ''}</small>
                    </td>
                  </tr>
                ))}
                {loaded && rows.length === 0 && (
                  <tr>
                    <td colSpan={2} className="empty">
                      {expiring ? 'No item has expired or expires in the next 30 days.' : lowOnly ? 'No item is at or below its minimum.' : 'No item found.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
        {nav.selected ? (
          <ItemPane key={nav.selected.id} itemId={nav.selected.id} onChanged={() => setReload((n) => n + 1)} />
        ) : (
          <section className="card pane-right empty">Pick an item on the left.</section>
        )}
      </div>
      <ShortcutBar
        items={[
          { keys: 'Alt+1..3', label: 'items / categories / units' },
          { keys: 'Ctrl+F', label: 'search' },
          { keys: '↑ ↓', label: 'next item' },
          { keys: 'Enter', label: 'stock history' },
          { keys: 'F2', label: 'edit' },
          { keys: 'Ctrl+J', label: 'adjust stock' },
          { keys: 'Ctrl+L', label: 'low stock only' },
          { keys: 'Ctrl+N', label: 'new item' },
        ]}
      />
    </>
  );
}

const STATUS_WORD: Record<string, string> = { paid: 'Paid', partial: 'Part paid', unpaid: 'Unpaid' };

function ItemPane({ itemId, onChanged }: { itemId: string; onChanged: () => void }) {
  const ui = useUi();
  const { isOwner } = useAuth();
  const [item, setItem] = useState<ItemDetail | null>(null);
  const [history, setHistory] = useState<ItemHistoryRow[]>([]);
  const [adjusting, setAdjusting] = useState(false);
  // owner only (purchase prices): this month's profit and the purchase price history
  const [profit, setProfit] = useState<{ qty: number; sale: number; profit: number } | null>(null);
  const [prices, setPrices] = useState<PriceHistoryRow[]>([]);
  const load = async () => {
    const [i, h] = await Promise.all([api.item(itemId), api.itemHistory(itemId)]);
    setItem(i);
    setHistory(h);
    if (!isOwner) return;
    const month = presetRange('this_month');
    const [t, p] = await Promise.all([
      api.report('itemProfitDetails', { from: month.from, to: month.to, itemId }).catch(() => null) as Promise<ExportTable | null>,
      api.priceHistory(itemId).catch(() => []),
    ]);
    const totals = t?.totals as { qty?: number; sale?: number; profit?: number } | null | undefined;
    setProfit(totals ? { qty: totals.qty ?? 0, sale: totals.sale ?? 0, profit: totals.profit ?? 0 } : null);
    setPrices(p);
  };
  useEffect(() => {
    load();
  }, [itemId]); // eslint-disable-line react-hooks/exhaustive-deps

  useKeys({
    f2: () => ui.go({ name: 'itemForm', id: itemId }),
    'ctrl+j': () => setAdjusting(true),
  });

  const showEntry = useShowEntry();

  if (!item) return <section className="card pane-right" />;
  const unit = ui.lookups!.units.find((u) => u.id === item.unitId)?.shortName ?? '';
  const category = ui.lookups!.categories.find((c) => c.id === item.categoryId)?.name;
  const rows = [...history].reverse(); // newest first
  const open = (r: ItemHistoryRow) => {
    if (!r.txnId) return;
    if (r.txnType) showEntry(r.txnType, r.txnId);
  };
  const isLow = item.stockMilli <= item.minStockMilli;
  return (
    <section className="pane-right">
      <div className="card party-card">
        <div className="pc-main">
          <h2>{item.name}</h2>
          <div className="pc-lines muted">
            {item.code && <span>Code {item.code}</span>}
            {category && <span>{category}</span>}
            <span>Minimum {formatQty(item.minStockMilli)} {unit}</span>
          </div>
        </div>
        <dl className="item-facts">
          <div>
            <dt>Sale price</dt>
            <dd>
              <Money paise={item.salePricePaise} />
            </dd>
          </div>
          {isOwner && (
            <div>
              <dt>Purchase price</dt>
              <dd>
                <Money paise={item.purchasePricePaise} />
              </dd>
            </div>
          )}
          <div>
            <dt>Stock</dt>
            <dd className={isLow ? 'low' : ''}>
              {formatQty(item.stockMilli)} {unit}
            </dd>
          </div>
          {isOwner && (
            <div>
              <dt>Stock value</dt>
              <dd>
                <Money paise={Math.round((item.stockMilli * item.purchasePricePaise) / 1000)} />
              </dd>
            </div>
          )}
        </dl>
        {item.batches.length > 0 && (
          <div className="item-batches">
            <h3>Batches</h3>
            <ul>
              {item.batches.map((b) => (
                <li key={b.id}>
                  {b.batchNo && <b>{b.batchNo}</b>} {b.issueDate && <span className="muted">Issue {formatDate(b.issueDate)}</span>} {b.expiryDate && <Expiry date={b.expiryDate} />}
                </li>
              ))}
            </ul>
          </div>
        )}
        {isOwner && profit && (
          <div className="item-profit">
            <h3>Profit this month</h3>
            <dl className="item-facts">
              <div>
                <dt>Sold</dt>
                <dd>
                  {formatQty(profit.qty)} {unit}
                </dd>
              </div>
              <div>
                <dt>Sales</dt>
                <dd>
                  <Money paise={profit.sale} />
                </dd>
              </div>
              <div>
                <dt>Profit</dt>
                <dd className={profit.profit < 0 ? 'low' : ''}>
                  <Money paise={profit.profit} />
                </dd>
              </div>
            </dl>
          </div>
        )}
        {isOwner && prices.length > 0 && (
          <div className="price-history">
            <h3>Purchase price history</h3>
            <ul>
              {prices.slice(0, 5).map((p, i) => (
                <li key={`${p.effectiveFrom}-${i}`}>
                  <span className="muted">from {formatDate(p.effectiveFrom)}</span> <Money paise={p.purchasePricePaise} />
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="pc-actions">
          <button type="button" className="btn btn-small" onClick={() => ui.go({ name: 'item', id: itemId })}>
            Stock history <Kbd>Enter</Kbd>
          </button>
          {isOwner && (
            <>
              <button type="button" className="btn btn-small" onClick={() => ui.go({ name: 'reports', tab: 'itemProfitDetails', itemId, preset: 'this_month' })}>
                Profit…
              </button>
              <button type="button" className="btn btn-small" onClick={() => ui.go({ name: 'itemForm', id: itemId })}>
                Edit <Kbd>F2</Kbd>
              </button>
              <button type="button" className="btn btn-small btn-primary" onClick={() => setAdjusting(true)}>
                Adjust stock <Kbd>Ctrl+J</Kbd>
              </button>
            </>
          )}
        </div>
      </div>
      <div className="card pane-table">
        <div className="pane-sub">
          <h2>Entries</h2>
        </div>
        <div className="table-wrap">
          <table className="list">
            <thead>
              <tr>
                <th>Type</th>
                <th>Party / reason</th>
                <th>Date</th>
                <th className="c-num">Quantity</th>
                <th className="c-num">Price</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={r.txnId ? 'r-click' : ''} {...rowClick(() => open(r))}>
                  <td>{r.label}</td>
                  <td className="ellipsis">{r.partyName ?? ''}</td>
                  <td>{formatDate(r.date)}</td>
                  <td className="c-num">
                    {formatQty(r.qtyMilli)} <small className="muted">{r.unitShort ?? unit}</small>
                  </td>
                  <td className="c-num">{r.pricePaise ? formatAmount(r.pricePaise) : ''}</td>
                  <td>{r.status ? <span className={`tag tag-${r.status === 'paid' ? 'paid' : 'unpaid'}`}>{STATUS_WORD[r.status] ?? r.status}</span> : ''}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="empty">
                    No entries yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      {adjusting && (
        <AdjustDialog
          item={item}
          unit={unit}
          onClose={(saved) => {
            setAdjusting(false);
            if (saved) {
              load();
              onChanged();
            }
          }}
        />
      )}
    </section>
  );
}

/** Categories or units: add and rename. */
function CatalogEditor({ kind }: { kind: 'category' | 'unit' }) {
  const ui = useUi();
  const [rows, setRows] = useState<CatalogRow[]>([]);
  const [editing, setEditing] = useState<{ id: string | null; name: string; shortName: string } | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const load = () => (kind === 'category' ? api.categories() : api.units()).then(setRows);
  useEffect(() => {
    load();
  }, [kind]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (editing) requestAnimationFrame(() => nameRef.current?.focus());
  }, [editing?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const nav = useRowNav(rows, (r) => setEditing({ id: r.id, name: r.name, shortName: r.shortName ?? '' }));
  const save = async () => {
    if (!editing) return;
    const r = await ui.run(kind === 'category' ? api.saveCategory({ id: editing.id, name: editing.name }) : api.saveUnit(editing));
    if (!r) return;
    ui.toast(`${kind === 'category' ? 'Category' : 'Unit'} ${editing.id ? 'renamed' : 'added'}`);
    setEditing(null);
    await ui.reloadLookups();
    load();
  };
  useKeys({
    'ctrl+n': () => setEditing({ id: null, name: '', shortName: '' }),
    f2: () => nav.selected && setEditing({ id: nav.selected.id, name: nav.selected.name, shortName: nav.selected.shortName ?? '' }),
    'ctrl+s': () => save(),
  });
  const title = kind === 'category' ? 'Categories' : 'Units';
  return (
    <>
      <PageHeader title={title} sub={`${rows.length} ${title.toLowerCase()}`}>
        <button type="button" className="btn btn-primary" onClick={() => setEditing({ id: null, name: '', shortName: '' })}>
          {`Add ${kind}`} <Kbd>Ctrl+N</Kbd>
        </button>
      </PageHeader>
      {editing && (
        <div
          className="card catalog-edit"
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              save();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setEditing(null);
            }
          }}
        >
          <label className="field">
            <span>{editing.id ? `Rename ${kind}` : `New ${kind}`}</span>
            <input ref={nameRef} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder={kind === 'unit' ? 'e.g. Kilograms' : 'e.g. Seeds'} />
          </label>
          {kind === 'unit' && (
            <label className="field">
              <span>Short name (on bills)</span>
              <input value={editing.shortName} onChange={(e) => setEditing({ ...editing, shortName: e.target.value })} placeholder="e.g. Kg" />
            </label>
          )}
          <button type="button" className="btn btn-primary" onClick={save}>
            Save <Kbd>Enter</Kbd>
          </button>
          <button type="button" className="btn" onClick={() => setEditing(null)}>
            Cancel <Kbd>Esc</Kbd>
          </button>
        </div>
      )}
      <div className="card table-card">
        <div className="table-wrap">
          <table className="list" tabIndex={0} onKeyDown={nav.onKeyDown} aria-label={title}>
            <thead>
              <tr>
                <th>Name</th>
                {kind === 'unit' && <th>Short name</th>}
                <th className="c-num">Items</th>
              </tr>
            </thead>
            <tbody ref={nav.tableRef}>
              {rows.map((r, i) => (
                <tr key={r.id} className={i === nav.sel ? 'sel' : ''} onClick={() => nav.setSel(i)} onDoubleClick={() => setEditing({ id: r.id, name: r.name, shortName: r.shortName ?? '' })}>
                  <td>{r.name}</td>
                  {kind === 'unit' && <td>{r.shortName}</td>}
                  <td className="c-num">{r.items}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <ShortcutBar
        items={[
          { keys: 'Alt+1..3', label: 'items / categories / units' },
          { keys: '↑ ↓', label: 'select' },
          { keys: 'Enter / F2', label: 'rename' },
          { keys: 'Ctrl+N', label: 'add' },
          { keys: 'Esc', label: 'back' },
        ]}
      />
    </>
  );
}

// -------------------------------------------------------- item + history

export function ItemScreen({ id }: { id: string }) {
  const ui = useUi();
  const [item, setItem] = useState<ItemDetail | null>(null);
  const [history, setHistory] = useState<ItemHistoryRow[]>([]);
  const [adjusting, setAdjusting] = useState(false);

  const load = async () => {
    const [i, h] = await Promise.all([api.item(id), api.itemHistory(id)]);
    setItem(i);
    setHistory(h);
  };
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const [range, setRange] = useDateRange('itemHistory', 'all');
  // Filtered after the running stock is worked out, so "stock after" stays right.
  const rows = [...history].filter((r) => (!range.from || r.date >= range.from) && (!range.to || r.date <= range.to)).reverse(); // newest first
  const nav = useRowNav(rows, () => undefined);

  const remove = async () => {
    if (!item || item.deleted) return;
    const ok = await ui.confirm(`Delete item ${item.name}?`, {
      danger: true,
      yes: 'Delete',
      body: <p>The item is hidden from lists and searches. Old bills keep showing it.</p>,
    });
    if (ok && (await ui.run(api.deleteItem(id).then(() => true))) === true) {
      ui.toast('Item deleted');
      ui.back();
    }
  };
  const restore = async () => {
    if (item?.deleted && (await ui.run(api.restoreItem(id).then(() => true))) === true) {
      ui.toast('Item restored');
      load();
    }
  };

  useKeys({
    f2: () => ui.go({ name: 'itemForm', id }),
    'ctrl+j': () => !item?.deleted && setAdjusting(true),
    [FORM_KEYS.delete]: () => remove(),
  });

  if (!item) return <div className="loading">Loading…</div>;
  const unit = ui.lookups!.units.find((u) => u.id === item.unitId)?.shortName ?? '';
  return (
    <div className="screen list-screen">
      <PageHeader
        title={item.name}
        sub={
          <>
            Stock <b className={item.stockMilli <= item.minStockMilli ? 'low' : ''}>{formatQty(item.stockMilli)} {unit}</b> · Sale{' '}
            <Money paise={item.salePricePaise} /> · Purchase <Money paise={item.purchasePricePaise} />
            {item.deleted && <span className="tag tag-deleted">Deleted</span>}
          </>
        }
      >
        {item.deleted ? (
          <button type="button" className="btn btn-primary" onClick={restore}>
            Restore
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-danger-outline" onClick={remove}>
              Delete <Kbd>Alt+Del</Kbd>
            </button>
            <button type="button" className="btn" onClick={() => ui.go({ name: 'itemForm', id })}>
              Edit <Kbd>F2</Kbd>
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setAdjusting(true)}>
              Adjust stock <Kbd>Ctrl+J</Kbd>
            </button>
          </>
        )}
      </PageHeader>
      <div className="filters">
        <DateRange value={range} onChange={setRange} />
        <DownloadButton request={() => ({ kind: 'itemHistory', itemId: id, from: range.from, to: range.to })} />
      </div>
      <div className="card table-card">
        <h2>Stock history</h2>
        <div className="table-wrap">
          <table className="list" tabIndex={0} onKeyDown={nav.onKeyDown}>
            <thead>
              <tr>
                <th>Date</th>
                <th>Entry</th>
                <th>No.</th>
                <th>Party / reason</th>
                <th className="c-num">In</th>
                <th className="c-num">Out</th>
                <th className="c-num">Stock after</th>
              </tr>
            </thead>
            <tbody ref={nav.tableRef}>
              {rows.map((r, i) => (
                <tr key={r.id} className={i === nav.sel ? 'sel' : ''} onClick={() => nav.setSel(i)}>
                  <td>{formatDate(r.date)}</td>
                  <td>{r.label}</td>
                  <td>{r.refNumber ?? ''}</td>
                  <td>{r.partyName ?? ''}</td>
                  <td className="c-num">{r.changeMilli > 0 ? formatQty(r.changeMilli) : ''}</td>
                  <td className="c-num">{r.changeMilli < 0 ? formatQty(-r.changeMilli) : ''}</td>
                  <td className={`c-num ${r.runningMilli < 0 ? 'low' : ''}`}>{formatQty(r.runningMilli)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {adjusting && (
        <AdjustDialog
          item={item}
          unit={unit}
          onClose={(saved) => {
            setAdjusting(false);
            if (saved) load();
          }}
        />
      )}
      <ShortcutBar
        items={[
          { keys: 'Ctrl+J', label: 'adjust stock' },
          { keys: 'Alt+D', label: 'dates' },
          { keys: 'Ctrl+Shift+D', label: 'download' },
          { keys: 'F2', label: 'edit' },
          { keys: 'Esc', label: 'back' },
        ]}
      />
    </div>
  );
}

function AdjustDialog({ item, unit, onClose }: { item: ItemDetail; unit: string; onClose: (saved: boolean) => void }) {
  const ui = useUi();
  const [direction, setDirection] = useState<'add' | 'reduce'>('add');
  const [qty, setQty] = useState(0);
  const [date, setDate] = useState(isoDate);
  const [reason, setReason] = useState('');
  const qtyRef = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  useEffect(() => qtyRef.current?.focus(), []);

  const save = async () => {
    if (busy.current) return;
    busy.current = true;
    const r = await ui.run(api.adjustStock({ itemId: item.id, direction, quantityMilli: qty, date, reason }));
    busy.current = false;
    if (r) {
      ui.toast(`Stock ${direction === 'add' ? 'added' : 'removed'}: ${formatQty(qty)} ${unit}`);
      onClose(true);
    }
  };

  const after = item.stockMilli + (direction === 'add' ? qty : -qty);
  return (
    <Modal title={`Adjust stock — ${item.name}`} onClose={() => onClose(false)}>
      <div
        className="modal-body"
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            save();
          }
        }}
      >
        <div className="segmented" role="radiogroup">
          <label>
            <input type="radio" checked={direction === 'add'} onChange={() => setDirection('add')} /> Add stock
          </label>
          <label>
            <input type="radio" checked={direction === 'reduce'} onChange={() => setDirection('reduce')} /> Remove stock
          </label>
        </div>
        <div className="row">
          <label className="field">
            <span>Quantity ({unit})</span>
            <QtyField ref={qtyRef} value={qty} onValue={setQty} />
          </label>
          <label className="field">
            <span>Date</span>
            <DateField value={date} onValue={setDate} />
          </label>
        </div>
        <label className="field">
          <span>Reason</span>
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. damaged, counted, gift" />
        </label>
        <p className="muted">
          Stock now {formatQty(item.stockMilli)} → after {formatQty(after)} {unit}
        </p>
      </div>
      <div className="modal-actions">
        <button type="button" className="btn" onClick={() => onClose(false)}>
          Cancel <Kbd>Esc</Kbd>
        </button>
        <button type="button" className="btn btn-primary" onClick={save}>
          Save <Kbd>Ctrl+S</Kbd>
        </button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- form

const emptyBatch = (): ItemBatch => ({ id: newId(), batchNo: null, issueDate: null, expiryDate: null });

export function ItemForm({ id }: { id?: string }) {
  const ui = useUi();
  const [itemId] = useState(() => id ?? newId());
  const [version, setVersion] = useState<number | undefined>();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [unitId, setUnitId] = useState('');
  const [sale, setSale] = useState(0);
  const [purchase, setPurchase] = useState(0);
  const [opening, setOpening] = useState(0);
  const [openingDate, setOpeningDate] = useState(isoDate);
  const [minStock, setMinStock] = useState(0);
  const [batches, setBatches] = useState<ItemBatch[]>(() => (id ? [] : [emptyBatch()]));
  const [stock, setStock] = useState<number | null>(null);
  const [loading, setLoading] = useState(!!id);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const nameRef = useRef<HTMLInputElement>(null);
  const saving = useRef(false);

  useEffect(() => {
    ui.setLeaveGuard(() => dirtyRef.current);
    return () => ui.setLeaveGuard(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!id) {
      nameRef.current?.focus();
      return;
    }
    api.item(id).then((i) => {
      if (i) {
        setVersion(i.version);
        setName(i.name);
        setCode(i.code ?? '');
        setCategoryId(i.categoryId ?? '');
        setUnitId(i.unitId ?? '');
        setSale(i.salePricePaise);
        setPurchase(i.purchasePricePaise);
        setOpening(i.openingStockMilli);
        setOpeningDate(i.openingStockDate ?? isoDate());
        setMinStock(i.minStockMilli);
        setStock(i.stockMilli);
        setBatches(i.batches.length ? i.batches : [emptyBatch()]);
      }
      setLoading(false);
      requestAnimationFrame(() => nameRef.current?.focus());
    });
  }, [id]);

  const touch = <T,>(set: (v: T) => void) => (v: T) => {
    setDirty(true);
    set(v);
  };

  const setBatch = (batchId: string, patch: Partial<ItemBatch>) => touch(setBatches)(batches.map((b) => (b.id === batchId ? { ...b, ...patch } : b)));
  const removeBatch = (batchId: string) => {
    const left = batches.filter((b) => b.id !== batchId);
    touch(setBatches)(left.length ? left : [emptyBatch()]);
  };

  const save = async () => {
    if (saving.current) return;
    if (!name.trim()) {
      ui.toast('Enter the brand name.', 'error');
      nameRef.current?.focus();
      return;
    }
    saving.current = true;
    const r = await ui.run(
      api.saveItem({
        id: itemId,
        version,
        name,
        code,
        categoryId: categoryId || null,
        unitId: unitId || null,
        salePricePaise: sale,
        purchasePricePaise: purchase,
        openingStockMilli: opening,
        openingStockDate: openingDate,
        minStockMilli: minStock,
        batches,
      }),
    );
    saving.current = false;
    if (!r) return;
    ui.toast(`Item ${name} saved`);
    setDirty(false);
    dirtyRef.current = false;
    if (id) ui.back();
    else ui.replace({ name: 'item', id: r.id });
  };

  useKeys({ 'ctrl+s': () => save() });

  if (loading) return <div className="loading">Loading…</div>;
  return (
    <div className="screen form-screen">
      <PageHeader title={id ? 'Edit item' : 'New item'} sub={stock !== null && `Stock now ${formatQty(stock)} (worked out from entries, not typed)`} />
      <div className="form-scroll">
        <section className="card narrow">
          <div className="row">
            <label className="field grow">
              <span>Brand name *</span>
              <input ref={nameRef} value={name} onChange={(e) => touch(setName)(e.target.value)} />
            </label>
            <label className="field">
              <span>Code</span>
              <input value={code} onChange={(e) => touch(setCode)(e.target.value)} />
            </label>
          </div>
          <div className="row">
            <label className="field">
              <span>Unit</span>
              <select value={unitId} onChange={(e) => touch(setUnitId)(e.target.value)}>
                <option value="">None</option>
                {ui.lookups!.units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.shortName} — {u.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Category</span>
              <select value={categoryId} onChange={(e) => touch(setCategoryId)(e.target.value)}>
                <option value="">None</option>
                {ui.lookups!.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="row">
            <label className="field">
              <span>Opening stock</span>
              <QtyField value={opening} onValue={touch(setOpening)} />
            </label>
            <label className="field">
              <span>As of date</span>
              <DateField value={openingDate} onValue={touch(setOpeningDate)} />
            </label>
            <label className="field">
              <span>Minimum stock (warning)</span>
              <QtyField value={minStock} onValue={touch(setMinStock)} />
            </label>
          </div>
          <div className="row">
            <label className="field">
              <span>Sale price</span>
              <MoneyField value={sale} onValue={touch(setSale)} />
            </label>
            <label className="field">
              <span>Purchase price</span>
              <MoneyField value={purchase} onValue={touch(setPurchase)} />
            </label>
          </div>
        </section>
        <section className="card narrow batch-card">
          <div className="batch-head">
            <h2>Batch</h2>
            <span className="muted small">All of these may be left empty. A month as printed on the pack works too, e.g. 12/2027.</span>
            <button type="button" className="btn btn-small" onClick={() => touch(setBatches)([...batches, emptyBatch()])}>
              Add another batch
            </button>
          </div>
          {batches.map((b, i) => (
            <div className="row batch-row" key={b.id}>
              <label className="field grow">
                <span>Batch number</span>
                <input value={b.batchNo ?? ''} onChange={(e) => setBatch(b.id, { batchNo: e.target.value })} aria-label={`Batch number ${i + 1}`} />
              </label>
              <label className="field">
                <span>Issue date</span>
                <DateField value={b.issueDate ?? ''} optional month="first" onValue={(d) => setBatch(b.id, { issueDate: d || null })} />
              </label>
              <label className="field">
                <span>Expiry date</span>
                <DateField value={b.expiryDate ?? ''} optional month="last" onValue={(d) => setBatch(b.id, { expiryDate: d || null })} />
              </label>
              <button type="button" className="btn btn-small" onClick={() => removeBatch(b.id)} disabled={batches.length === 1 && !b.batchNo && !b.issueDate && !b.expiryDate}>
                Remove
              </button>
            </div>
          ))}
        </section>
      </div>
      <FormActions>
        <button type="button" className="btn btn-primary" onClick={save}>
          Save <Kbd>Ctrl+S</Kbd>
        </button>
      </FormActions>
      <ShortcutBar items={[{ keys: 'Tab', label: 'next field' }, { keys: 'Ctrl+S', label: 'save' }, { keys: 'Esc', label: 'back' }]} />
    </div>
  );
}
