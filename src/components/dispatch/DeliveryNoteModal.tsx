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

const HYPERFEEDS_LOGO_SVG = `<svg viewBox="0 0 260 76" width="215" height="62" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Hyperfeeds Animal Nutrition">
  <!-- Subtle terracotta outer bottom-right swoosh matching official D-Note -->
  <path d="M 38 66 C 110 75, 228 69, 252 44 C 258 37, 257 29, 250 24 C 254 31, 251 39, 244 45 C 218 65, 112 71, 38 66 Z" fill="#df6a28"/>
  <!-- Main royal-navy oval -->
  <ellipse cx="127" cy="36" rx="122" ry="30" fill="#1b3d7a"/>
  <!-- Stylized 2-blade grain sprout above 'r' -->
  <path d="M 118 19 C 116 12, 113 9, 108 7 C 113 11, 115 15, 116 20 Z" fill="#df6a28"/>
  <path d="M 121 19 C 122 12, 126 8, 132 6 C 127 11, 124 15, 123 20 Z" fill="#df6a28"/>
  <!-- 'hyper' (white) + 'feeds' (orange) bold italic wordmark -->
  <text x="126" y="42" text-anchor="middle" font-family="'Arial Black', 'Helvetica Neue', Arial, sans-serif" font-weight="900" font-style="italic" font-size="31" letter-spacing="-0.8">
    <tspan fill="#ffffff">hyper</tspan><tspan fill="#df6a28">feeds</tspan>
  </text>
  <!-- 'ANIMAL NUTRITION' sub-label inside oval -->
  <text x="127" y="57" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="8.2" letter-spacing="2.2" fill="#ffffff">ANIMAL NUTRITION</text>
</svg>`;

export default function DeliveryNoteModal({ order, items, isOpen, onClose }: DeliveryNoteModalProps) {
  if (!isOpen || !order) return null;

  const formattedDate = order.dispatch_date
    ? format(new Date(order.dispatch_date), 'dd / MM / yy')
    : format(new Date(), 'dd / MM / yy');

  const fromCode = (order.warehouses as any)?.code || 'DEB';
  const fromName = (order.warehouses as any)?.name || 'Derbyshire Warehouse';
  const toCode =
    order.dispatch_type === 'customer_direct'
      ? ''
      : (order.branches as any)?.sage_warehouse_code || (order.branches as any)?.code || '';
  const toName =
    order.dispatch_type === 'customer_direct'
      ? order.customer_name || 'Direct Customer'
      : (order.branches as any)?.name || 'Branch Warehouse';

  const hfdnRef = order.hfdn_reference || (order as any).ibt_transit_reference || '';
  const dnoteNumber = order.physical_dnote_number || order.dispatch_number.replace(/^DSP-/i, '');
  const issuedByName = (order as any).creator?.full_name || (order as any).prepared_by_name || '';
  const isIbtDone = order.accounts_posting_status === 'approved' || (order as any).ibt_transit_status === 'posted';
  const fullDateIssued = order.dispatch_date
    ? format(new Date(order.dispatch_date), 'dd/MM/yyyy')
    : format(new Date(), 'dd/MM/yyyy');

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

  const extraItems: Array<{ id?: string; sage_code?: string; name: string; quantity: number; unit?: string; post_to_sage?: boolean }> =
    Array.isArray((order as any).extra_items) ? (order as any).extra_items : [];

  const totalBags = normalizedItems.reduce((sum, i) => sum + i.bags, 0);
  const totalKg = normalizedItems.reduce((sum, i) => sum + i.kg, 0) || Number(order.total_weight || 0);
  const totalLineCount = normalizedItems.length + extraItems.length;
  const isDense = totalLineCount > 10;
  const minPadRows = Math.max(12, totalLineCount);
  const emptyRowsCount = Math.max(0, minPadRows - totalLineCount);

  const handlePrint = () => {
    const rowPad = totalLineCount > 14 ? '2.5px 6px' : '4px 8px';
    const rowFont = totalLineCount > 14 ? '10px' : '11px';
    const qtyFont = totalLineCount > 14 ? '10.5px' : '11.5px';
    const emptyH = totalLineCount > 14 ? '17px' : '21px';
    const rowsHtml = [
      ...normalizedItems.map(
        (it) => `
          <tr>
            <td style="text-align:center;font-weight:800;font-size:${qtyFont};color:#0f172a;padding:${rowPad};">${it.bags.toLocaleString(undefined, { maximumFractionDigits: 3 })}</td>
            <td style="font-weight:700;color:#0f172a;font-size:${rowFont};padding:${rowPad};">${it.shortLabel}</td>
            <td style="text-align:right;font-family:monospace;font-weight:700;color:#334155;font-size:${rowFont};padding:${rowPad};">${it.kg.toLocaleString()} kg</td>
          </tr>`
      ),
      ...(extraItems.length > 0
        ? [
            `<tr><td colspan="3" style="background:#f1f5f9;font-weight:800;font-size:9px;color:#1b3d7a;text-transform:uppercase;letter-spacing:0.06em;padding:3px 6px;">Additional Equipment, Vet Meds &amp; Branch Supplies</td></tr>`,
            ...extraItems.map(
              (ex) => `
                <tr>
                  <td style="text-align:center;font-weight:800;font-size:${qtyFont};color:#0f172a;padding:${rowPad};">${Number(ex.quantity || 0).toLocaleString()}</td>
                  <td style="font-weight:700;color:#0f172a;font-size:${rowFont};padding:${rowPad};">× ${ex.sage_code ? `${ex.sage_code} — ` : ''}${ex.name}</td>
                  <td style="text-align:right;font-family:monospace;font-weight:700;color:#475569;font-size:${rowFont};padding:${rowPad};">${ex.unit || 'units'}</td>
                </tr>`
            ),
          ]
        : []),
      ...Array.from({ length: emptyRowsCount }).map(
        () => `
          <tr>
            <td style="height:${emptyH};padding:0;"></td>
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
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #0f172a; margin: 0; padding: 7mm 10mm; font-size: 10.5px; }
    .sheet { border: 2px solid #1b3d7a; border-radius: 6px; padding: 11px 14px; }
    .top-badge-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
    .dn-pill { background: #1b3d7a; color: #fff; font-weight: 800; font-size: 10.5px; letter-spacing: 0.08em; padding: 2.5px 14px; border-radius: 999px; }
    .hfdn { font-size: 10.5px; font-weight: 800; color: #1b3d7a; }
    .hfdn span { font-family: monospace; font-size: 12px; color: #0f172a; margin-left: 4px; border-bottom: 1.5px dotted #1b3d7a; padding: 0 6px; }
    .brand-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 7px; }
    .logo-wrap { display: flex; flex-direction: column; align-items: center; }
    .tagline { font-size: 10px; font-weight: 700; color: #c85a22; font-style: italic; margin-top: 1px; }
    .co-info { text-align: right; font-size: 9.5px; line-height: 1.3; color: #1b3d7a; }
    .co-name { font-size: 11.5px; font-weight: 900; }
    .red-no { font-size: 20px; font-weight: 900; color: #dc2626; font-family: monospace; letter-spacing: 0.05em; margin-top: 3px; }
    .meta-grid { display: grid; grid-template-columns: 1.25fr 1fr; gap: 10px; margin-bottom: 6px; }
    .meta-box { border: 1.5px solid #1b3d7a; border-radius: 5px; padding: 5px 9px; font-size: 10.5px; }
    .meta-line { display: flex; align-items: baseline; gap: 6px; margin-bottom: 3.5px; }
    .meta-line:last-child { margin-bottom: 0; }
    .meta-lbl { font-weight: 800; color: #1b3d7a; min-width: 48px; font-size: 9.5px; }
    .meta-val { flex: 1; border-bottom: 1px dotted #1b3d7a; font-weight: 700; color: #0f172a; padding-left: 4px; min-height: 14px; }
    .clause-row { display: flex; justify-content: space-between; align-items: baseline; font-size: 10px; color: #1b3d7a; font-weight: 600; margin: 4px 0; }
    table { width: 100%; border-collapse: collapse; border: 1.5px solid #1b3d7a; }
    th { background: #eff6ff; color: #1b3d7a; border: 1px solid #1b3d7a; padding: 4px 8px; font-size: 9.5px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; }
    td { border: 1px solid #1b3d7a; padding: ${rowPad}; font-size: ${rowFont}; }
    tfoot td { background: #eff6ff; font-weight: 800; border-top: 2px solid #1b3d7a; color: #1b3d7a; padding: 5px 8px; }
    .sign-grid { margin-top: 9px; display: grid; grid-template-columns: 1.25fr 1fr; gap: 14px; font-size: 10.5px; color: #1b3d7a; }
    .sign-line { display: flex; align-items: baseline; gap: 6px; margin-bottom: 5px; font-weight: 700; }
    .dots { flex: 1; border-bottom: 1.5px dotted #1b3d7a; min-height: 14px; color: #0f172a; padding-left: 4px; }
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
      <div class="logo-wrap">
        ${HYPERFEEDS_LOGO_SVG}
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

  const handlePrintIbtNote = () => {
    const ibtNumber = hfdnRef || `IBT-${order.dispatch_number}`;
    const ibtRowsHtml = normalizedItems
      .map(
        (it) => `
          <tr>
            <td style="font-family:monospace;font-weight:700;padding:4px 6px;">${it.code}</td>
            <td style="padding:4px 6px;">${it.name}</td>
            <td style="text-align:right;font-family:monospace;padding:4px 6px;">${it.bags.toFixed(4)}</td>
            <td style="padding:4px 6px;">Unit</td>
          </tr>`
      )
      .join('');

    const html = `<!doctype html>
<html>
<head>
  <title>Warehouse IBT Delivery Note ${ibtNumber}</title>
  <style>
    @page { size: A4 portrait; margin: 0; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body { font-family: Arial, Helvetica, sans-serif; color: #111827; margin: 0; padding: 14mm 15mm; font-size: 11px; }
    .hdr { text-align: center; margin-bottom: 18px; }
    .hdr h1 { margin: 0; font-size: 20px; font-weight: 800; }
    .hdr p { margin: 4px 0 0; font-size: 12px; font-weight: 700; color: #374151; }
    .addr-grid { display: grid; grid-template-columns: 1.4fr 1fr; gap: 16px; margin-bottom: 20px; font-size: 11.5px; }
    .addr-row { display: flex; gap: 14px; margin-bottom: 16px; }
    .addr-lbl { width: 42px; font-weight: 700; color: #374151; }
    .addr-code { width: 52px; font-weight: 800; font-family: monospace; }
    .box-grid { display: grid; grid-template-columns: 1.05fr 1.05fr 1.25fr 1fr; gap: 6px; margin-bottom: 16px; }
    .box-col label { display: block; text-align: center; font-weight: 700; font-size: 10.5px; margin-bottom: 3px; }
    .box-col .val { border: 1px solid #374151; border-radius: 3px; padding: 5px 8px; text-align: center; font-weight: 700; min-height: 25px; font-size: 11px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 28px; }
    th { text-align: left; border-bottom: 1.5px solid #111827; padding: 5px 6px; font-size: 11px; font-weight: 800; }
    .total-cell { border-top: 1px solid #111827; border-bottom: 3px double #111827; font-family: monospace; font-weight: 800; text-align: right; padding: 5px 6px; }
    .sign-wrap { max-width: 420px; margin-top: 24px; }
    .sign-row { display: flex; align-items: baseline; gap: 12px; margin-bottom: 18px; font-size: 11.5px; }
    .sign-row span { width: 90px; font-weight: 600; }
    .sign-row .line { flex: 1; border-bottom: 1px solid #111827; min-height: 16px; }
  </style>
</head>
<body>
  <div class="hdr">
    <h1>Warehouse IBT Delivery Note</h1>
    <p>Hyperfeeds 2024</p>
  </div>

  <div class="addr-grid">
    <div>
      <div class="addr-row"><span class="addr-lbl">From:</span><span class="addr-code">${fromCode}</span><span>${fromName}</span></div>
      <div class="addr-row"><span class="addr-lbl">To:</span><span class="addr-code">${toCode}</span><span>${toName}</span></div>
    </div>
    <div style="font-size:11px;line-height:1.6;">
      <div>Dispatch Ref: <strong>${order.dispatch_number}</strong></div>
      <div>Driver / Rep: ${order.driver_name || ''}</div>
      <div>Telephone: ${order.driver_phone || ''}</div>
      <div>Truck Reg: ${order.vehicle_number || ''}</div>
    </div>
  </div>

  <div class="box-grid">
    <div class="box-col"><label>IBT Number</label><div class="val">${ibtNumber}</div></div>
    <div class="box-col"><label>Date Issued</label><div class="val">${fullDateIssued}</div></div>
    <div class="box-col"><label>In Transit Warehouse</label><div class="val">GIT &nbsp;&nbsp; Goods In Transit</div></div>
    <div class="box-col"><label>Delivery Note Number</label><div class="val">${order.physical_dnote_number || order.dispatch_number}</div></div>
  </div>

  <table>
    <thead>
      <tr>
        <th style="width:110px;">Item Code</th>
        <th>Item Description</th>
        <th style="width:110px;text-align:right;">Qty Issued</th>
        <th style="width:70px;">Units</th>
      </tr>
    </thead>
    <tbody>
      ${ibtRowsHtml}
      <tr>
        <td></td>
        <td></td>
        <td class="total-cell">${totalBags.toFixed(4)}</td>
        <td></td>
      </tr>
    </tbody>
  </table>

  <div class="sign-wrap">
    <div class="sign-row"><span>Received by</span><div class="line"></div></div>
    <div class="sign-row"><span>Date</span><div class="line">${order.branch_confirmed_at ? format(new Date(order.branch_confirmed_at), 'dd/MM/yyyy') : ''}</div></div>
    <div class="sign-row"><span>Signed</span><div class="line"></div></div>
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
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-1.5 sm:p-2.5 bg-slate-950/65 backdrop-blur-xs" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[97vh] flex flex-col overflow-hidden border border-slate-200" onClick={(e) => e.stopPropagation()}>
        {/* Top Control Bar */}
        <div className="shrink-0 bg-[#0a1829] text-white px-4 py-2 flex items-center justify-between border-b-2 border-[#f39200]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-1.5 bg-teal-500/20 rounded-lg border border-teal-400/30 text-teal-300 shrink-0">
              <FileText className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="font-extrabold text-sm leading-tight truncate">Hyperfeeds Delivery Note (D-Note)</h3>
              <p className="text-[10.5px] text-slate-300 font-mono truncate">
                {order.dispatch_number} {hfdnRef ? `· HFDN: ${hfdnRef}` : ''}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {order.dispatch_type === 'branch_transfer' && (
              <button
                onClick={handlePrintIbtNote}
                className="inline-flex items-center gap-1.5 bg-sky-600 hover:bg-sky-700 text-white px-3 py-1.5 rounded-lg text-xs font-extrabold shadow-sm transition-all active:scale-95"
                title="Print Warehouse IBT Delivery Note (matching Sage IBT format)"
              >
                <Printer className="w-3.5 h-3.5" />
                Print IBT Note
              </button>
            )}
            <button
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 bg-[#f39200] hover:bg-[#d98100] text-white px-3.5 py-1.5 rounded-lg text-xs font-extrabold shadow-sm transition-all active:scale-95"
            >
              <Printer className="w-3.5 h-3.5" />
              Print D-Note
            </button>
            <button onClick={onClose} className="p-1 text-slate-300 hover:text-white hover:bg-white/10 rounded-lg">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Visual Hyperfeeds D-Note Preview — Fits Entire 16+ Line D-Note Without Scrolling */}
        <div className="flex-1 min-h-0 p-2 sm:p-2.5 overflow-y-auto bg-slate-100/80">
          <div className="mx-auto max-w-[730px] border-2 border-[#1b3d7a] rounded-lg px-3.5 py-2.5 bg-white shadow-sm text-slate-900">
            {/* Top Badge + HFDN */}
            <div className="flex items-center justify-between mb-1">
              <div className="w-20 hidden sm:block" />
              <span className="bg-[#1b3d7a] text-white font-extrabold px-3.5 py-0.5 rounded-full text-[9.5px] tracking-widest uppercase">
                DELIVERY NOTE
              </span>
              <div className="text-[10.5px] font-extrabold text-[#1b3d7a]">
                HFDN <span className="font-mono text-slate-900 border-b border-dotted border-[#1b3d7a] px-1.5">{hfdnRef || order.dispatch_number}</span>
              </div>
            </div>

            {/* Official Hyperfeeds Logo + Red Serial Number */}
            <div className="flex flex-wrap justify-between items-center gap-2 mb-1.5">
              <div className="flex flex-col items-center">
                <div
                  className="leading-none [&>svg]:w-[172px] [&>svg]:h-[49px]"
                  dangerouslySetInnerHTML={{ __html: HYPERFEEDS_LOGO_SVG }}
                />
                <p className="text-[9.5px] font-bold italic text-[#c85a22] leading-tight">"Exceeding your expectation"</p>
              </div>
              <div className="text-right text-[10px] text-[#1b3d7a] leading-tight">
                <p className="font-black text-[11px]">HYPERFEEDS ANIMAL NUTRITION (PVT) LTD</p>
                <p>584 Margolis Road, Derbyshire, Waterfalls, Harare</p>
                <p>Tel: +263 778 882 849 / 46 / 48</p>
                <p className="text-lg font-black font-mono text-rose-600 tracking-wider leading-tight mt-0.5">{dnoteNumber}</p>
              </div>
            </div>

            {/* FROM/TO & DATE/ORDER/VAT Boxes */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-1.5 text-[10.5px]">
              <div className="border border-[#1b3d7a] rounded px-2.5 py-1.5 space-y-0.5">
                <div className="flex gap-1.5">
                  <span className="font-extrabold text-[#1b3d7a] w-11">FROM:</span>
                  <span className="flex-1 border-b border-dotted border-[#1b3d7a] font-bold">{fromName}</span>
                </div>
                <div className="flex gap-1.5">
                  <span className="font-extrabold text-[#1b3d7a] w-11">TO:</span>
                  <span className="flex-1 border-b border-dotted border-[#1b3d7a] font-bold">{toName}</span>
                </div>
                <div className="flex gap-1.5">
                  <span className="font-extrabold text-[#1b3d7a] w-11">TRUCK:</span>
                  <span className="flex-1 border-b border-dotted border-[#1b3d7a] font-semibold">
                    {order.vehicle_number || '—'} {order.driver_name ? `· ${order.driver_name}` : ''}
                  </span>
                </div>
              </div>
              <div className="border border-[#1b3d7a] rounded px-2.5 py-1.5 space-y-0.5">
                <div className="flex gap-1.5">
                  <span className="font-extrabold text-[#1b3d7a] w-12">DATE:</span>
                  <span className="flex-1 border-b border-dotted border-[#1b3d7a] font-bold font-mono">{formattedDate}</span>
                </div>
                <div className="flex gap-1.5">
                  <span className="font-extrabold text-[#1b3d7a] w-12">ORDER:</span>
                  <span className="flex-1 border-b border-dotted border-[#1b3d7a] font-mono font-bold">{order.order_number || order.dispatch_number}</span>
                </div>
                <div className="flex gap-1.5">
                  <span className="font-extrabold text-[#1b3d7a] w-12">VAT No:</span>
                  <span className="flex-1 border-b border-dotted border-[#1b3d7a] font-mono">{order.vat_number || ''}</span>
                </div>
              </div>
            </div>

            <div className="flex justify-between text-[10px] font-semibold text-[#1b3d7a] mb-1">
              <span>Please receive the following in good order and condition.</span>
              <span className="font-bold text-slate-800">{order.driver_name || ''}</span>
            </div>

            {/* QTY | DESCRIPTION | WEIGHT Table */}
            <div className="border border-[#1b3d7a] rounded overflow-hidden mb-2">
              <table className={`w-full border-collapse ${isDense ? 'text-[10.5px] leading-tight' : 'text-xs'}`}>
                <thead>
                  <tr className="bg-blue-50 text-[#1b3d7a] border-b border-[#1b3d7a] uppercase text-[9.5px] font-extrabold">
                    <th className="py-1 px-2 border-r border-[#1b3d7a] w-14 text-center">QTY</th>
                    <th className="py-1 px-2 border-r border-[#1b3d7a] text-left">DESCRIPTION</th>
                    <th className="py-1 px-2 w-22 text-right">WEIGHT</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1b3d7a]/35">
                  {normalizedItems.map((it, idx) => (
                    <tr key={it.id || idx}>
                      <td className="px-2 py-[2px] border-r border-[#1b3d7a] text-center font-extrabold text-slate-900 font-mono">
                        {it.bags.toLocaleString(undefined, { maximumFractionDigits: 3 })}
                      </td>
                      <td className="px-2 py-[2px] border-r border-[#1b3d7a] font-bold text-slate-900">
                        {it.shortLabel}
                      </td>
                      <td className="px-2 py-[2px] text-right font-mono font-semibold text-slate-700">
                        {it.kg.toLocaleString()} kg
                      </td>
                    </tr>
                  ))}
                  {extraItems.length > 0 && (
                    <>
                      <tr className="bg-slate-100">
                        <td colSpan={3} className="px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-[#1b3d7a]">
                          Additional Equipment, Vet Meds &amp; Branch Supplies
                        </td>
                      </tr>
                      {extraItems.map((ex, idx) => (
                        <tr key={ex.id || `ex-${idx}`}>
                          <td className="px-2 py-[2px] border-r border-[#1b3d7a] text-center font-extrabold text-slate-900 font-mono">
                            {Number(ex.quantity || 0).toLocaleString()}
                          </td>
                          <td className="px-2 py-[2px] border-r border-[#1b3d7a] font-bold text-slate-900">
                            × {ex.sage_code ? `${ex.sage_code} — ` : ''}{ex.name}
                          </td>
                          <td className="px-2 py-[2px] text-right font-mono font-semibold text-slate-600">
                            {ex.unit || 'units'}
                          </td>
                        </tr>
                      ))}
                    </>
                  )}
                  {Array.from({ length: Math.max(0, 6 - totalLineCount) }).map((_, idx) => (
                    <tr key={`pad-${idx}`} className="h-5">
                      <td className="border-r border-[#1b3d7a]" />
                      <td className="border-r border-[#1b3d7a]" />
                      <td />
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-blue-50 border-t-2 border-[#1b3d7a] font-extrabold text-[#1b3d7a]">
                    <td className="py-1 px-2 border-r border-[#1b3d7a] text-center font-mono">{totalBags.toLocaleString(undefined, { maximumFractionDigits: 3 })}</td>
                    <td className="py-1 px-2 border-r border-[#1b3d7a]">TOTAL BAGS ({normalizedItems.length} line{normalizedItems.length === 1 ? '' : 's'})</td>
                    <td className="py-1 px-2 text-right font-mono">{totalKg.toLocaleString()} kg</td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Authentic Hyperfeeds Sign-Off Block */}
            <div className="relative grid grid-cols-1 sm:grid-cols-2 gap-4 text-[10px] font-bold text-[#1b3d7a]">
              {isIbtDone && (
                <div className="pointer-events-none absolute right-4 -top-6 -rotate-6 rounded-md border-2 border-emerald-600 px-2.5 py-0.5 text-xs font-black tracking-widest text-emerald-600 opacity-85">
                  DONE
                </div>
              )}
              <div className="space-y-1">
                <div className="flex gap-1.5"><span>Issued by:</span><span className="flex-1 border-b border-dotted border-[#1b3d7a] text-slate-900">{issuedByName}</span></div>
                <div className="flex gap-1.5"><span>Date:</span><span className="flex-1 border-b border-dotted border-[#1b3d7a] text-slate-900 font-mono">{formattedDate}</span></div>
                <p className="pt-1 text-[10px] font-extrabold text-[#1b3d7a]">Goods received in good order and condition</p>
                <div className="flex gap-1.5"><span>Name:</span><span className="flex-1 border-b border-dotted border-[#1b3d7a]" /></div>
                <div className="flex gap-1.5"><span>Date:</span><span className="flex-1 border-b border-dotted border-[#1b3d7a] text-slate-900 font-mono">{order.branch_confirmed_at ? format(new Date(order.branch_confirmed_at), 'dd / MM / yy') : ''}</span></div>
              </div>
              <div className="flex flex-col justify-between py-0.5">
                <div className="flex gap-1.5"><span>Signature:</span><span className="flex-1 border-b border-dotted border-[#1b3d7a]" /></div>
                <div className="flex gap-1.5"><span>Signature:</span><span className="flex-1 border-b border-dotted border-[#1b3d7a]" /></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
