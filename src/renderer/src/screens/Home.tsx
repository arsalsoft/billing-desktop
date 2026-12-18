import { useEffect, useState } from 'react';
import type { Dashboard } from '../../../shared/api-types';
import { formatDate, formatQty } from '../../../shared/format';
import { api } from '../api';
import { Money, PageHeader, ShortcutBar, useRowNav } from '../components/common';
import { useKeys } from '../keys';
import { useUi } from '../ui';

export function HomeScreen() {
  const ui = useUi();
  const [d, setD] = useState<Dashboard | null>(null);

  useEffect(() => {
    ui.run(api.dashboard()).then((x) => x && setD(x));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const top = d?.topToCollect ?? [];
  const nav = useRowNav(top, (p) => ui.go({ name: 'party', id: p.id }));
  useKeys({
    // Payment in for the selected party in the "to collect" list.
    'ctrl+enter': () => nav.selected && ui.go({ name: 'payment', kind: 'in', partyId: nav.selected.id }),
  });

  return (
    <div className="screen home-screen">
      <PageHeader title="Today" sub={d && formatDate(d.today)} />

      <section className="tiles">
        <div className="tile">
          <span>Sales today</span>
          <b>{d ? <Money paise={d.salesTotalPaise} /> : '…'}</b>
          <small>{d?.salesCount ?? 0} bills</small>
        </div>
        <div className="tile">
          <span>Received today</span>
          <b>{d ? <Money paise={d.receivedTodayPaise} /> : '…'}</b>
          <small>cash and bank, bills and payments</small>
        </div>
        <div className="tile tile-accent">
          <span>Still to collect</span>
          <b>{d ? <Money paise={d.toCollectPaise} /> : '…'}</b>
          <small>all parties</small>
        </div>
      </section>

      <section className="quick">
        <button type="button" className="btn btn-primary btn-big" onClick={() => ui.go({ name: 'sale' })}>
          New sale <kbd>Alt+S</kbd>
        </button>
        <button type="button" className="btn btn-big" onClick={() => ui.go({ name: 'payment', kind: 'in' })}>
          Payment in <kbd>Alt+P</kbd>
        </button>
        <button type="button" className="btn btn-big" onClick={() => ui.go({ name: 'payment', kind: 'out' })}>
          Payment out <kbd>Alt+O</kbd>
        </button>
        <button type="button" className="btn btn-big" onClick={() => ui.go({ name: 'parties' })}>
          Parties <kbd>Alt+N</kbd>
        </button>
        <button type="button" className="btn btn-big" onClick={() => ui.go({ name: 'items' })}>
          Items <kbd>Alt+I</kbd>
        </button>
        <button type="button" className="btn btn-big" onClick={() => ui.go({ name: 'reports' })}>
          Reports <kbd>Alt+R</kbd>
        </button>
      </section>

      <section className="home-grid">
        <div className="card">
          <h2>To collect — top 10</h2>
          <div className="table-wrap">
            <table className="list" tabIndex={0} onKeyDown={nav.onKeyDown} aria-label="Parties to collect from">
              <thead>
                <tr>
                  <th>Party</th>
                  <th>Phone</th>
                  <th className="c-num">Balance</th>
                  <th />
                </tr>
              </thead>
              <tbody ref={nav.tableRef}>
                {top.map((p, i) => (
                  <tr key={p.id} className={i === nav.sel ? 'sel' : ''} onClick={() => nav.setSel(i)} onDoubleClick={() => ui.go({ name: 'party', id: p.id })}>
                    <td>{p.name}</td>
                    <td>{p.phone ?? ''}</td>
                    <td className="c-num">
                      <Money paise={p.balancePaise} />
                    </td>
                    <td className="c-act">
                      <button type="button" className="btn btn-small" onClick={() => ui.go({ name: 'payment', kind: 'in', partyId: p.id })}>
                        Payment in
                      </button>
                    </td>
                  </tr>
                ))}
                {d && top.length === 0 && (
                  <tr>
                    <td colSpan={4} className="empty">
                      Nobody owes money.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
        <div className="card">
          <h2>Low stock</h2>
          <div className="table-wrap">
            <table className="list">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="c-num">Stock</th>
                  <th className="c-num">Minimum</th>
                </tr>
              </thead>
              <tbody>
                {d?.lowStock.map((i) => (
                  <tr key={i.id} onDoubleClick={() => ui.go({ name: 'item', id: i.id })}>
                    <td>{i.name}</td>
                    <td className="c-num low">
                      {formatQty(i.stockMilli)} {i.unitShort ?? ''}
                    </td>
                    <td className="c-num">{formatQty(i.minStockMilli)}</td>
                  </tr>
                ))}
                {d && d.lowStock.length === 0 && (
                  <tr>
                    <td colSpan={3} className="empty">
                      No item is below its minimum.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <ShortcutBar
        items={[
          { keys: 'Alt+S', label: 'new sale' },
          { keys: 'Alt+P', label: 'payment in' },
          { keys: 'Alt+O', label: 'payment out' },
          { keys: 'Alt+B', label: 'bills' },
          { keys: 'Tab ↑ ↓', label: 'to collect list' },
          { keys: 'Enter', label: 'open party' },
          { keys: 'Ctrl+Enter', label: 'payment in for selected' },
        ]}
      />
    </div>
  );
}
