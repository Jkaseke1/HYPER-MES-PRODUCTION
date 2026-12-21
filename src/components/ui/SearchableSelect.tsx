import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search, X } from 'lucide-react';

export interface SearchableOption {
  value: string;
  label: string;
  code?: string;
  sublabel?: string;
  group?: string;
  keywords?: string;
}

interface SearchableSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SearchableOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  disabled?: boolean;
  allowClear?: boolean;
  className?: string;
  ariaLabel?: string;
}

export default function SearchableSelect({
  value,
  onChange,
  options,
  placeholder = 'Select item...',
  searchPlaceholder = 'Type code or name to search...',
  emptyMessage = 'No matching items found',
  disabled = false,
  allowClear = false,
  className = '',
  ariaLabel,
}: SearchableSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [menuStyle, setMenuStyle] = useState<{ top: number; left: number; width: number; openUp: boolean }>({
    top: 0,
    left: 0,
    width: 320,
    openUp: false,
  });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null);

  const selectedOption = useMemo(
    () => options.find((o) => o.value === value) || null,
    [options, value]
  );

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    const tokens = q.split(/\s+/).filter(Boolean);
    return options.filter((opt) => {
      const hay = `${opt.code || ''} ${opt.label} ${opt.sublabel || ''} ${opt.group || ''} ${opt.keywords || ''}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [options, query]);

  const groupedList = useMemo(() => {
    const groups: Array<{ group: string; items: Array<{ opt: SearchableOption; flatIdx: number }> }> = [];
    const byName = new Map<string, { group: string; items: Array<{ opt: SearchableOption; flatIdx: number }> }>();
    filteredOptions.forEach((opt, flatIdx) => {
      const g = opt.group || '';
      let bucket = byName.get(g);
      if (!bucket) {
        bucket = { group: g, items: [] };
        byName.set(g, bucket);
        groups.push(bucket);
      }
      bucket.items.push({ opt, flatIdx });
    });
    return groups;
  }, [filteredOptions]);

  const resolvePortalContainer = (): HTMLElement => {
    const el = triggerRef.current;
    const dialogHost = el?.closest('[data-slot="dialog-content"], [role="dialog"]') as HTMLElement | null;
    return dialogHost || document.body;
  };

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const host = resolvePortalContainer();
    setPortalContainer(host);

    const rect = el.getBoundingClientRect();
    const isDialogHost = host !== document.body;
    const hostRect = isDialogHost
      ? host.getBoundingClientRect()
      : { top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth, width: window.innerWidth, height: window.innerHeight };

    const spaceBelow = hostRect.bottom - rect.bottom;
    const spaceAbove = rect.top - hostRect.top;
    const openUp = spaceBelow < 280 && spaceAbove > spaceBelow;
    const width = Math.min(Math.max(rect.width, 300), hostRect.width - 16);
    const relLeft = rect.left - hostRect.left;
    const maxLeft = Math.max(8, hostRect.width - width - 8);

    setMenuStyle({
      top: openUp ? rect.top - hostRect.top - 6 : rect.bottom - hostRect.top + 6,
      left: Math.max(8, Math.min(relLeft, maxLeft)),
      width,
      openUp,
    });
  };

  useEffect(() => {
    if (!open) return;
    updatePosition();
    setHighlightIdx(0);
    const raf = window.requestAnimationFrame(() => searchInputRef.current?.focus());

    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onResizeOrScroll = (e?: Event) => {
      // Do not reposition/jitter while the user is scrolling inside the dropdown list itself
      if (e?.target && menuRef.current?.contains(e.target as Node)) return;
      updatePosition();
    };

    document.addEventListener('mousedown', onOutside);
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  const selectOption = (opt: SearchableOption) => {
    onChange(opt.value);
    setOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIdx((i) => Math.min(filteredOptions.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && filteredOptions[highlightIdx]) {
      e.preventDefault();
      selectOption(filteredOptions[highlightIdx]);
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={() => !disabled && setOpen((prev) => !prev)}
        className={`flex w-full items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-left text-sm font-medium text-slate-800 shadow-2xs transition hover:border-teal-400 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-400 ${className}`}
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate">
          {selectedOption ? (
            <>
              {selectedOption.code && (
                <span className="shrink-0 rounded bg-slate-100 border border-slate-200 px-1.5 py-0.2 font-mono text-[11px] font-bold text-slate-700">
                  {selectedOption.code}
                </span>
              )}
              <span className="truncate font-semibold text-slate-900">{selectedOption.label}</span>
            </>
          ) : (
            <span className="truncate text-slate-400 font-normal">{placeholder}</span>
          )}
        </span>

        <span className="flex shrink-0 items-center gap-1">
          {allowClear && value && !disabled && (
            <span
              role="button"
              tabIndex={-1}
              onClick={(e) => {
                e.stopPropagation();
                onChange('');
              }}
              className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              title="Clear selection"
            >
              <X className="h-3.5 w-3.5" />
            </span>
          )}
          <ChevronDown className={`h-4 w-4 text-slate-400 transition-transform ${open ? 'rotate-180 text-teal-600' : ''}`} />
        </span>
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              position: portalContainer && portalContainer !== document.body ? 'absolute' : 'fixed',
              top: menuStyle.openUp ? undefined : menuStyle.top,
              bottom: menuStyle.openUp
                ? (portalContainer && portalContainer !== document.body
                    ? portalContainer.getBoundingClientRect().height - menuStyle.top
                    : window.innerHeight - menuStyle.top)
                : undefined,
              left: menuStyle.left,
              width: menuStyle.width,
              zIndex: 9999,
            }}
            className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl shadow-slate-900/20"
            onKeyDown={handleKeyDown}
            onWheel={(e) => e.stopPropagation()}
          >
            {/* Search Box */}
            <div className="border-b border-slate-100 bg-slate-50/90 p-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-teal-600" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setHighlightIdx(0);
                  }}
                  placeholder={searchPlaceholder}
                  className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-7 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      searchInputRef.current?.focus();
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            {/* Results List */}
            <div className="max-h-72 overflow-y-auto p-1">
              {filteredOptions.length === 0 ? (
                <div className="px-3 py-6 text-center text-xs text-slate-400">{emptyMessage}</div>
              ) : (
                groupedList.map((grp) => (
                  <div key={grp.group || 'default'} className="mb-1 last:mb-0">
                    {grp.group && (
                      <div className="sticky top-0 z-10 bg-white/95 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                        {grp.group}
                      </div>
                    )}
                    {grp.items.map(({ opt, flatIdx }) => {
                      const isSelected = opt.value === value;
                      const isHighlighted = flatIdx === highlightIdx;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onMouseEnter={() => setHighlightIdx(flatIdx)}
                          onClick={() => selectOption(opt)}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                            isSelected
                              ? 'bg-teal-50 text-teal-900 font-bold'
                              : isHighlighted
                                ? 'bg-slate-100 text-slate-900'
                                : 'text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            {opt.code && (
                              <span
                                className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10.5px] font-bold ${
                                  isSelected
                                    ? 'bg-teal-600 text-white'
                                    : 'bg-slate-100 border border-slate-200 text-slate-700'
                                }`}
                              >
                                {opt.code}
                              </span>
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-semibold">{opt.label}</div>
                              {opt.sublabel && (
                                <div className="truncate text-[10.5px] text-slate-400">{opt.sublabel}</div>
                              )}
                            </div>
                          </div>
                          {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-teal-600" />}
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          </div>,
          portalContainer || document.body
        )}
    </>
  );
}
