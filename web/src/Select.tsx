import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';

export interface Option {
  value: string;
  label: string;
  hint?: string; // second line, e.g. address
  badge?: string; // small tag on the right, e.g. "Showing"
  group?: string; // options with the same group are listed under one heading
}

interface BaseProps {
  options: Option[];
  placeholder: string;
  searchPlaceholder?: string;
  emptyText?: string;
  loading?: boolean;
  disabled?: boolean;
  disabledText?: string;
  /** Lets the user add a typed value that is not in the list. */
  allowCustom?: { label: (typed: string) => string };
  id?: string;
}

function useDropdown() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);
  return { open, setOpen, ref };
}

function matches(o: Option, q: string) {
  if (!q) return true;
  const hay = `${o.label} ${o.hint ?? ''} ${o.group ?? ''}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .every((t) => hay.includes(t));
}

interface ListProps {
  options: Option[];
  query: string;
  setQuery: (q: string) => void;
  isSelected: (o: Option) => boolean;
  onPick: (o: Option) => void;
  onCustom?: (typed: string) => void;
  customLabel?: (typed: string) => string;
  searchPlaceholder: string;
  emptyText: string;
  loading?: boolean;
  multi: boolean;
  footer?: ReactNode;
  listId: string;
  onClose: () => void;
}

/** The searchable, grouped list that pops open under a dropdown. */
function OptionList(p: ListProps) {
  const visible = useMemo(() => p.options.filter((o) => matches(o, p.query)), [p.options, p.query]);
  const typed = p.query.trim();
  const canCustom = Boolean(p.onCustom && typed && !p.options.some((o) => o.label.toLowerCase() === typed.toLowerCase()));
  // Flat list of everything keyboard navigation can land on.
  const rows: { kind: 'opt' | 'custom'; option?: Option }[] = [
    ...visible.map((option) => ({ kind: 'opt' as const, option })),
    ...(canCustom ? [{ kind: 'custom' as const }] : []),
  ];
  const [active, setActive] = useState(0);
  useEffect(() => setActive(0), [p.query]);
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const choose = (i: number) => {
    const row = rows[i];
    if (!row) return;
    if (row.kind === 'custom') p.onCustom?.(typed);
    else if (row.option) p.onPick(row.option);
  };

  let lastGroup: string | undefined;
  return (
    <div className="dd-pop">
      <input
        autoFocus
        className="dd-search"
        placeholder={p.searchPlaceholder}
        value={p.query}
        onChange={(e) => p.setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, rows.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            choose(active);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            p.onClose();
          }
        }}
        role="combobox"
        aria-expanded="true"
        aria-controls={p.listId}
      />
      <ul className="dd-list" id={p.listId} role="listbox" aria-multiselectable={p.multi} ref={listRef}>
        {p.loading && <li className="dd-empty">Loading…</li>}
        {!p.loading && rows.length === 0 && <li className="dd-empty">{p.emptyText}</li>}
        {rows.map((row, i) => {
          if (row.kind === 'custom') {
            return (
              <li key="custom" role="option" aria-selected={false} data-active={i === active} className="dd-opt custom" onMouseEnter={() => setActive(i)} onClick={() => choose(i)}>
                <span className="dd-label">{p.customLabel?.(typed)}</span>
              </li>
            );
          }
          const o = row.option!;
          const heading = o.group !== lastGroup ? o.group : undefined;
          lastGroup = o.group;
          const selected = p.isSelected(o);
          return (
            <li key={o.value} role="presentation">
              {heading && <div className="dd-group">{heading}</div>}
              <div role="option" aria-selected={selected} data-active={i === active} className={`dd-opt${selected ? ' selected' : ''}`} onMouseEnter={() => setActive(i)} onClick={() => choose(i)}>
                {p.multi && <span className={`dd-check${selected ? ' on' : ''}`} aria-hidden>{selected ? '✓' : ''}</span>}
                <span className="dd-text">
                  <span className="dd-label">{o.label}</span>
                  {o.hint && <span className="dd-hint">{o.hint}</span>}
                </span>
                {o.badge && <span className="dd-badge">{o.badge}</span>}
                {!p.multi && selected && <span className="dd-tick" aria-hidden>✓</span>}
              </div>
            </li>
          );
        })}
      </ul>
      {p.footer}
    </div>
  );
}

// ---------- Single select ----------

interface SingleProps extends BaseProps {
  value: string | null;
  /** Shown in the trigger when the value is not (or not yet) in `options`. */
  valueLabel?: string;
  onChange: (option: Option) => void;
  onCustom?: (typed: string) => void;
}

export function SingleSelect(p: SingleProps) {
  const { open, setOpen, ref } = useDropdown();
  const [query, setQuery] = useState('');
  const listId = useId();
  const selected = p.options.find((o) => o.value === p.value);
  const label = selected?.label ?? p.valueLabel;
  return (
    <div className="dd" ref={ref}>
      <button
        type="button"
        id={p.id}
        className={`dd-trigger${label ? '' : ' placeholder'}`}
        disabled={p.disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setQuery('');
          setOpen(!open);
        }}
      >
        <span className="dd-value">{p.disabled && p.disabledText ? p.disabledText : label ?? p.placeholder}</span>
        <span className="dd-caret" aria-hidden>▾</span>
      </button>
      {open && !p.disabled && (
        <OptionList
          options={p.options}
          query={query}
          setQuery={setQuery}
          isSelected={(o) => o.value === p.value}
          onPick={(o) => {
            p.onChange(o);
            setOpen(false);
          }}
          onCustom={
            p.onCustom && p.allowCustom
              ? (typed) => {
                  p.onCustom?.(typed);
                  setOpen(false);
                }
              : undefined
          }
          customLabel={p.allowCustom?.label}
          searchPlaceholder={p.searchPlaceholder ?? 'Search'}
          emptyText={p.emptyText ?? 'Nothing found'}
          loading={p.loading}
          multi={false}
          listId={listId}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

// ---------- Multi select ----------

const ANY = '__any__';

interface MultiProps extends BaseProps {
  /** Adds a pinned "Any ..." row that is ticked when nothing else is picked; choosing it clears the picks. */
  anyOption?: { label: string; hint?: string };
  values: string[];
  onChange: (values: string[]) => void;
  /** Label for a selected value (chips); falls back to the option label. */
  labelFor?: (value: string) => string;
  onCustom?: (typed: string) => void;
  max?: number;
}

export function MultiSelect(p: MultiProps) {
  const { open, setOpen, ref } = useDropdown();
  const [query, setQuery] = useState('');
  const listId = useId();
  const labelOf = (v: string) => p.labelFor?.(v) ?? p.options.find((o) => o.value === v)?.label ?? v;
  const toggle = (value: string) => {
    if (p.values.includes(value)) p.onChange(p.values.filter((v) => v !== value));
    else if (!p.max || p.values.length < p.max) p.onChange([...p.values, value]);
  };
  const summary = p.disabled && p.disabledText ? p.disabledText : p.values.length ? `${p.values.length} selected` : p.anyOption?.label ?? p.placeholder;
  const options: Option[] = p.anyOption ? [{ value: ANY, label: p.anyOption.label, hint: p.anyOption.hint }, ...p.options] : p.options;
  return (
    <div className="dd" ref={ref}>
      <button
        type="button"
        id={p.id}
        className={`dd-trigger${p.values.length ? '' : ' placeholder'}`}
        disabled={p.disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setQuery('');
          setOpen(!open);
        }}
      >
        <span className="dd-value">{summary}</span>
        <span className="dd-caret" aria-hidden>▾</span>
      </button>
      {open && !p.disabled && (
        <OptionList
          options={options}
          query={query}
          setQuery={setQuery}
          isSelected={(o) => (o.value === ANY ? p.values.length === 0 : p.values.includes(o.value))}
          onPick={(o) => (o.value === ANY ? p.onChange([]) : toggle(o.value))}
          onCustom={
            p.onCustom && p.allowCustom
              ? (typed) => {
                  p.onCustom?.(typed);
                  setQuery('');
                }
              : undefined
          }
          customLabel={p.allowCustom?.label}
          searchPlaceholder={p.searchPlaceholder ?? 'Search'}
          emptyText={p.emptyText ?? 'Nothing found'}
          loading={p.loading}
          multi
          listId={listId}
          onClose={() => setOpen(false)}
          footer={
            <div className="dd-foot">
              <span className="muted small">{p.max ? `${p.values.length}/${p.max} picked` : `${p.values.length} picked`}</span>
              <span className="spacer" />
              {p.values.length > 0 && (
                <button type="button" className="link" onClick={() => p.onChange([])}>Clear</button>
              )}
              <button type="button" className="link" onClick={() => setOpen(false)}>Done</button>
            </div>
          }
        />
      )}
      {p.values.length > 0 && (
        <div className="chips">
          {p.values.map((v) => (
            <span className="chip" key={v}>
              {labelOf(v)}
              <button type="button" aria-label={`Remove ${labelOf(v)}`} onClick={() => toggle(v)}>×</button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
