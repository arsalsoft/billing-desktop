// Desktop or phone app. The phone's bridge says 'phone'; the desktop's preload says nothing,
// so everything on the desktop stays exactly as it was.
export const IS_PHONE = typeof window !== 'undefined' && window.shop?.platform === 'phone';

/**
 * What this app can do here. The one place that says which actions are desktop-only:
 * screens show a button or key only when its capability is true, so the phone never offers
 * something it would have to answer with "this is done on the shop computer".
 */
export interface Capabilities {
  /** Download a list or report as Excel / PDF / CSV. */
  download: boolean;
  /** Print on a printer: receipts, statements, lists, reports, the day summary, "Save and print". */
  print: boolean;
  /** Save a receipt or statement as a PDF, or share it (PDF + folder for WhatsApp). */
  pdfShare: boolean;
  /** Statement PDFs with reminder messages for WhatsApp. */
  reminders: boolean;
  /** Settings for printers and receipts, old-data import, Google Drive sign-in and phone passes. */
  computerSettings: boolean;
}

export const capabilitiesFor = (phone: boolean): Capabilities => ({
  download: !phone,
  print: !phone,
  pdfShare: !phone,
  reminders: !phone,
  computerSettings: !phone,
});

export const CAN: Capabilities = capabilitiesFor(IS_PHONE);
