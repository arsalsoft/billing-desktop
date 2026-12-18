import { useEffect, useRef, useState } from 'react';
import { PRESETS, presetRange, rangeProblem, rangeText, type DateRangeValue, type Preset } from '../../../shared/date-presets';
import { isoDate } from '../../../shared/format';
import { useKeys } from '../keys';
import { FORM_KEYS } from '../../../shared/shortcuts';
import { DateField } from './fields';
import { Kbd } from '../shortcut-labels';

const storeKey = (screen: string) => `range:${screen}`;

/** The range of a screen, remembered between visits (presets are worked out again for today). */
export function useDateRange(screen: string, fallback: Preset = 'this_month'): [DateRangeValue, (v: DateRangeValue) => void] {
  const [value, setValue] = useState<DateRangeValue>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storeKey(screen)) ?? 'null') as DateRangeValue | null;
      if (saved?.preset) return saved.preset === 'custom' ? saved : presetRange(saved.preset);
    } catch {
      /* fall back */
    }
    return presetRange(fallback);
  });
  const set = (v: DateRangeValue) => {
    setValue(v);
    try {
      localStorage.setItem(storeKey(screen), JSON.stringify(v));
    } catch {
      /* not saved: fine */
    }
  };
  return [value, set];
}

/** Date range button with presets. Alt+D opens it; arrows pick; Enter applies; Esc closes. */
export function DateRange({ value, onChange, hotkey = true }: { value: DateRangeValue; onChange: (v: DateRangeValue) => void; hotkey?: boolean }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [from, setFrom] = useState(value.from ?? isoDate());
  const [to, setTo] = useState(value.to ?? isoDate());
  const [problem, setProblem] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useKeys(hotkey ? { [FORM_KEYS.dateRange]: () => setOpen((o) => !o) } : {});

  useEffect(() => {
    if (!open) return;
    setActive(Math.max(0, PRESETS.findIndex((p) => p.preset === value.preset)));
    setFrom(value.from ?? isoDate());
    setTo(value.to ?? isoDate());
    setProblem(null);
    requestAnimationFrame(() => listRef.current?.focus());
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => buttonRef.current?.focus());
  };
  const apply = (preset: Preset) => {
    if (preset === 'custom') {
      const p = rangeProblem(from, to);
      if (p) {
        setProblem(p);
        return;
      }
      onChange({ preset: 'custom', from, to });
    } else onChange(presetRange(preset));
    close();
  };

  return (
    <span className="date-range">
      <button ref={buttonRef} type="button" className="btn date-range-btn" onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open}>
        {rangeText(value)} <Kbd>Alt+D</Kbd>
      </button>
      {open && (
        <div
          className="date-range-panel"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              close();
            }
          }}
        >
          <ul
            ref={listRef}
            tabIndex={0}
            role="listbox"
            aria-label="Date range"
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, PRESETS.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                apply(PRESETS[active].preset);
              }
            }}
          >
            {PRESETS.map((p, i) => (
              <li
                key={p.preset}
                role="option"
                aria-selected={i === active}
                className={i === active ? 'active' : ''}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  if (p.preset === 'custom') setActive(i);
                  else apply(p.preset);
                }}
              >
                {p.label}
              </li>
            ))}
          </ul>
          {PRESETS[active].preset === 'custom' && (
            <div
              className="date-range-custom"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  apply('custom');
                }
              }}
            >
              <label className="field">
                <span>From</span>
                <DateField value={from} onValue={setFrom} />
              </label>
              <label className="field">
                <span>To</span>
                <DateField value={to} onValue={setTo} />
              </label>
              {problem && <div className="warn-text small">{problem}</div>}
              <button type="button" className="btn btn-primary btn-small" onClick={() => apply('custom')}>
                Apply <Kbd>Enter</Kbd>
              </button>
            </div>
          )}
        </div>
      )}
    </span>
  );
}
