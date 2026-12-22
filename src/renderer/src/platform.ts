// Desktop or phone app. The phone's bridge says 'phone', and the phone's start marks the page
// (html.phone) before anything else loads, so this is right even when read before the bridge is
// up; the desktop's preload says nothing, so everything on the desktop stays exactly as it was.
export const IS_PHONE =
  typeof window !== 'undefined' && (window.shop?.platform === 'phone' || document.documentElement.classList.contains('phone'));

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
  /** Keyboard hints: key labels and the key bar, "(Ctrl+F)" in boxes, "Double-click to open". */
  keyHints: boolean;
  /** A mouse and a big screen: one click opens a row (on the phone src/phone/touch.ts turns a tap into that). */
  mouse: boolean;
}

export const capabilitiesFor = (phone: boolean): Capabilities => ({
  download: !phone,
  print: !phone,
  pdfShare: !phone,
  reminders: !phone,
  computerSettings: !phone,
  keyHints: !phone,
  mouse: !phone,
});

export const CAN: Capabilities = capabilitiesFor(IS_PHONE);

/** "Close this bill (Ctrl+W)" where there is a keyboard; "Close this bill" on the phone. */
export const withKeys = (text: string, keys: string): string => (CAN.keyHints ? `${text} (${keys})` : text);

/** A hint that only makes sense with a keyboard and mouse ("Double-click to open"), else nothing. */
export const keyHint = (hint: string): string | undefined => (CAN.keyHints ? hint : undefined);
