import { X, Printer, FileText } from 'lucide-react';
import { format } from 'date-fns';
import type { DispatchOrder, DispatchItem } from '../../types/database';
import { bagSizeKg, bagsFromKg } from '../../lib/bagUnits';

interface DeliveryNoteModalProps {
  order: DispatchOrder | null;
  items: DispatchItem[];
  isOpen: boolean;
  onClose: () => void;
}

export default function DeliveryNoteModal({ order, items, isOpen, onClose }: DeliveryNoteModalProps) {
  if (!isOpen || !order) return null;

  const formattedDate = order.dispatch_date
    ? format(new Date(order.dispatch_date), 'dd / MM / yy')
    : format(new Date(), 'dd / MM / yy');

  const fromName = (order.warehouses as any)?.name || 'Derbyshire';
  const toName =
    order.dispatch_type === 'customer_direct'
      ? order.customer_name || 'Direct Customer'
      : (order.branches as any)?.name || 'Branch';

  const hfdnRef = order.hfdn_reference || (order as any).ibt_transit_reference || '';
  const dnoteNumber = order.physical_dnote_number || order.dispatch_number.replace(/^DSP-/i, '');
  const issuedByName = (order as any).creator?.full_name || (order as any).prepared_by_name || '';
  const isIbtDone = order.accounts_posting_status === 'approved' || (order as any).ibt_transit_status === 'posted';

  const normalizedItems = items.map((item) => {
    const f = item.formulations as any;
    const size = bagSizeKg(item.bag_size_kg);
    const bags = Number(item.quantity_bags ?? bagsFromKg(item.quantity, size));
    const code = f?.sage_code || f?.code || '';
    const name = f?.name || code || 'Finished Feed';
    const shortLabel = code ? `× ${code}  —  ${name}` : `× ${name}`;
    return {
      id: item.id,
      bags,
      size,
      kg: Number(item.quantity || bags * size),
      shortLabel,
      code,
      name,
    };
  });

  const totalBags = normalizedItems.reduce((sum, i) => sum + i.bags, 0);
  const totalKg = normalizedItems.reduce((sum, i) => sum + i.kg, 0) || Number(order.total_weight || 0);
  const minPadRows = Math.max(15, normalizedItems.length);
  const emptyRowsCount = Math.max(0, minPadRows - normalizedItems.length);

  const handlePrint = () => {
    const rowsHtml = [
      ...normalizedItems.map(
        (it) => `
          <tr>
            <td style="text-align:center;font-weight:800;font-size:12px;color:#0f172a;">${it.bags.toLocaleString(undefined, { maximumFractionDigits: 3 })}</td>
            <td style="font-weight:700;color:#0f172a;">${it.shortLabel}</td>
            <td style="text-align:right;font-family:monospace;font-weight:700;color:#334155;">${it.kg.toLocaleString()} kg</td>
          </tr>`
      ),
      ...Array.from({ length: emptyRowsCount }).map(
        () => `
          <tr>
            <td style="height:22px;"></td>
            <td></td>
            <td></td>
          </tr>`
      ),
    ].join('');

    const html = `<!doctype html>
<html>
<head>
  <title>Delivery Note ${dnoteNumber}</title>
  <style>
    @page { size: A4 portrait; margin: 0; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #0f172a; margin: 0; padding: 10mm 12mm; font-size: 11px; }
    .sheet { border: 2px solid #1e3a8a; border-radius: 6px; padding: 14px 16px; }
    .top-badge-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
    .dn-pill { background: #1e3a8a; color: #fff; font-weight: 800; font-size: 11px; letter-spacing: 0.08em; padding: 3px 14px; border-radius: 999px; }
    .hfdn { font-size: 11px; font-weight: 800; color: #1e3a8a; }
    .hfdn span { font-family: monospace; font-size: 13px; color: #0f172a; margin-left: 4px; border-bottom: 1.5px dotted #1e3a8a; padding: 0 6px; }
    .brand-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 10px; }
    .logo-oval { display: inline-block; background: #1e3a8a; color: #fff; padding: 6px 20px; border-radius: 999px; border: 2px solid #f59e0b; font-size: 22px; font-weight: 900; font-style: italic; letter-spacing: -0.02em; }
    .logo-oval span { color: #f59e0b; }
    .tagline { font-size: 10px; font-weight: 700; color: #b45309; font-style: italic; margin-top: 3px; }
    .co-info { text-align: right; font-size: 10px; line-height: 1.35; color: #1e3a8a; }
    .co-name { font-size: 12px; font-weight: 900; }
    .red-no { font-size: 22px; font-weight: 900; color: #dc2626; font-family: monospace; letter-spacing: 0.05em; margin-top: 4px; }
    .meta-grid { display: grid; grid-template-columns: 1.25fr 1fr; gap: 12px; margin-bottom: 8px; }
    .meta-box { border: 1.5px solid #1e3a8a; border-radius: 5px; padding: 7px 10px; font-size: 11px; }
    .meta-line { display: flex; align-items: baseline; gap: 6px; margin-bottom: 5px; }
    .meta-line:last-child { margin-bottom: 0; }
    .meta-lbl { font-weight: 800; color: #1e3a8a; min-width: 52px; font-size: 10px; }
    .meta-val { flex: 1; border-bottom: 1px dotted #1e3a8a; font-weight: 700; color: #0f172a; padding-left: 4px; min-height: 15px; }
    .clause-row { display: flex; justify-content: space-between; align-items: baseline; font-size: 10.5px; color: #1e3a8a; font-weight: 600; margin: 6px 0 6px; }
    table { width: 100%; border-collapse: collapse; border: 1.5px solid #1e3a8a; }
    th { background: #eff6ff; color: #1e3a8a; border: 1px solid #1e3a8a; padding: 5px 8px; font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; }
    td { border: 1px solid #1e3a8a; padding: 4px 8px; font-size: 11px; }
    tfoot td { background: #eff6ff; font-weight: 800; border-top: 2px solid #1e3a8a; color: #1e3a8a; }
    .sign-grid { margin-top: 12px; display: grid; grid-template-columns: 1.25fr 1fr; gap: 16px; font-size: 11px; color: #1e3a8a; }
    .sign-line { display: flex; align-items: baseline; gap: 6px; margin-bottom: 7px; font-weight: 700; }
    .dots { flex: 1; border-bottom: 1.5px dotted #1e3a8a; min-height: 15px; color: #0f172a; padding-left: 4px; }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="top-badge-row">
      <div style="width:120px;"></div>
      <div class="dn-pill">DELIVERY NOTE</div>
      <div class="hfdn">HFDN<span>${hfdnRef || order.dispatch_number}</span></div>
    </div>

    <div class="brand-row">
      <div>
        <div class="logo-oval">hyper<span>feeds</span></div>
        <div class="tagline">"Exceeding your expectation"</div>
      </div>
      <div class="co-info">
        <div class="co-name">HYPERFEEDS ANIMAL NUTRITION (PVT) LTD</div>
        <div>584 Margolis Road, Derbyshire, Waterfalls, Harare</div>
        <div>Tel: +263 778 882 849 / 46 / 48</div>
        <div class="red-no">${dnoteNumber}</div>
      </div>
    </div>

    <div class="meta-grid">
      <div class="meta-box">
        <div class="meta-line"><span class="meta-lbl">FROM:</span><span class="meta-val">${fromName}</span></div>
        <div class="meta-line"><span class="meta-lbl">TO:</span><span class="meta-val">${toName}</span></div>
        <div class="meta-line"><span class="meta-lbl">TRUCK:</span><span class="meta-val">${order.vehicle_number || ''}${order.driver_name ? ` · ${order.driver_name}` : ''}</span></div>
      </div>
      <div class="meta-box">
        <div class="meta-line"><span class="meta-lbl">DATE:</span><span class="meta-val">${formattedDate}</span></div>
        <div class="meta-line"><span class="meta-lbl">ORDER:</span><span class="meta-val">${order.order_number || order.dispatch_number}</span></div>
        <div class="meta-line"><span class="meta-lbl">VAT No:</span><span class="meta-val">${order.vat_number || ''}</span></div>
      </div>
    </div>

    <div class="clause-row">
      <span>Please receive the following in good order and condition.</span>
      <span style="color:#0f172a;font-weight:700;">${order.driver_name || ''}</span>
    </div>

    <table>
      <thead>
        <tr>
          <th style="width:78px;text-align:center;">QTY</th>
          <th style="text-align:left;">DESCRIPTION</th>
          <th style="width:92px;text-align:right;">WEIGHT</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
      <tfoot>
        <tr>
          <td style="text-align:center;font-size:12px;">${totalBags.toLocaleString(undefined, { maximumFractionDigits: 3 })}</td>
          <td>TOTAL BAGS (${normalizedItems.length} line${normalizedItems.length === 1 ? '' : 's'})</td>
          <td style="text-align:right;font-family:monospace;">${totalKg.toLocaleString()} kg</td>
        </tr>
      </tfoot>
    </table>

    ${order.delivery_notes ? `<div style="margin-top:8px;font-size:10.5px;color:#334155;"><strong>Notes:</strong> ${order.delivery_notes}</div>` : ''}

    <div class="sign-grid">
      <div>
        <div class="sign-line"><span>Issued by:</span><span class="dots">${issuedByName}</span></div>
        <div class="sign-line"><span>Date:</span><span class="dots">${formattedDate}</span></div>
        <div style="font-weight:800;margin:8px 0 6px;font-size:10.5px;">Goods received in good order and condition</div>
        <div class="sign-line"><span>Name:</span><span class="dots"></span></div>
        <div class="sign-line"><span>Date:</span><span class="dots">${order.branch_confirmed_at ? format(new Date(order.branch_confirmed_at), 'dd / MM / yy') : ''}</span></div>
      </div>
      <div style="position:relative;">
        ${isIbtDone ? `<div style="position:absolute;right:8px;top:-42px;border:2.5px solid #059669;color:#059669;font-weight:900;font-size:16px;letter-spacing:0.12em;padding:2px 12px;border-radius:6px;transform:rotate(-8deg);opacity:0.85;">DONE</div>` : ''}
        <div class="sign-line" style="margin-top:4px;"><span>Signature:</span><span class="dots"></span></div>
        <div class="sign-line" style="margin-top:46px;"><span>Signature:</span><span class="dots"></span></div>
      </div>
    </div>
  </div>
</body>
</html>`;

    const existing = document.getElementById('delivery-note-print-frame');
    if (existing) existing.remove();
    const iframe = document.createElement('iframe');
    iframe.id = 'delivery-note-print-frame';
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);
    const doc = iframe.contentWindow?.document;
    if (!doc) return;
    doc.open();
    doc.write(html);
    doc.close();
    setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    }, 250);
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs overflow-y-auto" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[94vh] flex flex-col overflow-hidden my-auto border border-slate-200" onClick={(e) => e.stopPropagation()}>
        {/* Top Control Bar */}
        <div className="bg-[#0a1829] text-white px-5 py-3.5 flex items-center justify-between border-b-2 border-[#f39200]">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-teal-500/20 rounded-xl border border-teal-400/30 text-teal-300">
              <FileText className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-extrabold text-base leading-tight">Hyperfeeds Delivery Note (D-Note)</h3>
              <p className="text-[11px] text-slate-300 font-mono">
                {order.dispatch_number} {hfdnRef ? `· HFDN: ${hfdnRef}` : ''}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 bg-[#f39200] hover:bg-[#d98100] text-white px-4 py-2 rounded-xl text-xs font-extrabold shadow-sm transition-all active:scale-95"
            >
              <Printer className="w-4 h-4" />
              Print D-Note
            </button>
            <button onClick={onClose} className="p-1.5 text-slate-300 hover:text-white hover:bg-white/10 rounded-lg">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Visual Hyperfeeds D-Note Preview */}
        <div className="p-5 overflow-y-auto bg-slate-100/70">
          <div className="border-2 border-blue-900 rounded-lg p-5 bg-white shadow-sm text-slate-900">
            {/* Top Badge + HFDN */}
            <div className="flex items-center justify-between mb-2">
              <div className="w-24 hidden sm:block" />
              <span className="bg-blue-900 text-white font-extrabold px-4 py-0.5 rounded-full text-[11px] tracking-widest uppercase">
                DELIVERY NOTE
              </span>
              <div className="text-xs font-extrabold text-blue-900">
                HFDN <span className="font-mono text-slate-900 border-b border-dotted border-blue-900 px-1.5">{hfdnRef || order.dispatch_number}</span>
              </div>
            </div>

            {/* Brand + Red Number */}
            <div className="flex flex-wrap justify-between items-start gap-4 mb-3">
              <div>
                <div className="inline-block bg-blue-900 text-white px-5 py-1.5 rounded-full border-2 border-amber-500 text-2xl font-black italic tracking-tight">
                  hyper<span className="text-amber-400">feeds</span>
                </div>
                <p className="text-[11px] font-bold italic text-amber-700 mt-1">"Exceeding your expectation"</p>
              </div>
              <div className="text-right text-[11px] text-blue-950 leading-snug">
                <p className="font-black text-xs">HYPERFEEDS ANIMAL NUTRITION (PVT) LTD</p>
                <p>584 Margolis Road, Derbyshire, Waterfalls, Harare</p>
                <p>Tel: +263 778 882 849 / 46 / 48</p>
                <p className="text-2xl font-black font-mono text-rose-600 tracking-wider mt-1">{dnoteNumber}</p>
              </div>
            </div>

            {/* FROM/TO & DATE/ORDER/VAT Boxes */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3 text-xs">
              <div className="border border-blue-900 rounded-md p-2.5 space-y-1.5">
                <div className="flex gap-2">
                  <span className="font-extrabold text-blue-900 w-12">FROM:</span>
                  <span className="flex-1 border-b border-dotted border-blue-900 font-bold">{fromName}</span>
                </div>
                <div className="flex gap-2">
                  <span className="font-extrabold text-blue-900 w-12">TO:</span>
                  <span className="flex-1 border-b border-dotted border-blue-900 font-bold">{toName}</span>
                </div>
                <div className="flex gap-2">
                  <span className="font-extrabold text-blue-900 w-12">TRUCK:</span>
                  <span className="flex-1 border-b border-dotted border-blue-900 font-semibold">
                    {order.vehicle_number || '—'} {order.driver_name ? `· ${order.driver_name}` : ''}
                  </span>
                </div>
              </div>
              <div className="border border-blue-900 rounded-md p-2.5 space-y-1.5">
                <div className="flex gap-2">
                  <span className="font-extrabold text-blue-900 w-14">DATE:</span>
                  <span className="flex-1 border-b border-dotted border-blue-900 font-bold font-mono">{formattedDate}</span>
                </div>
                <div className="flex gap-2">
                  <span className="font-extrabold text-blue-900 w-14">ORDER:</span>
                  <span className="flex-1 border-b border-dotted border-blue-900 font-mono font-bold">{order.order_number || order.dispatch_number}</span>
                </div>
                <div className="flex gap-2">
                  <span className="font-extrabold text-blue-900 w-14">VAT No:</span>
                  <span className="flex-1 border-b border-dotted border-blue-900 font-mono">{order.vat_number || ''}</span>
                </div>
              </div>
            </div>

            <div className="flex justify-between text-[11px] font-semibold text-blue-900 mb-2">
              <span>Please receive the following in good order and condition.</span>
              <span className="font-bold text-slate-800">{order.driver_name || ''}</span>
            </div>

            {/* QTY | DESCRIPTION | WEIGHT Table */}
            <div className="border border-blue-900 rounded overflow-hidden mb-4">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="bg-blue-50 text-blue-900 border-b border-blue-900 uppercase text-[10px] font-extrabold">
                    <th className="py-2 px-3 border-r border-blue-900 w-20 text-center">QTY</th>
                    <th className="py-2 px-3 border-r border-blue-900 text-left">DESCRIPTION</th>
                    <th className="py-2 px-3 w-24 text-right">WEIGHT</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-blue-900/40">
                  {normalizedItems.map((it, idx) => (
                    <tr key={it.id || idx} className="h-8">
                      <td className="px-3 py-1 border-r border-blue-900 text-center font-extrabold text-slate-900 font-mono">
                        {it.bags.toLocaleString(undefined, { maximumFractionDigits: 3 })}
                      </td>
                      <td className="px-3 py-1 border-r border-blue-900 font-bold text-slate-900">
                        {it.shortLabel}
                      </td>
                      <td className="px-3 py-1 text-right font-mono font-semibold text-slate-700">
                        {it.kg.toLocaleString()} kg
                      </td>
                    </tr>
                  ))}
                  {Array.from({ length: Math.max(0, 8 - normalizedItems.length) }).map((_, idx) => (
                    <tr key={`pad-${idx}`} className="h-7">
                      <td className="border-r border-blue-900" />
                      <td className="border-r border-blue-900" />
                      <td />
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-blue-50 border-t-2 border-blue-900 font-extrabold text-blue-950">
                    <td className="py-2 px-3 border-r border-blue-900 text-center font-mono">{totalBags.toLocaleString(undefined, { maximumFractionDigits: 3 })}</td>
                    <td className="py-2 px-3 border-r border-blue-900">TOTAL BAGS ({normalizedItems.length} line{normalizedItems.length === 1 ? '' : 's'})</td>
                    <td className="py-2 px-3 text-right font-mono">{totalKg.toLocaleString()} kg</td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Authentic Hyperfeeds Sign-Off Block */}
            <div className="relative grid grid-cols-1 sm:grid-cols-2 gap-6 text-xs font-bold text-blue-900 pt-2">
              {isIbtDone && (
                <div className="pointer-events-none absolute right-4 -top-8 -rotate-6 rounded-md border-2 border-emerald-600 px-3 py-0.5 text-sm font-black tracking-widest text-emerald-600 opacity-85">
                  DONE
                </div>
              )}
              <div className="space-y-2">
                <div className="flex gap-2"><span>Issued by:</span><span className="flex-1 border-b border-dotted border-blue-900 text-slate-900">{issuedByName}</span></div>
                <div className="flex gap-2"><span>Date:</span><span className="flex-1 border-b border-dotted border-blue-900 text-slate-900 font-mono">{formattedDate}</span></div>
                <p className="pt-2 text-[11px] font-extrabold text-blue-950">Goods received in good order and condition</p>
                <div className="flex gap-2"><span>Name:</span><span className="flex-1 border-b border-dotted border-blue-900" /></div>
                <div className="flex gap-2"><span>Date:</span><span className="flex-1 border-b border-dotted border-blue-900 text-slate-900 font-mono">{order.branch_confirmed_at ? format(new Date(order.branch_confirmed_at), 'dd / MM / yy') : ''}</span></div>
              </div>
              <div className="space-y-2">
                <div className="flex gap-2 mt-1"><span>Signature:</span><span className="flex-1 border-b border-dotted border-blue-900" /></div>
                <div className="flex gap-2 mt-12"><span>Signature:</span><span className="flex-1 border-b border-dotted border-blue-900" /></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
