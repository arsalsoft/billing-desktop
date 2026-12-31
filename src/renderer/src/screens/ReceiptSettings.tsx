import { useEffect, useMemo, useRef, useState } from 'react';
import { renderReceiptHtml } from '../../../shared/receipt/render';
import type { Paper, ReceiptDoc, ReceiptSettings, ReceiptShow } from '../../../shared/receipt/types';
import { PAPERS, isThermal } from '../../../shared/receipt/types';
import type { PrinterEntry } from '../../../shared/ipc';
import fontBold from '../../../../resources/fonts/NotoNaskhArabic-Bold.woff2?url';
import fontRegular from '../../../../resources/fonts/NotoNaskhArabic-Regular.woff2?url';
import { api } from '../api';
import { useKeys } from '../keys';
import { useUi } from '../ui';
import { Kbd } from '../shortcut-labels';

const SHOW_LABELS: { key: keyof ReceiptShow; label: string }[] = [
  { key: 'shopLogo', label: "Shop's logo" },
  { key: 'phone', label: 'Phone' },
  { key: 'address', label: 'Address' },
  { key: 'previousBalance', label: 'Previous balance and total balance' },
  { key: 'youSave', label: '"You save" line' },
  { key: 'note', label: 'Description / note' },
  { key: 'terms', label: 'Terms text' },
  { key: 'signature', label: 'Signature line (A4)' },
  { key: 'unit', label: 'Unit column' },
];

/** Made-up bill for the preview when the shop has no bill yet. */
function sampleDoc(shopName: string): ReceiptDoc {
  return {
    kind: 'sale',
    shop: { name: shopName || 'Your shop', phone: '0300-0000000', address: 'Shop address', logoDataUrl: null },
    number: '1',
    date: '2026-01-01',
    timeSeconds: 36000,
    billType: 'sale',
    customer: { name: 'Sample customer', phone: null },
    showBalances: true,
    lines: [
      { name: 'Sample item', quantityMilli: 2000, unit: 'Pcs', pricePaise: 25000, amountPaise: 50000 },
      { name: 'نمونہ آئٹم', quantityMilli: 1000, unit: 'Kg', pricePaise: 12050, amountPaise: 12050 },
    ],
    subtotalPaise: 62050,
    discountPctMilli: 0,
    discountPaise: 2050,
    roundOffPaise: 0,
    totalPaise: 60000,
    receivedPaise: 20000,
    paymentType: 'Cash',
    billBalancePaise: 40000,
    previousBalancePaise: 150000,
    totalBalancePaise: 190000,
    note: 'Sample note',
    cancelled: false,
  };
}

export function ReceiptTab() {
  const ui = useUi();
  const [s, setS] = useState<ReceiptSettings>(ui.receipt!);
  const [doc, setDoc] = useState<ReceiptDoc | null>(null);
  const [printers, setPrinters] = useState<PrinterEntry[]>([]);
  const [previewKind, setPreviewKind] = useState<'sale' | 'payment'>('sale');
  const [dirty, setDirty] = useState(false);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [frameHeight, setFrameHeight] = useState(600);

  useEffect(() => {
    window.shop.receipt.printers().then((all) => setPrinters(all.filter((p) => !p.virtual)));
  }, []);

  // Preview the newest real entry, or a made-up one.
  useEffect(() => {
    (async () => {
      const type = previewKind === 'sale' ? 'sale' : 'payment_in';
      const latest = (await api.listBills({ txnType: type, limit: 1 })).rows[0];
      const real = latest ? await api.receiptDoc(previewKind === 'sale' ? { kind: 'sale', id: latest.id } : { kind: 'payment', id: latest.id }) : null;
      setDoc(real ?? sampleDoc((await api.businessProfile()).name));
    })();
  }, [previewKind]);

  const set = (patch: Partial<ReceiptSettings>) => {
    setDirty(true);
    setS((cur) => ({ ...cur, ...patch }));
  };
  const setShow = (key: keyof ReceiptShow, on: boolean) => set({ show: { ...s.show, [key]: on } });

  const html = useMemo(
    () => (doc ? renderReceiptHtml(doc, s, { paper: s.paper, fonts: { regular: fontRegular, bold: fontBold } }) : ''),
    [doc, s],
  );
  const paperWidthPx = Math.round((PAPERS.find((p) => p.paper === s.paper)!.widthMm * 96) / 25.4);
  const scale = isThermal(s.paper) ? 1 : Math.min(1, 440 / paperWidthPx);

  const save = async () => {
    const r = await ui.run(api.saveReceiptSettings(s));
    if (!r) return;
    setS(r);
    setDirty(false);
    await ui.reloadLookups();
    ui.toast('Receipt settings saved');
  };
  useKeys({ 'ctrl+s': () => save() });

  const printerOptions = (value: string | null, onChange: (v: string | null) => void, label: string) => (
    <label className="field">
      <span>{label}</span>
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">The connected printer (automatic)</option>
        {printers.map((p) => (
          <option key={p.name} value={p.name}>
            {p.displayName}
            {p.isDefault ? ' (default)' : ''}
            {p.offline ? ' (offline)' : ''}
          </option>
        ))}
        {value && !printers.some((p) => p.name === value) && <option value={value}>{value} (not found)</option>}
      </select>
    </label>
  );

  return (
    <div className="receipt-settings">
      <div className="receipt-form">
        <section className="card">
          <h2>Paper and printing</h2>
          <div className="row">
            <label className="field">
              <span>Paper</span>
              <select value={s.paper} onChange={(e) => set({ paper: e.target.value as Paper })}>
                {PAPERS.map((p) => (
                  <option key={p.paper} value={p.paper}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field small">
              <span>Copies</span>
              <input type="number" min={1} max={9} value={s.copies} onChange={(e) => set({ copies: Math.max(1, Math.min(9, Number(e.target.value) || 1)) })} />
            </label>
          </div>
          <label className="check">
            <input type="checkbox" checked={s.printAfterSave} onChange={(e) => set({ printAfterSave: e.target.checked })} /> Print right after saving
            a new bill or payment (no preview)
          </label>
          <label className="check">
            <input type="checkbox" checked={s.showAfterSave} onChange={(e) => set({ showAfterSave: e.target.checked })} /> Show the receipt on the screen
            after saving a new bill or payment
          </label>
          <div className="row">
            {printerOptions(s.thermalPrinter, (v) => set({ thermalPrinter: v }), 'Thermal printer')}
            {printerOptions(s.pagePrinter, (v) => set({ pagePrinter: v }), 'A4 / A5 printer')}
          </div>
          {printers.length === 0 && <p className="warn-text">No printer is connected to this computer. The receipt on the screen, PDF and Share still work.</p>}
        </section>
        <section className="card">
          <h2>Show on the receipt</h2>
          <div className="checks">
            {SHOW_LABELS.map((x) => (
              <label key={x.key} className="check">
                <input type="checkbox" checked={s.show[x.key]} onChange={(e) => setShow(x.key, e.target.checked)} /> {x.label}
              </label>
            ))}
          </div>
        </section>
        <section className="card">
          <h2>Texts</h2>
          <div className="row">
            <label className="field">
              <span>Sale title</span>
              <input value={s.titles.sale} onChange={(e) => set({ titles: { ...s.titles, sale: e.target.value } })} />
            </label>
            <label className="field">
              <span>Purchase title</span>
              <input value={s.titles.purchase} onChange={(e) => set({ titles: { ...s.titles, purchase: e.target.value } })} />
            </label>
            <label className="field">
              <span>Money received title</span>
              <input value={s.titles.paymentIn} onChange={(e) => set({ titles: { ...s.titles, paymentIn: e.target.value } })} />
            </label>
          </div>
          <div className="row">
            <label className="field">
              <span>Money paid title</span>
              <input value={s.titles.paymentOut} onChange={(e) => set({ titles: { ...s.titles, paymentOut: e.target.value } })} />
            </label>
            <label className="field">
              <span>Statement title</span>
              <input value={s.titles.statement} onChange={(e) => set({ titles: { ...s.titles, statement: e.target.value } })} />
            </label>
          </div>
          <label className="field">
            <span>Line under the shop name</span>
            <input value={s.headerLine} onChange={(e) => set({ headerLine: e.target.value })} placeholder="e.g. what the shop sells" />
          </label>
          <label className="field">
            <span>Terms</span>
            <textarea rows={2} value={s.terms} onChange={(e) => set({ terms: e.target.value })} />
          </label>
          <label className="field">
            <span>Footer</span>
            <input value={s.footer} onChange={(e) => set({ footer: e.target.value })} />
          </label>
          <div>
            <button type="button" className="btn btn-primary" onClick={save}>
              Save{dirty ? ' changes' : ''} <Kbd>Ctrl+S</Kbd>
            </button>
          </div>
        </section>
      </div>
      <div className="receipt-preview card">
        <div className="preview-head">
          <h2>Preview</h2>
          <select value={previewKind} onChange={(e) => setPreviewKind(e.target.value as 'sale' | 'payment')} aria-label="Preview of">
            <option value="sale">Latest sale bill</option>
            <option value="payment">Latest payment receipt</option>
          </select>
        </div>
        <div className="preview-paper" style={{ width: paperWidthPx * scale, height: frameHeight * scale }}>
          <iframe
            ref={frameRef}
            title="Receipt preview"
            sandbox="allow-same-origin"
            srcDoc={html}
            style={{ width: paperWidthPx, height: frameHeight, transform: `scale(${scale})`, transformOrigin: 'top left' }}
            onLoad={() => {
              const h = frameRef.current?.contentDocument?.documentElement.scrollHeight;
              if (h) setFrameHeight(Math.max(200, h));
            }}
          />
        </div>
      </div>
    </div>
  );
}
