import { useEffect, useMemo, useRef, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  FlaskConical,
  Layers,
  Package,
  Search,
  Wheat,
  X,
} from 'lucide-react';
import { grnMaterialGroup, grnMaterialGroups, isGrnInput } from '../../lib/grnMaterials';
import type { RawMaterial } from '../../types/database';

const groupIcons = {
  'Raw materials': Wheat,
  Packaging: Package,
  Premixes: Layers,
  'Additives & minerals': FlaskConical,
  'Other supplies': Package,
  'Needs category review': AlertTriangle,
};

export default function GRNMaterialPicker({
  materials,
  finishedCodes,
  value,
  disabled,
  onSelect,
}: {
  materials: RawMaterial[];
  finishedCodes: Set<string>;
  value: string;
  disabled: boolean;
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<string>('All');
  const [highlightIdx, setHighlightIdx] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const eligible = useMemo(
    () => materials.filter((material) => isGrnInput(material, finishedCodes)),
    [materials, finishedCodes]
  );

  const selected = useMemo(
    () => eligible.find((material) => material.id === value) || null,
    [eligible, value]
  );

  const SelectedIcon = selected ? groupIcons[grnMaterialGroup(selected)] : Package;

  const groupCounts = useMemo(() => {
    const counts: Record<string, number> = { All: eligible.length };
    for (const g of grnMaterialGroups) counts[g] = 0;
    for (const m of eligible) {
      const g = grnMaterialGroup(m);
      counts[g] = (counts[g] || 0) + 1;
    }
    return counts;
  }, [eligible]);

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    return eligible.filter((material) => {
      if (category !== 'All' && grnMaterialGroup(material) !== category) return false;
      if (tokens.length === 0) return true;
      const haystack = `${material.name} ${material.code} ${(material as RawMaterial & { sage_code?: string }).sage_code || ''} ${grnMaterialGroup(material)}`.toLowerCase();
      return tokens.every((t) => haystack.includes(t));
    });
  }, [eligible, category, search]);

  const groupedMatches = useMemo(() => {
    return grnMaterialGroups
      .map((group) => ({
        group,
        Icon: groupIcons[group],
        rows: matches.filter((m) => grnMaterialGroup(m) === group),
      }))
      .filter((entry) => entry.rows.length > 0);
  }, [matches]);

  const flatOrderedMatches = useMemo(
    () => groupedMatches.flatMap((g) => g.rows),
    [groupedMatches]
  );

  useEffect(() => {
    setHighlightIdx(0);
  }, [search, category, open]);

  const handleChoose = (id: string) => {
    onSelect(id);
    setOpen(false);
  };

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (disabled) return;
        setOpen(next);
        if (next) {
          setSearch('');
          setCategory('All');
          setHighlightIdx(0);
        }
      }}
    >
      <DialogPrimitive.Trigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-label="Select GRN material"
          disabled={disabled}
          className="flex min-h-10 w-full items-center gap-2.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-left text-sm transition hover:border-orange-400 focus:outline-none focus:ring-2 focus:ring-orange-500/25 focus:border-orange-500 disabled:opacity-50"
        >
          <SelectedIcon className="h-4 w-4 shrink-0 text-orange-700" />
          <span className="min-w-0 flex-1 truncate">
            {selected ? (
              <span className="flex items-center gap-2 min-w-0">
                <span className="font-mono text-[11px] font-extrabold text-orange-800 bg-orange-50 border border-orange-200 rounded px-1.5 py-0.2 shrink-0">
                  {selected.code}
                </span>
                <span className="truncate font-semibold text-slate-900">{selected.name}</span>
              </span>
            ) : (
              <span className="text-slate-500 text-xs">
                {disabled ? 'Loading input catalogue...' : 'Search material name or code...'}
              </span>
            )}
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
        </button>
      </DialogPrimitive.Trigger>

      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[120] bg-slate-950/60 backdrop-blur-[2px]" />
        <DialogPrimitive.Content
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            window.requestAnimationFrame(() => searchInputRef.current?.focus());
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setHighlightIdx((i) => Math.min(flatOrderedMatches.length - 1, i + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setHighlightIdx((i) => Math.max(0, i - 1));
            } else if (e.key === 'Enter' && flatOrderedMatches[highlightIdx]) {
              e.preventDefault();
              handleChoose(flatOrderedMatches[highlightIdx].id);
            }
          }}
          className="fixed left-1/2 top-1/2 z-[121] flex max-h-[84vh] w-[min(94vw,680px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl focus:outline-none"
        >
          {/* Solid Glossy Header matching GRN Hero */}
          <div className="flex shrink-0 items-center justify-between border-b border-teal-400/25 bg-gradient-to-r from-[#061423] via-[#0b2339] to-[#083b46] px-5 py-3.5 text-white">
            <div className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-orange-500/20 border border-orange-400/35 text-orange-300">
                <Package className="h-4 w-4" />
              </span>
              <div>
                <DialogPrimitive.Title className="text-sm font-extrabold tracking-tight">
                  GRN Input Catalogue
                </DialogPrimitive.Title>
                <DialogPrimitive.Description className="text-[11px] text-slate-300">
                  Search by material name, item code, or Sage code
                </DialogPrimitive.Description>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="rounded-md bg-orange-400/15 border border-orange-400/30 px-2.5 py-1 font-mono text-xs font-bold text-orange-200">
                {matches.length} items
              </span>
              <DialogPrimitive.Close asChild>
                <button
                  type="button"
                  aria-label="Close material catalogue"
                  className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </DialogPrimitive.Close>
            </div>
          </div>

          {/* Search Bar */}
          <div className="shrink-0 border-b border-slate-200 bg-white px-4 py-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search material name, item code or Sage code..."
                className="h-11 w-full rounded-xl border border-slate-300 bg-slate-50 pl-10 pr-9 text-sm font-semibold text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-orange-500 focus:bg-white focus:ring-2 focus:ring-orange-500/20"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    searchInputRef.current?.focus();
                  }}
                  className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          {/* Category Filter Pills */}
          <div
            role="group"
            aria-label="Material categories"
            className="flex shrink-0 flex-wrap gap-1.5 border-b border-orange-200 bg-[#fff7ed] px-4 py-2.5"
          >
            {['All', ...grnMaterialGroups].map((group) => {
              const Icon = group === 'All' ? Layers : groupIcons[group as keyof typeof groupIcons];
              const active = category === group;
              const count = groupCounts[group] || 0;
              if (group !== 'All' && count === 0) return null;
              return (
                <button
                  type="button"
                  key={group}
                  aria-pressed={active}
                  onClick={() => setCategory(group)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold transition ${
                    active
                      ? 'border-[#f97316] bg-[#f97316] text-white shadow-xs'
                      : 'border-orange-200 bg-white text-[#09072c] hover:border-orange-400 hover:bg-orange-50'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{group}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] ${
                      active ? 'bg-white/25 text-white' : 'bg-orange-50 text-orange-800'
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Solid White Smoothly Scrollable Results List */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain bg-white p-2.5">
            {groupedMatches.length === 0 ? (
              <div className="py-12 text-center">
                <p className="text-sm font-bold text-slate-700">No matching materials found</p>
                <p className="mt-1 text-xs text-slate-400">Try a different material name, code, or category.</p>
              </div>
            ) : (
              <div className="space-y-3">
                {groupedMatches.map(({ group, Icon, rows }) => (
                  <div key={group}>
                    <div className="sticky top-0 z-10 flex items-center gap-2 rounded-lg bg-slate-50/95 px-3 py-1.5 text-[11px] font-extrabold uppercase tracking-wider text-orange-800 backdrop-blur-xs">
                      <Icon className="h-3.5 w-3.5" />
                      <span>{group}</span>
                      <span className="ml-auto font-mono text-[10px] text-slate-400">{rows.length}</span>
                    </div>
                    <div className="mt-1 divide-y divide-slate-100">
                      {rows.map((material) => {
                        const isSelected = value === material.id;
                        const flatIdx = flatOrderedMatches.findIndex((m) => m.id === material.id);
                        const isHighlighted = flatIdx === highlightIdx;
                        return (
                          <button
                            key={material.id}
                            type="button"
                            onMouseEnter={() => setHighlightIdx(flatIdx)}
                            onClick={() => handleChoose(material.id)}
                            className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                              isSelected
                                ? 'bg-orange-50 ring-1 ring-orange-300'
                                : isHighlighted
                                  ? 'bg-slate-50'
                                  : 'bg-white hover:bg-slate-50'
                            }`}
                          >
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-orange-50 text-orange-700">
                              <Icon className="h-4 w-4" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-bold text-slate-900">{material.name}</p>
                              <p className="font-mono text-xs text-slate-500">{material.code}</p>
                            </div>
                            <span className="shrink-0 rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-600">
                              {material.unit}
                            </span>
                            {isSelected && <Check className="h-4 w-4 shrink-0 text-orange-600" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="flex shrink-0 items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-[11px] text-slate-500">
            <span>Use ↑ ↓ keys and Enter to select · Esc to close</span>
            <DialogPrimitive.Close asChild>
              <button
                type="button"
                className="rounded-lg border border-slate-300 bg-white px-3 py-1 font-bold text-slate-700 hover:bg-slate-100"
              >
                Close
              </button>
            </DialogPrimitive.Close>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
