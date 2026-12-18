import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ShortcutBar } from '../src/renderer/src/components/common';
import { Kbd, keysText, setShowShortcutLabels, showShortcutLabels, tooltipFor } from '../src/renderer/src/shortcut-labels';

describe('shortcut labels on screen', () => {
  it('are off by default: no <kbd> and no key bar; on: exactly as before', () => {
    expect(showShortcutLabels()).toBe(false);
    const button = () => renderToStaticMarkup(h('button', { type: 'button' }, 'New sale ', h(Kbd, null, 'Alt+S')));
    const bar = () => renderToStaticMarkup(h(ShortcutBar, { items: [{ keys: 'Ctrl+S', label: 'save' }] }));
    expect(button()).not.toContain('<kbd');
    expect(button()).toBe('<button type="button">New sale <span hidden=""></span></button>');
    expect(bar()).toBe('');
    setShowShortcutLabels(true);
    expect(button()).toBe('<button type="button">New sale <kbd>Alt+S</kbd></button>');
    expect(bar()).toContain('<kbd>Ctrl+S</kbd> save');
    setShowShortcutLabels(false);
    expect(button()).not.toContain('<kbd');
  });

  it('the key goes into the tooltip: "New sale (Alt+S)", keeping a title the button had', () => {
    expect(keysText(['Alt+', 1])).toBe('Alt+1');
    expect(tooltipFor('  New   sale ', '', 'Alt+S')).toBe('New sale (Alt+S)');
    expect(tooltipFor('Share', 'Saves a PDF and opens its folder', 'Alt+W')).toBe('Saves a PDF and opens its folder (Alt+W)');
    expect(tooltipFor('', '', 'Ctrl+T')).toBe('Ctrl+T');
  });
});
