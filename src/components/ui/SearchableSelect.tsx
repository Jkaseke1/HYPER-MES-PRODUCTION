import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Layers, Package, Search, X } from 'lucide-react';

export interface SearchableOption {
  value: string;
  label: string;
  code?: string;
  sublabel?: string;
  unit?: string;
  group?: string;
  keywords?: string;
}

interface SearchableSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SearchableOption[];
  title?: string;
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
  title = 'Select item catalogue',
  placeholder = 'Search & select item...',
  searchPlaceholder = 'Search material name, item code or Sage code...',
  emptyMessage = 'No matching items found',
  disabled = false,
  allowClear = false,
  className = '',
  ariaLabel,
}: SearchableSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<string>('ALL');
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [menuStyle, setMenuStyle] = useState<{ top: number; left: number; width: number; openUp: boolean }>({
    top: 0,
    left: 0,
    width: 440,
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

  // Extract distinct groups for GRN-style category filter pills
  const categories = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const opt of options) {
      if (opt.group && !seen.has(opt.group)) {
        seen.add(opt.group);
        list.push(opt.group);
      }
    }
    return list;
  }, [options]);

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    return options.filter((opt) => {
      if (activeCategory !== 'ALL' && opt.group !== activeCategory) return false;
      if (!tokens.length) return true;
      const hay = `${opt.code || ''} ${opt.label} ${opt.sublabel || ''} ${opt.group || ''} ${opt.keywords || ''}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [options, query, activeCategory]);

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
    const openUp = spaceBelow < 360 && spaceAbove > spaceBelow;
    const desiredWidth = Math.max(rect.width, 460);
    const width = Math.min(desiredWidth, hostRect.width - 20);
    const relLeft = rect.left - hostRect.left;
    const maxLeft = Math.max(10, hostRect.width - width - 10);

    setMenuStyle({
      top: openUp ? rect.top - hostRect.top - 6 : rect.bottom - hostRect.top + 6,
      left: Math.max(10, Math.min(relLeft, maxLeft)),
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
    if (!open) {
      setQuery('');
      setActiveCategory('ALL');
    }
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

  const isDialogHost = portalContainer && portalContainer !== document.body;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={() => !disabled && setOpen((prev) => !prev)}
        className={`flex w-full items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-left text-sm font-medium text-slate-800 shadow-2xs transition hover:border-[#f39200] focus:border-[#f39200] focus:outline-none focus:ring-2 focus:ring-[#f39200]/20 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-400 ${className}`}
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate">
          {selectedOption ? (
            <>
              {selectedOption.code && (
                <span className="shrink-0 rounded bg-amber-50 border border-amber-200 px-1.5 py-0.2 font-mono text-[11px] font-bold text-amber-900">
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
          <ChevronDown className={`h-4 w-4 text-slate-400 transition-transform ${open ? 'rotate-180 text-[#f39200]' : ''}`} />
        </span>
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              position: isDialogHost ? 'absolute' : 'fixed',
              top: menuStyle.openUp ? undefined : menuStyle.top,
              bottom: menuStyle.openUp
                ? (isDialogHost
                    ? portalContainer.getBoundingClientRect().height - menuStyle.top
                    : window.innerHeight - menuStyle.top)
                : undefined,
              left: menuStyle.left,
              width: menuStyle.width,
              zIndex: 9999,
            }}
            className="overflow-hidden rounded-xl border border-[#f39200]/60 bg-white shadow-2xl shadow-slate-950/30"
            onKeyDown={handleKeyDown}
            onWheel={(e) => e.stopPropagation()}
          >
            {/* GRN-Style Dark Navy Catalogue Header */}
            <div className="flex items-center justify-between gap-2 bg-[#0b1026] px-3.5 py-2.5 text-white border-b-2 border-[#f39200]">
              <div className="flex items-center gap-2 min-w-0">
                <Package className="h-4 w-4 shrink-0 text-[#f39200]" />
                <span className="truncate text-xs font-extrabold tracking-tight">{title}</span>
              </div>
              <span className="shrink-0 rounded-md bg-white/10 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-200 tabular-nums">
                {filteredOptions.length} {filteredOptions.length === 1 ? 'item' : 'items'}
              </span>
            </div>

            {/* Prominent Amber-Bordered Search Input */}
            <div className="border-b border-amber-100 bg-amber-50/30 p-2.5">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setHighlightIdx(0);
                  }}
                  placeholder={searchPlaceholder}
                  className="w-full rounded-lg border-2 border-[#f39200] bg-white py-2 pl-9 pr-8 text-xs font-semibold text-slate-900 placeholder:font-normal placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#f39200]/25"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      searchInputRef.current?.focus();
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              {/* Category Filter Pills (when options have groups) */}
              {categories.length > 1 && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveCategory('ALL');
                      setHighlightIdx(0);
                    }}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                      activeCategory === 'ALL'
                        ? 'border-[#f39200] bg-[#f39200] text-white shadow-2xs'
                        : 'border-amber-200/80 bg-white text-slate-700 hover:border-[#f39200]/60 hover:bg-amber-50'
                    }`}
                  >
                    <Layers className="h-3 w-3" /> All
                  </button>
                  {categories.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => {
                        setActiveCategory(cat);
                        setHighlightIdx(0);
                      }}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                        activeCategory === cat
                          ? 'border-[#f39200] bg-[#f39200] text-white shadow-2xs'
                          : 'border-amber-200/80 bg-white text-slate-700 hover:border-[#f39200]/60 hover:bg-amber-50'
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Scrollable GRN-Style Catalogue List */}
            <div className="max-h-72 overflow-y-auto p-1.5">
              {filteredOptions.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-slate-400">{emptyMessage}</div>
              ) : (
                groupedList.map((grp) => (
                  <div key={grp.group || 'default'} className="mb-2 last:mb-0">
                    {grp.group && (
                      <div className="sticky top-0 z-10 flex items-center gap-1.5 bg-white/95 px-2.5 py-1.5 text-[11px] font-bold text-amber-800">
                        <span>{grp.group}</span>
                        <span className="font-mono text-[10px] font-semibold text-slate-400">{grp.items.length}</span>
                      </div>
                    )}
                    <div className="space-y-0.5">
                      {grp.items.map(({ opt, flatIdx }) => {
                        const isSelected = opt.value === value;
                        const isHighlighted = flatIdx === highlightIdx;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onMouseEnter={() => setHighlightIdx(flatIdx)}
                            onClick={() => selectOption(opt)}
                            className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition ${
                              isSelected
                                ? 'border-l-4 border-l-[#f39200] bg-amber-50 text-slate-950'
                                : isHighlighted
                                  ? 'border-l-4 border-l-[#f39200] bg-amber-50/75 text-slate-950'
                                  : 'border-l-4 border-l-transparent text-slate-800 hover:bg-amber-50/50'
                            }`}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2.5">
                              <span
                                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                                  isSelected || isHighlighted
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-amber-50/80 text-amber-700'
                                }`}
                              >
                                <Package className="h-4 w-4" />
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-xs font-bold text-slate-900">{opt.label}</div>
                                <div className="flex items-center gap-1.5 truncate font-mono text-[11px] text-slate-500">
                                  {opt.code && <span>{opt.code}</span>}
                                  {opt.code && opt.sublabel && <span className="text-slate-300">·</span>}
                                  {opt.sublabel && <span className="font-sans text-[10.5px]">{opt.sublabel}</span>}
                                </div>
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              {opt.unit && (
                                <span className="font-mono text-[11px] font-semibold text-slate-400">{opt.unit}</span>
                              )}
                              {isSelected && <Check className="h-4 w-4 text-[#f39200]" />}
                            </div>
                          </button>
                        );
                      })}
                    </div>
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
