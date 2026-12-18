// Print, PDF and share from any screen. Messages appear as toasts; failures never undo a save.
import type { Paper, ReceiptRequest } from '../../shared/receipt/types';
import { useUi } from './ui';

export type ReceiptAction = 'print' | 'pdf' | 'share';

export function useReceipts() {
  const ui = useUi();
  const run = async (action: ReceiptAction, req: ReceiptRequest, paper?: Paper): Promise<boolean> => {
    const r = await window.shop.receipt[action](req, paper ? { paper } : {});
    if (!r.ok) {
      if (r.error) ui.toast(r.error, 'error'); // '' = the save dialog was cancelled
      return false;
    }
    if (action === 'print') ui.toast('Sent to the printer');
    else if (action === 'pdf') ui.toast(`PDF saved: ${r.path}`);
    else ui.toast('PDF ready in the opened folder; drag it into WhatsApp');
    return true;
  };
  return {
    print: (req: ReceiptRequest, paper?: Paper) => run('print', req, paper),
    pdf: (req: ReceiptRequest, paper?: Paper) => run('pdf', req, paper),
    share: (req: ReceiptRequest, paper?: Paper) => run('share', req, paper),
    run,
  };
}
