import { forwardRef, useEffect, useRef, useState, type ReactNode } from 'react';

interface Props<T> {
  value: string;
  onChange: (text: string) => void;
  search: (text: string) => Promise<T[]>;
  onPick: (option: T) => void;
  renderOption: (option: T) => ReactNode;
  optionKey: (option: T) => string;
  /** An extra last option built from the typed text (e.g. walk-in name). */
  extra?: (text: string) => { label: ReactNode; pick: () => void } | null;
  /** Enter on an empty box. */
  onEmptyEnter?: () => void;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  ariaLabel?: string;
}

/** A text box that searches as you type. Up/Down to move, Enter to pick, Esc to close the list. */
function SearchSelectInner<T>(props: Props<T>, ref: React.ForwardedRef<HTMLInputElement>) {
  const [options, setOptions] = useState<T[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const req = useRef(0);
  const extra = props.value.trim() ? (props.extra?.(props.value.trim()) ?? null) : null;
  const count = options.length + (extra ? 1 : 0);

  useEffect(() => {
    if (!open) return;
    const n = ++req.current;
    props.search(props.value).then((list) => {
      if (n === req.current) {
        setOptions(list);
        setActive(0);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.value, open]);

  const pick = (i: number) => {
    if (i < options.length) props.onPick(options[i]);
    else extra?.pick();
    setOpen(false);
  };

  return (
    <div className={`search-select ${props.className ?? ''}`}>
      <input
        ref={ref}
        value={props.value}
        placeholder={props.placeholder}
        autoFocus={props.autoFocus}
        disabled={props.disabled}
        aria-label={props.ariaLabel ?? props.placeholder}
        onChange={(e) => {
          props.onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={(e) => {
          e.target.select(); // typing replaces the current choice
          setOpen(true);
        }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && open && count > 0) {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, count - 1));
          } else if (e.key === 'ArrowUp' && open && count > 0) {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter' && !e.ctrlKey && !e.altKey) {
            if (!props.value.trim() && props.onEmptyEnter) {
              e.preventDefault();
              setOpen(false);
              props.onEmptyEnter();
            } else if (open && count > 0) {
              e.preventDefault();
              e.stopPropagation();
              pick(active);
            }
          } else if (e.key === 'Escape' && open && count > 0) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          }
          props.onKeyDown?.(e);
        }}
      />
      {open && count > 0 && (
        <ul className="search-list" role="listbox">
          {options.map((o, i) => (
            <li
              key={props.optionKey(o)}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'active' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(i);
              }}
            >
              {props.renderOption(o)}
            </li>
          ))}
          {extra && (
            <li
              role="option"
              aria-selected={active === options.length}
              className={`extra ${active === options.length ? 'active' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(options.length);
              }}
            >
              {extra.label}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

export const SearchSelect = forwardRef(SearchSelectInner) as <T>(
  p: Props<T> & { ref?: React.Ref<HTMLInputElement> },
) => ReturnType<typeof SearchSelectInner>;
