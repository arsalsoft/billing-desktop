// How the phone answers fingers, in one place, so no screen needs to know it runs on a phone.
//
// 1. Taps on list rows. The desktop selects a row on click and opens it on double click; people
//    on a phone do not double tap, so:
//      - a list with a card for the selected row (the left pane of Parties, Items, Cash and bank):
//        the first tap selects and shows the card, a tap on the already selected row opens it.
//        "Already selected" means by the user's own tap: the first row of a list is selected
//        when the list opens, and a tap on it still only shows its card first;
//      - every other list (Bills, Records, Documents, statements, report rows): one tap opens.
//    "Opens" is the row's own double-click action, so each screen keeps a single meaning for it.
//    The end of a swipe (the finger moved, or the list scrolled) never selects or opens anything.
// 2. No keyboard popping up by itself: a screen that puts the cursor into a box when it opens
//    (the party box of a new sale, a search box) does nothing here. Boxes get the cursor when
//    tapped, or from the previous box while the keyboard is already up (picked a party -> item).

/** Fingers move a little during a tap; more than this is a swipe. */
export const TAP_SLOP_PX = 10;
/** Held longer than this is a long press, not a tap. */
export const TAP_MAX_MS = 800;

export type RowTap = "open" | "select" | "select-show-card" | "nothing";

/**
 * What a tap on a list row does. `cardList`: the list shows a card for its selected row.
 * `wasSelected`: the row was the selected one when the finger came down.
 */
export function rowTap(t: {
  moved: number;
  ms: number;
  scrolled: boolean;
  onControl: boolean;
  cardList: boolean;
  wasSelected: boolean;
}): RowTap {
  if (t.scrolled || t.moved > TAP_SLOP_PX || t.ms > TAP_MAX_MS)
    return "nothing";
  if (t.onControl) return "select"; // a button or box inside the row does its own thing
  if (!t.cardList) return "open";
  return t.wasSelected ? "open" : "select-show-card";
}

const NOT_TYPING = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "range",
  "color",
  "file",
  "hidden",
  "image",
]);

/** A box that brings up the phone's keyboard when it gets the cursor. */
export function isTypingField(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement)
    return !NOT_TYPING.has(el.type) && !el.readOnly && !el.disabled;
  return el instanceof HTMLElement && el.isContentEditable;
}

/** Programmatic focus that is let through: not a typing box, or the keyboard is already up. */
export const focusAllowed = (
  target: Element,
  active: Element | null,
): boolean => !isTypingField(target) || isTypingField(active);

const CONTROLS = 'button, a, input, select, textarea, label, [role="button"]';

interface Press {
  x: number;
  y: number;
  at: number;
  row: HTMLTableRowElement;
  wasSelected: boolean;
  moved: number;
  scrolled: boolean;
}

/** The card a list on the left shows for its selected row (on the phone it sits below the list). */
function cardFor(row: Element): HTMLElement | null {
  const panes = row.closest(".panes");
  return panes?.querySelector<HTMLElement>(":scope > .pane-right") ?? null;
}

function showCard(row: Element): void {
  // after React has drawn the newly selected row's card
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const card = cardFor(row);
      if (!card) return;
      const r = card.getBoundingClientRect();
      const bottom =
        document.querySelector(".tabbar")?.getBoundingClientRect().top ??
        window.innerHeight;
      // "off screen": less than a good look at it between the top and the tab bar
      if (r.top < 0 || r.top > bottom - 120)
        card.scrollIntoView({ block: "start", behavior: "smooth" });
    }),
  );
}

export function startTouch(): void {
  let press: Press | null = null;
  /** The row the user selected with the last tap (rows keep their element while the list is shown). */
  let tapped: Element | null = null;

  document.addEventListener(
    "pointerdown",
    (e) => {
      const row = (e.target as Element | null)?.closest?.(
        "tbody tr",
      ) as HTMLTableRowElement | null;
      press = row
        ? {
            x: e.clientX,
            y: e.clientY,
            at: Date.now(),
            row,
            wasSelected: row === tapped && row.classList.contains("sel"),
            moved: 0,
            scrolled: false,
          }
        : null;
    },
    true,
  );
  document.addEventListener(
    "pointermove",
    (e) => {
      if (press)
        press.moved = Math.max(
          press.moved,
          Math.hypot(e.clientX - press.x, e.clientY - press.y),
        );
    },
    true,
  );
  // any scroll while the finger is down (the list, or the page) makes it a swipe
  document.addEventListener(
    "scroll",
    () => {
      if (press) press.scrolled = true;
    },
    true,
  );

  const decide = (e: MouseEvent): RowTap | null => {
    if (!press || !e.isTrusted) return null;
    const row = (e.target as Element | null)?.closest?.("tbody tr");
    if (row !== press.row) return null;
    return rowTap({
      moved: press.moved,
      ms: Date.now() - press.at,
      scrolled: press.scrolled,
      onControl: !!(e.target as Element).closest(CONTROLS),
      cardList: !!row.closest(".pane-left"),
      wasSelected: press.wasSelected,
    });
  };

  // before the screens see it: the end of a swipe does not even select
  document.addEventListener(
    "click",
    (e) => {
      if (decide(e) === "nothing") {
        e.stopPropagation();
        e.preventDefault();
        press = null;
      }
    },
    true,
  );
  // after the screens selected the row: open it, or bring its card into view
  document.addEventListener("click", (e) => {
    const what = decide(e);
    const row = press?.row;
    press = null;
    if (!row || !what) return;
    tapped = what === "nothing" ? tapped : row;
    if (what === "open")
      row.dispatchEvent(
        new MouseEvent("dblclick", {
          bubbles: true,
          cancelable: true,
          view: window,
        }),
      );
    else if (what === "select-show-card") showCard(row);
  });
  // A double tap would open twice (each tap already opens): the opening is ours alone.
  document.addEventListener(
    "dblclick",
    (e) => {
      if (e.isTrusted) e.stopPropagation();
    },
    true,
  );

  // No box gets the cursor (and the keyboard) unless the user tapped it.
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (
    this: HTMLElement,
    options?: FocusOptions,
  ) {
    if (!focusAllowed(this, document.activeElement)) return;
    focus.call(this, options);
  };
}
