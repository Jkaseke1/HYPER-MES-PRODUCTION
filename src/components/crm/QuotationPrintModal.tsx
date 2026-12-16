import { FileText, MessageSquare, Printer, X } from 'lucide-react';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import jsPDF from 'jspdf';

export interface QuotationLineItem {
  formulation_id?: string | null;
  item_code: string;
  description: string;
  quantity: number;
  unit?: string;
  unit_price: number;
  discount_pct: number;
  vat_pct?: number;
  line_total: number;
}

export interface QuotationBankingDetails {
  account_name: string;
  account_number: string;
  bank: string;
  branch: string;
  swift_code: string;
  branch_code: string;
}

export const DEFAULT_BANKING_DETAILS: QuotationBankingDetails = {
  account_name: 'Hyperfeeds Animal Nutrition FCA',
  account_number: '9140000974691',
  bank: 'Stanbic',
  branch: 'Westgate',
  swift_code: 'SBICZWHXXXX',
  branch_code: '141012',
};

export interface PrintableQuotation {
  id: string;
  quote_number: string;
  customer_name: string;
  customer_phone?: string | null;
  customer_vat_number?: string | null;
  customer_bp_number?: string | null;
  ship_to?: string | null;
  account_code?: string | null;
  quote_date?: string | null;
  order_reference?: string | null;
  delivery_note_ref?: string | null;
  invoice_ref?: string | null;
  currency?: string | null;
  subtotal: number;
  tax_total?: number | null;
  discount_amount: number;
  total_amount: number;
  rep_name?: string | null;
  notes?: string | null;
  lines: QuotationLineItem[];
  banking_details?: Partial<QuotationBankingDetails> | null;
  created_at?: string | null;
}

const HYPERFEEDS_QUOTE_LOGO_SVG = `<svg viewBox="0 0 260 76" width="205" height="60" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Hyperfeeds Animal Nutrition">
  <path d="M 38 66 C 110 75, 228 69, 252 44 C 258 37, 257 29, 250 24 C 254 31, 251 39, 244 45 C 218 65, 112 71, 38 66 Z" fill="#df6a28"/>
  <ellipse cx="127" cy="36" rx="122" ry="30" fill="#101850"/>
  <path d="M 118 19 C 116 12, 113 9, 108 7 C 113 11, 115 15, 116 20 Z" fill="#df6a28"/>
  <path d="M 121 19 C 122 12, 126 8, 132 6 C 127 11, 124 15, 123 20 Z" fill="#df6a28"/>
  <text x="126" y="42" text-anchor="middle" font-family="'Arial Black', 'Helvetica Neue', Arial, sans-serif" font-weight="900" font-style="italic" font-size="31" letter-spacing="-0.8">
    <tspan fill="#ffffff">hyper</tspan><tspan fill="#df6a28">feeds</tspan>
  </text>
  <text x="127" y="57" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="8.2" letter-spacing="2.2" fill="#ffffff">ANIMAL NUTRITION</text>
</svg>`;

function fmtMoney(val: number | null | undefined): string {
  return Number(val || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtDateSlash(val?: string | null): string {
  if (!val) return format(new Date(), 'dd/MM/yyyy');
  const d = new Date(val.length === 10 ? `${val}T00:00:00` : val);
  if (!Number.isFinite(d.getTime())) return format(new Date(), 'dd/MM/yyyy');
  return format(d, 'dd/MM/yyyy');
}

function esc(val?: string | null): string {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildWhatsAppQuoteMessage(q: PrintableQuotation): string {
  const cur = q.currency || 'USD';
  const lines = (q.lines || []).map(
    (l) =>
      `• *${l.item_code || 'ITEM'}* ${l.description}: ${Number(l.quantity || 0)} × ${cur} ${fmtMoney(l.unit_price)}${
        Number(l.discount_pct || 0) > 0 ? ` (-${l.discount_pct}%)` : ''
      } = *${cur} ${fmtMoney(l.line_total)}*`
  );
  const bank = { ...DEFAULT_BANKING_DETAILS, ...(q.banking_details || {}) };
  return [
    `*HYPERFEEDS ANIMAL NUTRITION — QUOTATION*`,
    `Ref: *${q.quote_number}* · Date: ${fmtDateSlash(q.quote_date || q.created_at)}`,
    `Customer: *${q.customer_name}*${q.account_code ? ` (${q.account_code})` : ''}`,
    ``,
    ...lines,
    ``,
    `Subtotal: ${cur} ${fmtMoney(q.subtotal)}`,
    ...(Number(q.discount_amount || 0) > 0 ? [`Discount: -${cur} ${fmtMoney(q.discount_amount)}`] : []),
    `*Grand Total (${cur}): ${fmtMoney(q.total_amount)}*`,
    ``,
    `*Banking Details:*`,
    `${bank.account_name} · ${bank.bank} (${bank.branch})`,
    `Acc #: ${bank.account_number}`,
    q.rep_name ? `\nPrepared by: ${q.rep_name}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function generateQuotationPdfFile(q: PrintableQuotation): { file: File; filename: string; doc: jsPDF } {
  const cur = q.currency || 'USD';
  const dateStr = fmtDateSlash(q.quote_date || q.created_at);
  const shipTo = q.ship_to || q.customer_name;
  const accountCode = q.account_code || 'GRA0001';
  const bank: QuotationBankingDetails = { ...DEFAULT_BANKING_DETAILS, ...(q.banking_details || {}) };
  const taxTotal = Number(q.tax_total || 0);
  const subtotal = Number(q.subtotal || 0);
  const discount = Number(q.discount_amount || 0);
  const totalIncl = subtotal + taxTotal;
  const grandTotal = Number(q.total_amount || Math.max(0, totalIncl - discount));
  const lines = q.lines || [];

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = 210;
  const margin = 14;
  const contentW = pageW - margin * 2;

  // Brand Oval Header Badge (Hyperfeeds Navy + Orange)
  doc.setFillColor(223, 106, 40);
  doc.ellipse(margin + 27, 22.5, 25, 8.2, 'F');
  doc.setFillColor(16, 24, 80);
  doc.ellipse(margin + 26, 21.5, 24.5, 7.6, 'F');
  doc.setFont('helvetica', 'bolditalic');
  doc.setFontSize(13.5);
  doc.setTextColor(255, 255, 255);
  doc.text('hyper', margin + 12.5, 22.8);
  doc.setTextColor(223, 106, 40);
  doc.text('feeds', margin + 26.8, 22.8);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(5.5);
  doc.setTextColor(255, 255, 255);
  doc.text('ANIMAL NUTRITION', margin + 26, 26.3, { align: 'center' });
  doc.setFont('helvetica', 'bolditalic');
  doc.setFontSize(6.8);
  doc.setTextColor(15, 23, 42);
  doc.text('EXCEEDING YOUR EXPECTATION', margin + 26, 33.5, { align: 'center' });

  // Center Title
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(20);
  doc.setTextColor(10, 20, 110);
  doc.text('Quotation', pageW / 2, 23, { align: 'center' });

  // Right VAT / TIN
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text('VAT #', pageW - margin - 38, 19);
  doc.text('TIN #', pageW - margin - 38, 24);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text('220319760', pageW - margin, 19, { align: 'right' });
  doc.text('2000615810', pageW - margin, 24, { align: 'right' });

  // Divider line
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.35);
  doc.line(margin, 37, pageW - margin, 37);

  // Company Address
  let y = 42;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text('Hyperfeeds Animal Nutrition Pvt Ltd', margin, y);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text('584 Margolis Road, Derbyshire, Waterfalls, Harare, Zimbabwe', margin, y + 4.5);
  doc.setFont('helvetica', 'bold');
  doc.text('0775631153 / 0780047201  |  hyperfeeds@hyperfeeds.co.zw', margin, y + 9);

  // Boxed Customer Block (Aligned Left & Right)
  y = 55;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(margin, y, contentW, 20, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text('To', margin + 3.5, y + 6);
  doc.setTextColor(15, 23, 42);
  doc.text(q.customer_name || 'Customer', margin + 16, y + 6);
  if (q.customer_phone) {
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(71, 85, 105);
    doc.text(q.customer_phone, margin + 16, y + 11);
  }

  const rightColX = margin + contentW * 0.52;
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(71, 85, 105);
  doc.text('VAT #', rightColX, y + 6);
  doc.text('BP Number', rightColX, y + 11.5);
  doc.text('Ship To', rightColX, y + 17);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(15, 23, 42);
  doc.text(q.customer_vat_number || '—', rightColX + 24, y + 6);
  doc.text(q.customer_bp_number || '—', rightColX + 24, y + 11.5);
  doc.setFont('helvetica', 'bold');
  doc.text(String(shipTo || '').slice(0, 36), rightColX + 24, y + 17);

  // 5 Rounded Meta Boxes
  y = 80;
  const boxes = [
    { label: 'Account', val: accountCode },
    { label: 'Date', val: dateStr },
    { label: 'Order No', val: q.order_reference || '' },
    { label: 'Delivery Note', val: q.delivery_note_ref || '' },
    { label: 'Invoice #', val: q.invoice_ref || q.quote_number },
  ];
  const gap = 2;
  const boxW = (contentW - gap * 4) / 5;
  boxes.forEach((b, idx) => {
    const bx = margin + idx * (boxW + gap);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text(b.label, bx + boxW / 2, y, { align: 'center' });
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.4);
    doc.roundedRect(bx, y + 1.8, boxW, 7, 1.5, 1.5, 'S');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    doc.text(String(b.val || '').slice(0, 18), bx + boxW / 2, y + 6.5, { align: 'center' });
  });

  // Items Table
  y = 95;
  const colX = {
    code: margin,
    desc: margin + 24,
    qty: margin + 106,
    unit: margin + 118,
    price: margin + 141,
    disc: margin + 153,
    vat: margin + 163,
    total: pageW - margin,
  };
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(15, 23, 42);
  doc.text('Item Code', colX.code, y);
  doc.text('Item Description', colX.desc, y);
  doc.text('Quantity', colX.qty, y, { align: 'right' });
  doc.text('Unit', colX.unit, y, { align: 'center' });
  doc.text('Price (Incl.)', colX.price, y, { align: 'right' });
  doc.text('Disc', colX.disc, y, { align: 'right' });
  doc.text('VAT', colX.vat, y, { align: 'right' });
  doc.text('Total (Incl)', colX.total, y, { align: 'right' });

  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.45);
  doc.line(margin, y + 1.8, pageW - margin, y + 1.8);

  y += 6.5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  for (const l of lines) {
    if (y > 220) {
      doc.addPage();
      y = 20;
    }
    doc.text(String(l.item_code || '').slice(0, 12), colX.code, y);
    doc.text(String(l.description || '').slice(0, 42), colX.desc, y);
    doc.text(fmtMoney(l.quantity), colX.qty, y, { align: 'right' });
    doc.text(String(l.unit || ''), colX.unit, y, { align: 'center' });
    doc.text(fmtMoney(l.unit_price), colX.price, y, { align: 'right' });
    doc.text(Number(l.discount_pct || 0) > 0 ? `${l.discount_pct}%` : '', colX.disc, y, { align: 'right' });
    doc.text(Number(l.vat_pct || 0) > 0 ? `${l.vat_pct}%` : '', colX.vat, y, { align: 'right' });
    doc.setFont('helvetica', 'bold');
    doc.text(fmtMoney(l.line_total), colX.total, y, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.setDrawColor(241, 245, 249);
    doc.setLineWidth(0.2);
    doc.line(margin, y + 2, pageW - margin, y + 2);
    y += 6.2;
  }

  if (q.notes) {
    y += 3;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text('Notes:', margin, y);
    doc.setFont('helvetica', 'normal');
    doc.text(String(q.notes).slice(0, 110), margin + 12, y);
  }

  // Bottom Section: Received/Sign + Banking (Left) & Totals (Right)
  const bottomY = Math.max(y + 14, 222);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.3);
  doc.line(margin, bottomY - 4, pageW - margin, bottomY - 4);

  // Left: Sign-off lines
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(15, 23, 42);
  ['Received by', 'Date', 'Signed'].forEach((lbl, idx) => {
    const sy = bottomY + idx * 6.5;
    doc.text(lbl, margin, sy);
    doc.setDrawColor(100, 116, 139);
    doc.line(margin + 22, sy + 0.5, margin + 75, sy + 0.5);
  });

  // Left: Banking Details
  const bankY = bottomY + 23;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('Banking Details:', margin, bankY);
  const bankRows: Array<[string, string]> = [
    ['Account Name:', bank.account_name],
    ['Account #:', bank.account_number],
    ['Bank:', bank.bank],
    ['Branch:', bank.branch],
    ['Swift Code:', bank.swift_code],
    ['Branch Code:', bank.branch_code],
  ];
  doc.setFontSize(8);
  bankRows.forEach(([k, v], idx) => {
    const by = bankY + 5 + idx * 4.5;
    doc.setFont('helvetica', 'bold');
    doc.text(k, margin, by);
    doc.setFont('helvetica', 'normal');
    doc.text(String(v || ''), margin + 26, by);
  });

  // Right: Totals
  const totX = margin + contentW * 0.58;
  const totRows: Array<{ label: string; val: string; bold?: boolean; grand?: boolean }> = [
    { label: `Subtotal (${cur})`, val: fmtMoney(subtotal) },
    { label: 'Tax Total', val: fmtMoney(taxTotal) },
    { label: `Total (Incl) (${cur})`, val: fmtMoney(totalIncl), bold: true },
    { label: 'Discount', val: fmtMoney(discount) },
    { label: `Grand Total (${cur})`, val: fmtMoney(grandTotal), bold: true, grand: true },
  ];
  totRows.forEach((tr, idx) => {
    const ty = bottomY + 14 + idx * 7;
    if (tr.grand) {
      doc.setDrawColor(15, 23, 42);
      doc.setLineWidth(0.5);
      doc.line(totX, ty - 4.5, pageW - margin, ty - 4.5);
      doc.line(totX, ty + 2, pageW - margin, ty + 2);
    }
    doc.setFont('helvetica', tr.bold ? 'bold' : 'normal');
    doc.setFontSize(tr.grand ? 10 : 8.8);
    doc.text(tr.label, totX, ty);
    doc.text(tr.val, pageW - margin, ty, { align: 'right' });
  });

  const safeQuoteNo = String(q.quote_number || 'Quotation').replace(/[^A-Za-z0-9_-]/g, '_');
  const filename = `Hyperfeeds-Quotation-${safeQuoteNo}.pdf`;
  const pdfBlob = doc.output('blob');
  const file = new File([pdfBlob], filename, { type: 'application/pdf' });
  return { file, filename, doc };
}

export async function shareQuotationPdfOnWhatsApp(q: PrintableQuotation): Promise<void> {
  const { file, filename, doc } = generateQuotationPdfFile(q);
  const shortNote = `Good day ${q.customer_name}, please find attached your official Hyperfeeds Quotation ${q.quote_number}.`;

  // 1. Mobile & native share-sheet browsers: share the actual PDF file directly into WhatsApp!
  try {
    const nav = navigator as any;
    if (typeof nav.share === 'function' && typeof nav.canShare === 'function' && nav.canShare({ files: [file] })) {
      await nav.share({
        title: `Hyperfeeds Quotation ${q.quote_number}`,
        text: shortNote,
        files: [file],
      });
      return;
    }
  } catch (err: any) {
    if (err?.name === 'AbortError') return;
  }

  // 2. Desktop browsers: download the real PDF immediately & open the customer's WhatsApp chat ready to drop/attach
  doc.save(filename);
  const rawPhone = (q.customer_phone || '').replace(/[^\d]/g, '');
  const intl = rawPhone.startsWith('0')
    ? `263${rawPhone.slice(1)}`
    : rawPhone.startsWith('263')
      ? rawPhone
      : rawPhone;
  const url = intl
    ? `https://wa.me/${intl}?text=${encodeURIComponent(shortNote)}`
    : `https://wa.me/?text=${encodeURIComponent(shortNote)}`;
  window.open(url, '_blank', 'noopener');
  toast.success(`PDF saved (${filename}) — attach it in the WhatsApp chat that opened!`);
}

interface Props {
  quotation: PrintableQuotation | null;
  open: boolean;
  onClose: () => void;
}

export default function QuotationPrintModal({ quotation, open, onClose }: Props) {
  if (!open || !quotation) return null;

  const cur = quotation.currency || 'USD';
  const dateStr = fmtDateSlash(quotation.quote_date || quotation.created_at);
  const shipTo = quotation.ship_to || quotation.customer_name;
  const accountCode = quotation.account_code || 'GRA0001';
  const bank: QuotationBankingDetails = {
    ...DEFAULT_BANKING_DETAILS,
    ...(quotation.banking_details || {}),
  };
  const taxTotal = Number(quotation.tax_total || 0);
  const subtotal = Number(quotation.subtotal || 0);
  const discount = Number(quotation.discount_amount || 0);
  const totalIncl = subtotal + taxTotal;
  const grandTotal = Number(quotation.total_amount || Math.max(0, totalIncl - discount));
  const lines = quotation.lines || [];
  const isDense = lines.length > 14;

  const handleWhatsApp = () => {
    void shareQuotationPdfOnWhatsApp(quotation);
  };

  const handlePrint = () => {
    const rowPad = lines.length > 15 ? '3px 4px' : '5px 4px';
    const fontPx = lines.length > 15 ? '10.5px' : '11.5px';
    const rowsHtml = lines
      .map((l) => {
        const discStr = Number(l.discount_pct || 0) > 0 ? `${Number(l.discount_pct).toFixed(1)}%` : '';
        const vatStr = Number(l.vat_pct || 0) > 0 ? `${Number(l.vat_pct).toFixed(0)}%` : '';
        return `
          <tr>
            <td style="padding:${rowPad};">${esc(l.item_code)}</td>
            <td style="padding:${rowPad};">${esc(l.description)}</td>
            <td style="padding:${rowPad};text-align:right;">${fmtMoney(l.quantity)}</td>
            <td style="padding:${rowPad};text-align:center;">${esc(l.unit || '')}</td>
            <td style="padding:${rowPad};text-align:right;">${fmtMoney(l.unit_price)}</td>
            <td style="padding:${rowPad};text-align:right;">${discStr}</td>
            <td style="padding:${rowPad};text-align:right;">${vatStr}</td>
            <td style="padding:${rowPad};text-align:right;">${fmtMoney(l.line_total)}</td>
          </tr>`;
      })
      .join('');

    const html = `<!doctype html>
<html>
<head>
  <title>Quotation ${esc(quotation.quote_number)}</title>
  <style>
    @page { size: A4 portrait; margin: 0; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body {
      font-family: Arial, Helvetica, sans-serif;
      color: #000000;
      margin: 0;
      padding: 12mm 14mm;
      font-size: ${fontPx};
      min-height: 297mm;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }
    .top-header { display: grid; grid-template-columns: 230px 1fr 220px; align-items: start; gap: 10px; }
    .logo-col { display: flex; flex-direction: column; align-items: center; width: 215px; }
    .exceeding { font-size: 11px; font-weight: 900; font-style: italic; letter-spacing: 0.02em; margin-top: 2px; color: #000; }
    .doc-title { font-size: 26px; font-weight: 800; color: #0a146e; padding-top: 2px; }
    .tax-ids { font-size: 11.5px; padding-top: 24px; line-height: 1.45; }
    .tax-row { display: flex; justify-content: space-between; max-width: 195px; }
    .co-block { margin-top: 10px; font-size: 11.5px; line-height: 1.42; }
    .co-bold { font-weight: 700; }
    .co-email { color: #0000ee; text-decoration: underline; font-weight: 700; }
    .cust-to { margin-top: 14px; display: flex; gap: 22px; font-size: 12px; line-height: 1.45; }
    .cust-meta { margin-top: 22px; font-size: 11.5px; line-height: 1.75; }
    .cust-meta-row { display: flex; gap: 14px; }
    .cust-meta-lbl { font-weight: 700; min-width: 82px; }
    .boxes-grid { margin-top: 10px; display: grid; grid-template-columns: 1fr 1fr 1.35fr 1.15fr 1.15fr; gap: 5px; }
    .box-col { text-align: center; }
    .box-lbl { font-size: 11.5px; font-weight: 700; margin-bottom: 3px; }
    .box-val { border: 1.6px solid #000; border-radius: 6px; height: 26px; display: flex; align-items: center; justify-content: center; font-size: 11.5px; padding: 0 6px; overflow: hidden; white-space: nowrap; }
    table.items { width: 100%; border-collapse: collapse; margin-top: 4px; font-size: ${fontPx}; }
    table.items th { font-weight: 400; text-decoration: underline; padding: 4px 4px 6px; text-align: left; font-size: 11px; }
    table.items th.num { text-align: right; }
    table.items th.ctr { text-align: center; }
    .bottom-section { margin-top: 24px; display: grid; grid-template-columns: 1.15fr 0.85fr; gap: 24px; align-items: end; page-break-inside: avoid; }
    .sig-lines { font-size: 11.5px; margin-bottom: 10px; }
    .sig-row { display: flex; align-items: baseline; gap: 10px; margin-bottom: 12px; }
    .sig-lbl { min-width: 78px; }
    .sig-dots { flex: 1; max-width: 195px; border-bottom: 1px dotted #000; height: 14px; }
    .bank-title { font-weight: 700; text-decoration: underline; font-size: 12px; margin-bottom: 5px; }
    .bank-grid { display: grid; grid-template-columns: 105px 1fr; row-gap: 4px; font-size: 11.5px; font-weight: 700; }
    .totals-box { font-size: 12px; line-height: 1.65; }
    .tot-row { display: flex; justify-content: space-between; padding: 1px 0; }
    .tot-bold { font-weight: 700; }
    .tot-grand { border-top: 1.5px solid #000; margin-top: 3px; padding-top: 4px; font-weight: 800; font-size: 12.5px; }
  </style>
</head>
<body>
  <div>
    <div class="top-header">
      <div class="logo-col">
        ${HYPERFEEDS_QUOTE_LOGO_SVG}
        <div class="exceeding">EXCEEDING YOUR EXPECTATION</div>
      </div>
      <div class="doc-title">Quotation</div>
      <div class="tax-ids">
        <div class="tax-row"><span>VAT #</span><span>220319760</span></div>
        <div class="tax-row"><span>TIN #</span><span>2000615810</span></div>
      </div>
    </div>

    <div class="co-block">
      <div class="co-bold">Hyperfeeds Animal Nutrition Pvt Ltd</div>
      <div>584 Margolis Road,</div>
      <div>Derbyshire, Waterfalls</div>
      <div>Harare, Zimbabwe</div>
      <div class="co-bold">0775631153 / 0780047201</div>
      <div class="co-email">hyperfeeds@hyperfeeds.co.zw</div>
    </div>

    <div class="cust-to">
      <div style="font-weight:700;">To</div>
      <div>
        <div style="font-weight:700;">${esc(quotation.customer_name)}</div>
        ${quotation.customer_phone ? `<div>${esc(quotation.customer_phone)}</div>` : ''}
      </div>
    </div>

    <div class="cust-meta">
      <div class="cust-meta-row"><span class="cust-meta-lbl">VAT #</span><span>${esc(quotation.customer_vat_number || '')}</span></div>
      <div class="cust-meta-row"><span class="cust-meta-lbl">BP Number</span><span>${esc(quotation.customer_bp_number || '')}</span></div>
      <div class="cust-meta-row"><span class="cust-meta-lbl">Ship To</span><span>${esc(shipTo)}</span></div>
    </div>

    <div class="boxes-grid">
      <div class="box-col"><div class="box-lbl">Account</div><div class="box-val">${esc(accountCode)}</div></div>
      <div class="box-col"><div class="box-lbl">Date</div><div class="box-val">${esc(dateStr)}</div></div>
      <div class="box-col"><div class="box-lbl">Order No</div><div class="box-val">${esc(quotation.order_reference || '')}</div></div>
      <div class="box-col"><div class="box-lbl">Delivery Note</div><div class="box-val">${esc(quotation.delivery_note_ref || '')}</div></div>
      <div class="box-col"><div class="box-lbl">Invoice #</div><div class="box-val">${esc(quotation.invoice_ref || quotation.quote_number)}</div></div>
    </div>

    <table class="items">
      <thead>
        <tr>
          <th style="width:13%;">Item Code</th>
          <th style="width:37%;">Item Description</th>
          <th class="num" style="width:11%;">Quantity</th>
          <th class="ctr" style="width:7%;">Unit</th>
          <th class="num" style="width:11%;">Price (Incl.)</th>
          <th class="num" style="width:6%;">Disc</th>
          <th class="num" style="width:5%;">VAT</th>
          <th class="num" style="width:10%;">Total (Incl)</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>
    ${quotation.notes ? `<div style="margin-top:10px;font-size:11px;color:#334155;"><strong>Notes:</strong> ${esc(quotation.notes)}</div>` : ''}
  </div>

  <div class="bottom-section">
    <div>
      <div class="sig-lines">
        <div class="sig-row"><span class="sig-lbl">Received by</span><span class="sig-dots"></span></div>
        <div class="sig-row"><span class="sig-lbl">Date</span><span class="sig-dots"></span></div>
        <div class="sig-row"><span class="sig-lbl">Signed</span><span class="sig-dots"></span></div>
      </div>
      <div class="bank-title">Banking Details:</div>
      <div class="bank-grid">
        <span>Account Name:</span><span>${esc(bank.account_name)}</span>
        <span>Account #:</span><span>${esc(bank.account_number)}</span>
        <span>Bank:</span><span>${esc(bank.bank)}</span>
        <span>Branch:</span><span>${esc(bank.branch)}</span>
        <span>Swift Code:</span><span>${esc(bank.swift_code)}</span>
        <span>Branch Code:</span><span>${esc(bank.branch_code)}</span>
      </div>
    </div>

    <div class="totals-box">
      <div class="tot-row" style="margin-bottom:12px;"><span>Subtotal (${esc(cur)})</span><span>${fmtMoney(subtotal)}</span></div>
      <div class="tot-row"><span>Tax Total</span><span>${fmtMoney(taxTotal)}</span></div>
      <div class="tot-row tot-bold"><span>Total (Incl) (${esc(cur)})</span><span>${fmtMoney(totalIncl)}</span></div>
      <div class="tot-row"><span>Discount</span><span>${fmtMoney(discount)}</span></div>
      <div class="tot-row tot-grand"><span>Grand Total (${esc(cur)})</span><span>${fmtMoney(grandTotal)}</span></div>
    </div>
  </div>
</body>
</html>`;

    const existing = document.getElementById('hyperfeeds-quotation-print-frame');
    if (existing) existing.remove();
    const iframe = document.createElement('iframe');
    iframe.id = 'hyperfeeds-quotation-print-frame';
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);
    const doc = iframe.contentWindow?.document;
    if (!doc || !iframe.contentWindow) {
      toast.error('Could not open print preview');
      return;
    }
    doc.open();
    doc.write(html);
    doc.close();
    setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    }, 220);
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-2 sm:p-3 bg-slate-950/65 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl w-full max-w-4xl max-h-[96vh] flex flex-col overflow-hidden border border-slate-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Action Bar */}
        <div className="shrink-0 bg-[#0a1829] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 border-b-2 border-[#f39200]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-1.5 bg-teal-500/20 rounded-lg border border-teal-400/30 text-teal-300 shrink-0">
              <FileText className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="font-extrabold text-sm leading-tight truncate">
                Official Hyperfeeds Quotation · {quotation.quote_number}
              </h3>
              <p className="text-[10.5px] text-slate-300 truncate">
                {quotation.customer_name} · {cur} {fmtMoney(grandTotal)}
                {quotation.rep_name ? ` · Prepared by ${quotation.rep_name}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleWhatsApp}
              className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded-lg text-xs font-extrabold shadow-sm transition-all"
              title="Share formatted quotation on WhatsApp"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              WhatsApp
            </button>
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 bg-[#f39200] hover:bg-[#d98100] text-white px-3.5 py-1.5 rounded-lg text-xs font-extrabold shadow-sm transition-all"
            >
              <Printer className="w-3.5 h-3.5" />
              Print / Save PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-300 hover:text-white hover:bg-white/10 rounded-lg"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Visual Sheet Preview Matching Uploaded Official Hyperfeeds Quotation */}
        <div className="flex-1 min-h-0 overflow-y-auto bg-slate-100/80 p-3 sm:p-4">
          <div className="mx-auto max-w-[780px] bg-white shadow-md border border-slate-200 px-6 py-5 text-black">
            {/* Top Logo + Quotation Title + VAT/TIN */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center pb-2 border-b border-slate-200">
              <div className="sm:col-span-4 flex flex-col items-center sm:items-start">
                <div className="flex flex-col items-center">
                  <div
                    className="leading-none [&>svg]:w-[175px] [&>svg]:h-[50px]"
                    dangerouslySetInnerHTML={{ __html: HYPERFEEDS_QUOTE_LOGO_SVG }}
                  />
                  <p className="text-[9.5px] font-black italic tracking-wide text-black mt-0.5">
                    EXCEEDING YOUR EXPECTATION
                  </p>
                </div>
              </div>
              <div className="sm:col-span-4 text-center">
                <h1 className="text-2xl font-extrabold text-[#0a146e] tracking-tight">Quotation</h1>
              </div>
              <div className="sm:col-span-4 text-xs space-y-0.5">
                <div className="flex justify-between max-w-[180px] sm:ml-auto">
                  <span className="text-slate-600 font-semibold">VAT #</span>
                  <span className="font-mono font-bold">220319760</span>
                </div>
                <div className="flex justify-between max-w-[180px] sm:ml-auto">
                  <span className="text-slate-600 font-semibold">TIN #</span>
                  <span className="font-mono font-bold">2000615810</span>
                </div>
              </div>
            </div>

            {/* Company Details */}
            <div className="mt-2.5 text-xs leading-snug space-y-0.5">
              <p className="font-bold">Hyperfeeds Animal Nutrition Pvt Ltd</p>
              <p>584 Margolis Road, Derbyshire, Waterfalls, Harare, Zimbabwe</p>
              <p className="font-bold">
                0775631153 / 0780047201 <span className="mx-1.5 text-slate-400">·</span>{' '}
                <span className="text-blue-700 underline">hyperfeeds@hyperfeeds.co.zw</span>
              </p>
            </div>

            {/* Customer Block — Left (To) & Right (VAT / BP / Ship To) aligned on exact same baseline */}
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-12 gap-4 items-start rounded-lg border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-xs">
              <div className="sm:col-span-6 flex items-start gap-4">
                <span className="font-bold text-slate-600 w-10 shrink-0">To</span>
                <div className="min-w-0">
                  <p className="font-extrabold text-slate-900">{quotation.customer_name}</p>
                  {quotation.customer_phone && <p className="font-mono text-[11px] text-slate-600 mt-0.5">{quotation.customer_phone}</p>}
                </div>
              </div>

              <div className="sm:col-span-6 space-y-1 text-xs">
                <div className="grid grid-cols-[84px_1fr] gap-2">
                  <span className="font-bold text-slate-600">VAT #</span>
                  <span className="font-mono">{quotation.customer_vat_number || '—'}</span>
                </div>
                <div className="grid grid-cols-[84px_1fr] gap-2">
                  <span className="font-bold text-slate-600">BP Number</span>
                  <span className="font-mono">{quotation.customer_bp_number || '—'}</span>
                </div>
                <div className="grid grid-cols-[84px_1fr] gap-2">
                  <span className="font-bold text-slate-600">Ship To</span>
                  <span className="font-semibold text-slate-900">{shipTo}</span>
                </div>
              </div>
            </div>

            {/* 5 Rounded Meta Boxes */}
            <div className="mt-3 grid grid-cols-2 sm:grid-cols-5 gap-1.5 text-center text-[11px]">
              <div>
                <div className="font-bold mb-0.5">Account</div>
                <div className="border-[1.5px] border-black rounded-md h-6 flex items-center justify-center px-2 font-mono">
                  {accountCode}
                </div>
              </div>
              <div>
                <div className="font-bold mb-0.5">Date</div>
                <div className="border-[1.5px] border-black rounded-md h-6 flex items-center justify-center px-2 font-mono">
                  {dateStr}
                </div>
              </div>
              <div>
                <div className="font-bold mb-0.5">Order No</div>
                <div className="border-[1.5px] border-black rounded-md h-6 flex items-center justify-center px-2 font-mono truncate">
                  {quotation.order_reference || ''}
                </div>
              </div>
              <div>
                <div className="font-bold mb-0.5">Delivery Note</div>
                <div className="border-[1.5px] border-black rounded-md h-6 flex items-center justify-center px-2 font-mono truncate">
                  {quotation.delivery_note_ref || ''}
                </div>
              </div>
              <div className="col-span-2 sm:col-span-1">
                <div className="font-bold mb-0.5">Invoice #</div>
                <div className="border-[1.5px] border-black rounded-md h-6 flex items-center justify-center px-2 font-mono truncate">
                  {quotation.invoice_ref || quotation.quote_number}
                </div>
              </div>
            </div>

            {/* Items Table */}
            <div className="mt-3 overflow-x-auto">
              <table className={`w-full table-fixed border-collapse ${isDense ? 'text-[11px]' : 'text-xs'}`}>
                <colgroup>
                  <col style={{ width: '13%' }} />
                  <col style={{ width: '33%' }} />
                  <col style={{ width: '12%' }} />
                  <col style={{ width: '7%' }} />
                  <col style={{ width: '12%' }} />
                  <col style={{ width: '6%' }} />
                  <col style={{ width: '5%' }} />
                  <col style={{ width: '12%' }} />
                </colgroup>
                <thead>
                  <tr className="border-b border-black">
                    <th className="py-1.5 pr-2 text-left font-bold">Item Code</th>
                    <th className="py-1.5 px-2 text-left font-bold">Item Description</th>
                    <th className="py-1.5 px-2 text-right font-bold">Quantity</th>
                    <th className="py-1.5 px-1 text-center font-bold">Unit</th>
                    <th className="py-1.5 px-2 text-right font-bold">Price (Incl.)</th>
                    <th className="py-1.5 px-1 text-right font-bold">Disc</th>
                    <th className="py-1.5 px-1 text-right font-bold">VAT</th>
                    <th className="py-1.5 pl-2 text-right font-bold">Total (Incl)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lines.map((l, idx) => (
                    <tr key={`${l.item_code}-${idx}`} className="hover:bg-slate-50/70">
                      <td className="py-1.5 pr-2 font-mono font-semibold truncate">{l.item_code}</td>
                      <td className="py-1.5 px-2">{l.description}</td>
                      <td className="py-1.5 px-2 text-right font-mono tabular-nums">{fmtMoney(l.quantity)}</td>
                      <td className="py-1.5 px-1 text-center text-[10.5px] text-slate-600">{l.unit || ''}</td>
                      <td className="py-1.5 px-2 text-right font-mono tabular-nums">{fmtMoney(l.unit_price)}</td>
                      <td className="py-1.5 px-1 text-right font-mono tabular-nums">
                        {Number(l.discount_pct || 0) > 0 ? `${l.discount_pct}%` : ''}
                      </td>
                      <td className="py-1.5 px-1 text-right font-mono tabular-nums">
                        {Number(l.vat_pct || 0) > 0 ? `${l.vat_pct}%` : ''}
                      </td>
                      <td className="py-1.5 pl-2 text-right font-mono font-semibold tabular-nums">{fmtMoney(l.line_total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {quotation.notes && (
              <p className="mt-2 text-[11px] text-slate-600">
                <strong>Notes:</strong> {quotation.notes}
              </p>
            )}

            {/* Bottom Banking Details & Totals */}
            <div className="mt-5 pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-12 gap-6 items-end text-xs">
              <div className="sm:col-span-7 space-y-2">
                <div className="space-y-1.5 text-[11px] max-w-[270px]">
                  <div className="flex items-baseline gap-2">
                    <span className="w-20">Received by</span>
                    <span className="flex-1 border-b border-dotted border-black h-3.5" />
                  </div>
                  <div className="flex items-baseline gap-2">
                    <span className="w-20">Date</span>
                    <span className="flex-1 border-b border-dotted border-black h-3.5" />
                  </div>
                  <div className="flex items-baseline gap-2">
                    <span className="w-20">Signed</span>
                    <span className="flex-1 border-b border-dotted border-black h-3.5" />
                  </div>
                </div>

                <div className="pt-1">
                  <p className="font-bold underline mb-1">Banking Details:</p>
                  <div className="grid grid-cols-[100px_1fr] gap-y-0.5 text-[11px] font-bold">
                    <span>Account Name:</span>
                    <span>{bank.account_name}</span>
                    <span>Account #:</span>
                    <span className="font-mono">{bank.account_number}</span>
                    <span>Bank:</span>
                    <span>{bank.bank}</span>
                    <span>Branch:</span>
                    <span>{bank.branch}</span>
                    <span>Swift Code:</span>
                    <span className="font-mono">{bank.swift_code}</span>
                    <span>Branch Code:</span>
                    <span className="font-mono">{bank.branch_code}</span>
                  </div>
                </div>
              </div>

              <div className="sm:col-span-5 space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-700">Subtotal ({cur})</span>
                  <span className="font-mono tabular-nums">{fmtMoney(subtotal)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-700">Tax Total</span>
                  <span className="font-mono tabular-nums">{fmtMoney(taxTotal)}</span>
                </div>
                <div className="flex justify-between font-bold">
                  <span>Total (Incl) ({cur})</span>
                  <span className="font-mono tabular-nums">{fmtMoney(totalIncl)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-700">Discount</span>
                  <span className="font-mono tabular-nums">{fmtMoney(discount)}</span>
                </div>
                <div className="flex justify-between border-t-[1.5px] border-b-2 border-black py-1.5 font-extrabold text-[13px]">
                  <span>Grand Total ({cur})</span>
                  <span className="font-mono tabular-nums">{fmtMoney(grandTotal)}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
