// The receipt on the screen, big and without printing: to look at, or for the customer to take a
// picture of with their phone. The same on the computer and in the phone app.
import { useEffect, useMemo, useRef, useState } from 'react';
import { renderReceiptHtml } from '../../../shared/receipt/render';
import type { ReceiptDoc, ReceiptRequest } from '../../../shared/receipt/types';
import fontBold from '../../../../resources/fonts/NotoNaskhArabic-Bold.woff2?url';
import fontRegular from '../../../../resources/fonts/NotoNaskhArabic-Regular.woff2?url';
import { api } from '../api';
import { CAN } from '../platform';
import { useReceipts, type ReceiptAction } from '../printing';
import { Kbd } from '../shortcut-labels';
import { Modal, useUi, type Route } from '../ui';

/** A receipt to show, and the screen where the entry can be changed. */
export interface ShownReceipt {
  req: ReceiptRequest;
  open?: Route;
}

/** The slip is drawn as on an 80 mm roll, then made bigger for the screen. */
const SLIP_PX = Math.round((80 * 96) / 25.4);
const scaleFor = (heightPx: number) => {
  if (!CAN.mouse) return Math.min(1.6, (window.innerWidth - 36) / SLIP_PX);
  // as big as fits in the window; a long one keeps a readable size and scrolls
  return Math.max(1.25, Math.min(1.8, (window.innerHeight - 150) / heightPx));
};

export function ReceiptView({ shown, onClose }: { shown: ShownReceipt; onClose: () => void }) {
  const ui = useUi();
  const receipts = useReceipts();
  const [doc, setDoc] = useState<ReceiptDoc | null | undefined>(undefined);
  const [height, setHeight] = useState(0);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let live = true;
    setDoc(undefined);
    setHeight(0);
    api.receiptDoc(shown.req).then(
      (d) => live && setDoc(d),
      () => live && setDoc(null),
    );
    return () => {
      live = false;
    };
  }, [shown]);

  // The keyboard stays with the receipt: a form that starts over behind it takes the cursor back only after.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    let wanted: HTMLElement | null = null;
    const hold = () => closeRef.current?.focus();
    hold();
    const onFocus = (e: FocusEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest?.('.modal-backdrop')) return;
      wanted = t;
      hold();
    };
    document.addEventListener('focusin', onFocus);
    return () => {
      document.removeEventListener('focusin', onFocus);
      const back = wanted ?? before;
      if (back?.isConnected) back.focus();
    };
  }, []);

  const html = useMemo(
    () => (doc ? renderReceiptHtml(doc, ui.receipt!, { paper: 'thermal80', fonts: { regular: fontRegular, bold: fontBold } }) : ''),
    [doc, ui.receipt],
  );
  const scale = height ? scaleFor(height) : 1;
  const act = (a: ReceiptAction) => void receipts.run(a, shown.req);

  return (
    <Modal title="Receipt" onClose={onClose} className="receipt-view">
      <div className="receipt-stage">
        {doc === undefined && <p className="muted">Loading…</p>}
        {doc === null && <p className="warn-text">This entry was not found.</p>}
        {doc && (
          <div className="receipt-slip" style={{ width: SLIP_PX * scale, height: (height || 200) * scale, visibility: height ? 'visible' : 'hidden' }}>
            <iframe
              ref={frameRef}
              title="Receipt"
              tabIndex={-1}
              sandbox="allow-same-origin"
              srcDoc={html}
              style={{ width: SLIP_PX, height: height || 200, transform: `scale(${scale})`, transformOrigin: 'top left' }}
              onLoad={() => {
                const d = frameRef.current?.contentDocument;
                if (!d) return;
                const measure = () => setHeight(Math.ceil(d.body.getBoundingClientRect().height) + 8);
                // the Urdu letters are taller: measure again once their font is there
                d.fonts.ready.then(measure, measure);
              }}
            />
          </div>
        )}
      </div>
      <div
        className="modal-actions"
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p' && CAN.print) {
            e.preventDefault();
            act('print');
          }
        }}
      >
        {shown.open && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              onClose();
              ui.go(shown.open!);
            }}
          >
            Open to change
          </button>
        )}
        {doc && CAN.pdfShare && (
          <button type="button" className="btn" onClick={() => act('share')} title="Saves a PDF and opens its folder">
            PDF for WhatsApp
          </button>
        )}
        {doc && CAN.print && (
          <button type="button" className="btn" onClick={() => act('print')}>
            Print <Kbd>Ctrl+P</Kbd>
          </button>
        )}
        <button type="button" ref={closeRef} className="btn btn-primary" onClick={onClose}>
          Close <Kbd>Esc</Kbd>
        </button>
      </div>
    </Modal>
  );
}
