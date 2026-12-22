// Print, PDF and share from any screen. Messages appear as toasts; failures never undo a save.
import type { Paper, ReceiptRequest } from '../../shared/receipt/types';
import type { Route } from './ui';
import { api } from './api';
import { useUi } from './ui';
import { CAN } from './platform';

export type ReceiptAction = 'print' | 'pdf' | 'share';

/** Whether this device can print, or make / share a PDF. */
export const canReceipt = (action: ReceiptAction): boolean => (action === 'print' ? CAN.print : CAN.pdfShare);

/** The "no printer" message for automatic printing is shown once per app run. */
let noPrinterShownThisRun = false;
export const resetNoPrinterNotice = () => {
  noPrinterShownThisRun = false;
};
/** Whether to show "no printer" now: always when asked for, once per run when automatic. */
export function takeNoPrinterNotice(auto: boolean): boolean {
  if (auto && noPrinterShownThisRun) return false;
  noPrinterShownThisRun = true;
  return true;
}

export function useReceipts() {
  const ui = useUi();

  const turnOffPrintAfterSave = async () => {
    const current = await api.receiptSettings();
    const r = await ui.run(api.saveReceiptSettings({ ...current, printAfterSave: false }));
    if (r) {
      await ui.reloadLookups();
      ui.toast('Print after save is off. Turn it on again in Settings > Receipt.');
    }
  };

  /**
   * auto = printing right after a save (not asked for by a key or button). Then "no printer"
   * is said only once per run, with a button to turn automatic printing off; not at all when
   * the receipt is on the screen anyway (quiet).
   */
  const run = async (action: ReceiptAction, req: ReceiptRequest, paper?: Paper, auto = false, quiet = false): Promise<boolean> => {
    if (!canReceipt(action)) return false; // not on this device (a key pressed on a phone keyboard)
    const r = await window.shop.receipt[action](req, paper ? { paper } : {});
    if (!r.ok) {
      if (r.code === 'no-printer') {
        if (quiet || !takeNoPrinterNotice(auto)) return false;
        ui.toast(r.error, 'error', ui.receipt?.printAfterSave ? { label: 'Turn off print after save', run: turnOffPrintAfterSave } : undefined);
        return false;
      }
      ui.toast(r.error, 'error');
      return false;
    }
    if (r.warning) ui.toast(r.warning, 'warn');
    else if (action === 'print') ui.toast('Sent to the printer');
    else if (action === 'pdf') ui.toast(`PDF saved: ${r.path}`, 'ok', { label: 'Open it', run: () => void window.shop.receipt.openPdf() });
    else ui.toast('PDF ready in the opened folder; drag it into WhatsApp');
    return true;
  };
  return {
    print: (req: ReceiptRequest, paper?: Paper) => run('print', req, paper),
    pdf: (req: ReceiptRequest, paper?: Paper) => run('pdf', req, paper),
    share: (req: ReceiptRequest, paper?: Paper) => run('share', req, paper),
    /** Printing right after a save. */
    // The phone has no printer: the shop computer's "print right after save" is not for it
    // (and must not offer to turn that setting off, which would reach the computer too).
    autoPrint: (req: ReceiptRequest) => (CAN.print ? run('print', req, undefined, true) : Promise.resolve(false)),
    /**
     * After a new bill or payment is saved: its receipt opens on the screen (`show`), and it
     * prints when the shop wants that and has a printer. `open` is where the entry is changed.
     */
    afterSave: (req: ReceiptRequest, open: Route, show: boolean) => {
      const onScreen = show && ui.receipt!.showAfterSave;
      if (onScreen) ui.showReceipt(req, open);
      if (ui.receipt!.printAfterSave && CAN.print) void run('print', req, undefined, true, onScreen);
    },
    run,
  };
}
