// Settings > General > Text size: makes everything on the computer's screen bigger (this computer
// only). The phone follows its own text size setting.
export const TEXT_SIZES = [
  { id: 'normal', label: 'Normal', zoom: 1 },
  { id: 'big', label: 'Big', zoom: 1.12 },
  { id: 'biggest', label: 'Very big', zoom: 1.25 },
] as const;
export type TextSize = (typeof TEXT_SIZES)[number]['id'];

const KEY = 'ui.textSize';

export function textSize(): TextSize {
  try {
    const saved = localStorage.getItem(KEY);
    return TEXT_SIZES.find((t) => t.id === saved)?.id ?? 'normal';
  } catch {
    return 'normal';
  }
}

export function applyTextSize(): void {
  window.shop.setZoom?.(TEXT_SIZES.find((t) => t.id === textSize())!.zoom);
}

export function setTextSize(size: TextSize): void {
  localStorage.setItem(KEY, size);
  applyTextSize();
}
