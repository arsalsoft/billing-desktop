import { useEffect, useRef, useState } from 'react';
import type { ItemDetail, ItemHistoryRow, ItemRow } from '../../../shared/api-types';
import { formatAmount, formatDate, formatQty, isoDate } from '../../../shared/format';
import { api, newId } from '../api';
import { Money, PageHeader, ShortcutBar, useRowNav } from '../components/common';
import { DateField, MoneyField, QtyField } from '../components/fields';
import { useKeys } from '../keys';
import { Modal, useUi } from '../ui';
import { FORM_KEYS } from '../../../shared/shortcuts';
import { DateRange, useDateRange } from '../components/DateRange';
import { DownloadButton } from '../components/Download';

// ---------------------------------------------------------------- list

export function ItemsScreen() {
  const ui = useUi();
  const [search, setSearch] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [rows, setRows] = useState<ItemRow[]>([]);
  const searchRef = useRef<HTMLInputElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);

  useEffect(() => {
    let live = true;
    api.listItems(search, lowOnly).then((r) => live && setRows(r));
    return () => {
      live = false;
    };
  }, [search, lowOnly]);

  const nav = useRowNav(rows, (i) => ui.go({ name: 'item', id: i.id }));
  useKeys({
    'ctrl+f': () => searchRef.current?.focus(),
    'ctrl+n': () => ui.go({ name: 'itemForm' }),
    f2: () => nav.selected && ui.go({ name: 'itemForm', id: nav.selected.id }),
    'ctrl+l': () => setLowOnly((v) => !v),
  });

  return (
    <div className="screen list-screen">
      <PageHeader title="Items" sub={`${rows.length} items`}>
        <DownloadButton request={() => ({ kind: 'items', search, lowOnly })} />
        <button type="button" className="btn btn-primary" onClick={() => ui.go({ name: 'itemForm' })}>
          New item <kbd>Ctrl+N</kbd>
        </button>
      </PageHeader>
      <div className="filters">
        <input
          ref={searchRef}
          autoFocus
          className="search"
          placeholder="Search name, code or category"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'Enter') {
              tableRef.current?.focus();
              nav.onKeyDown(e);
            }
          }}
        />
        <label className="check">
          <input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} /> Low stock only <kbd>Ctrl+L</kbd>
        </label>
      </div>
      <div className="card table-card">
        <div className="table-wrap">
          <table className="list" tabIndex={0} ref={tableRef} onKeyDown={nav.onKeyDown}>
            <thead>
              <tr>
                <th>Name</th>
                <th>Code</th>
                <th>Category</th>
                <th className="c-num">Sale price</th>
                <th className="c-num">Purchase price</th>
                <th className="c-num">Stock</th>
                <th>Unit</th>
              </tr>
            </thead>
            <tbody ref={nav.tableRef}>
              {rows.map((it, i) => (
                <tr key={it.id} className={i === nav.sel ? 'sel' : ''} onClick={() => nav.setSel(i)} onDoubleClick={() => ui.go({ name: 'item', id: it.id })}>
                  <td>{it.name}</td>
                  <td>{it.code ?? ''}</td>
                  <td>{it.categoryName ?? ''}</td>
                  <td className="c-num">{formatAmount(it.salePricePaise)}</td>
                  <td className="c-num">{formatAmount(it.purchasePricePaise)}</td>
                  <td className={`c-num ${it.lowStock ? 'low' : ''}`}>
                    {formatQty(it.stockMilli)} {it.lowStock && <span className="tag tag-unpaid">Low</span>}
                  </td>
                  <td>{it.unitShort ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <ShortcutBar
        items={[
          { keys: 'Ctrl+F', label: 'search' },
          { keys: '↑ ↓', label: 'select' },
          { keys: 'Enter', label: 'open item' },
          { keys: 'F2', label: 'edit' },
          { keys: 'Ctrl+N', label: 'new item' },
          { keys: 'Ctrl+L', label: 'low stock only' },
          { keys: 'Esc', label: 'back' },
        ]}
      />
    </div>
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
            Stock <b className={item.stockMilli < item.minStockMilli ? 'low' : ''}>{formatQty(item.stockMilli)} {unit}</b> · Sale{' '}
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
              Delete <kbd>Alt+Del</kbd>
            </button>
            <button type="button" className="btn" onClick={() => ui.go({ name: 'itemForm', id })}>
              Edit <kbd>F2</kbd>
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setAdjusting(true)}>
              Adjust stock <kbd>Ctrl+J</kbd>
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
          Cancel <kbd>Esc</kbd>
        </button>
        <button type="button" className="btn btn-primary" onClick={save}>
          Save <kbd>Ctrl+S</kbd>
        </button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- form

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
      }
      setLoading(false);
      requestAnimationFrame(() => nameRef.current?.focus());
    });
  }, [id]);

  const touch = <T,>(set: (v: T) => void) => (v: T) => {
    setDirty(true);
    set(v);
  };

  const save = async () => {
    if (saving.current) return;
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
      <PageHeader title={id ? 'Edit item' : 'New item'} sub={stock !== null && `Stock now ${formatQty(stock)} (worked out from entries, not typed)`}>
        <button type="button" className="btn btn-primary" onClick={save}>
          Save <kbd>Ctrl+S</kbd>
        </button>
      </PageHeader>
      <section className="card narrow">
        <div className="row">
          <label className="field grow">
            <span>Name *</span>
            <input ref={nameRef} value={name} onChange={(e) => touch(setName)(e.target.value)} />
          </label>
          <label className="field">
            <span>Code</span>
            <input value={code} onChange={(e) => touch(setCode)(e.target.value)} />
          </label>
        </div>
        <div className="row">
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
            <span>Minimum stock (low stock warning)</span>
            <QtyField value={minStock} onValue={touch(setMinStock)} />
          </label>
        </div>
      </section>
      <ShortcutBar items={[{ keys: 'Tab', label: 'next field' }, { keys: 'Ctrl+S', label: 'save' }, { keys: 'Esc', label: 'back' }]} />
    </div>
  );
}
