// Phone lists as cards: each row of a list table becomes a card, each cell a "label: value"
// line. The label comes from the table's own header, set on every cell as data-label (the phone
// stylesheet shows it). The screens stay the same as on the desktop.

function labelTable(table: HTMLTableElement): void {
  const heads = Array.from(table.tHead?.rows[0]?.cells ?? []).map((th) => th.textContent?.trim() ?? '');
  if (!heads.length) return;
  for (const body of Array.from(table.tBodies)) {
    for (const row of Array.from(body.rows)) {
      let col = 0;
      for (const cell of Array.from(row.cells)) {
        const label = heads[col] ?? '';
        if (cell.getAttribute('data-label') !== label) cell.setAttribute('data-label', label);
        col += cell.colSpan || 1;
      }
    }
  }
}

let queued = false;
function labelAll(): void {
  queued = false;
  document.querySelectorAll<HTMLTableElement>('table.list').forEach(labelTable);
}

export function startCards(): void {
  labelAll();
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(labelAll);
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
}
