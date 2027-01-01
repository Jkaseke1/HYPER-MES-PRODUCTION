import { useEffect } from 'react';
import { FileText, MessageSquare, Printer, X } from 'lucide-react';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import jsPDF from 'jspdf';
import { ensurePackSizeInDescription } from '../../lib/finishedGoodDescription';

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
  is_custom?: boolean;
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
  account_name: 'Hyperfeeds Animal Nutrition (USD)',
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
  valid_until?: string | null;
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

// High-precision Hyperfeeds Animal Nutrition oval logo matching Sage 200 Evolution Fiscal Tax Invoice
const HYPERFEEDS_SAGE_LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 128" width="235" height="72" role="img" aria-label="Hyperfeeds Animal Nutrition">
  <defs>
    <linearGradient id="hfNavy" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#191b58"/>
      <stop offset="55%" stop-color="#0f1142"/>
      <stop offset="100%" stop-color="#08092b"/>
    </linearGradient>
    <linearGradient id="hfOrangeSwoop" x1="0%" y1="50%" x2="100%" y2="20%">
      <stop offset="0%" stop-color="#f59e0b"/>
      <stop offset="50%" stop-color="#ea671f"/>
      <stop offset="100%" stop-color="#d94e14"/>
    </linearGradient>
  </defs>
  <!-- Outer Orange Crescent Swoop (bottom & right edge) -->
  <ellipse cx="215" cy="67" rx="200" ry="54" fill="url(#hfOrangeSwoop)" />
  <!-- Main Deep Navy Oval -->
  <ellipse cx="204" cy="61" rx="196" ry="52" fill="url(#hfNavy)" />
  <!-- Dual Wheat Stalks Emerging Above 'f' -->
  <g transform="translate(198, 17)" stroke-linecap="round">
    <path d="M 4 24 C -2 14 -8 6 -17 -2" fill="none" stroke="#f59e0b" stroke-width="2.2"/>
    <ellipse cx="-12" cy="1" rx="4.5" ry="2" transform="rotate(-38 -12 1)" fill="#f59e0b"/>
    <ellipse cx="-7" cy="7" rx="4.2" ry="1.9" transform="rotate(-35 -7 7)" fill="#f59e0b"/>
    <ellipse cx="-2" cy="13" rx="3.8" ry="1.7" transform="rotate(-30 -2 13)" fill="#f59e0b"/>
    <path d="M 7 24 C 10 13 15 4 23 -4" fill="none" stroke="#f59e0b" stroke-width="2.2"/>
    <ellipse cx="18" cy="-1" rx="4.5" ry="2" transform="rotate(35 18 -1)" fill="#f59e0b"/>
    <ellipse cx="14" cy="6" rx="4.2" ry="1.9" transform="rotate(32 14 6)" fill="#f59e0b"/>
    <ellipse cx="10" cy="13" rx="3.8" ry="1.7" transform="rotate(28 10 13)" fill="#f59e0b"/>
  </g>
  <!-- Wordmark: hyper (white) + feeds (orange) -->
  <text x="202" y="75" text-anchor="middle" font-family="'Arial Black', 'Helvetica Neue', Arial, sans-serif" font-weight="900" font-style="italic" font-size="52" letter-spacing="-1.5">
    <tspan fill="#ffffff">hyper</tspan><tspan fill="#ef6d22">feeds</tspan>
  </text>
  <!-- ANIMAL NUTRITION Subtitle -->
  <text x="204" y="99" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="13.5" letter-spacing="3.5" fill="#ffffff">ANIMAL NUTRITION</text>
</svg>`;

function fmtMoney(val: number | null | undefined): string {
  return Number(val || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtQty(val: number | null | undefined): string {
  const n = Number(val || 0);
  if (!Number.isFinite(n)) return '0';
  return n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 3 });
}

function fmtDateSlash(val?: string | null): string {
  if (!val) return format(new Date(), 'dd/MM/yyyy');
  const d = new Date(val.length === 10 ? `${val}T00:00:00` : val);
  if (!Number.isFinite(d.getTime())) return format(new Date(), 'dd/MM/yyyy');
  return format(d, 'dd/MM/yyyy');
}

function fmtDateTimeSlash(quoteDate?: string | null, createdAt?: string | null): string {
  const datePart = fmtDateSlash(quoteDate || createdAt);
  if (createdAt && createdAt.length > 10) {
    const dt = new Date(createdAt);
    if (Number.isFinite(dt.getTime())) {
      return `${datePart} ${format(dt, 'HH:mm')}`;
    }
  }
  return datePart;
}

function esc(val?: string | null): string {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getSageLogoUrl(): string {
  const base = (import.meta as any).env?.BASE_URL || './';
  const resolvedBase = base.endsWith('/') ? base : `${base}/`;
  if (typeof window !== 'undefined') {
    return new URL(`${resolvedBase}hyperfeeds-sage-logo.png`, window.location.href).href;
  }
  return `${resolvedBase}hyperfeeds-sage-logo.png`;
}

// Load the exact real Hyperfeeds Sage logo PNG as a Data URL for jsPDF embedding
async function loadSageLogoDataUrl(): Promise<string | null> {
  try {
    const res = await fetch(getSageLogoUrl());
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export function buildWhatsAppQuoteMessage(q: PrintableQuotation): string {
  return `Good day ${q.customer_name}, please find attached your official Hyperfeeds Quotation ${q.quote_number}.`;
}

export function normalizeQuotationCurrency(currency?: string | null): 'USD' | 'ZWG' {
  const upper = String(currency || 'USD').trim().toUpperCase();
  if (upper === 'ZWG' || upper === 'ZIG') return 'ZWG';
  return 'USD';
}

function buildQuotationTerms(q: PrintableQuotation): string[] {
  const cur = normalizeQuotationCurrency(q.currency);
  const validDateStr = q.valid_until ? fmtDateSlash(q.valid_until) : '';
  const validityLine = validDateStr
    ? `1. Validity: This quotation is valid until ${validDateStr} (7 days from date of issue) and is subject to stock availability.`
    : '1. Validity: This quotation is valid for 7 days from date of issue and is subject to stock availability.';
  const currencyLine =
    cur === 'ZWG'
      ? '2. Currency & Payment: Payable in ZWG (Zimbabwe Gold) at the prevailing bank rate on date of payment. Goods released upon confirmation of cleared funds.'
      : '2. Currency & Payment: Payable strictly in USD only (cash or FCA USD transfer). Goods released strictly upon confirmation of payment or approved credit terms.';
  return [
    validityLine,
    currencyLine,
    '3. Pricing & Delivery: Prices are subject to change without prior notice after expiry. Collection ex-Derbyshire Harare unless delivery is specified. E&OE.',
    '4. NOT A TAX INVOICE: This document is a price quotation only and is NOT a Tax Invoice, Receipt, or Delivery Note. Only an official fiscalised Sage Tax Invoice confirms sale or authorises goods collection.',
  ];
}

function fmtLinePrice(unitPrice: number | null | undefined, discountPct?: number | null): string {
  const p = Number(unitPrice || 0);
  if (p <= 0 && !Number(discountPct || 0)) return 'POA';
  return fmtMoney(p);
}

function fmtLineTotal(lineTotal: number | null | undefined, unitPrice: number | null | undefined, discountPct?: number | null): string {
  if (Number(unitPrice || 0) <= 0 && !Number(discountPct || 0)) return 'POA';
  return fmtMoney(lineTotal);
}

export async function generateQuotationPdfFile(q: PrintableQuotation): Promise<{ file: File; filename: string; doc: jsPDF }> {
  const cur = normalizeQuotationCurrency(q.currency);
  const dateStr = fmtDateTimeSlash(q.quote_date, q.created_at);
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
  const pageH = 297;
  const margin = 12;
  const contentW = pageW - margin * 2;

  // 0. Diagonal anti-tamper watermark (prevents passing off a Quotation as a Tax Invoice)
  doc.saveGraphicsState();
  try {
    const gState = (doc as any).GState ? new (doc as any).GState({ opacity: 0.08 }) : null;
    if (gState) (doc as any).setGState(gState);
  } catch { /* fallback to light grey */ }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(34);
  doc.setTextColor(185, 28, 28);
  doc.text('QUOTATION — NOT AN INVOICE', pageW / 2, pageH / 2 + 12, { align: 'center', angle: 32 });
  doc.restoreGraphicsState();

  // 0b. Top non-invoice warning banner
  doc.setFillColor(185, 28, 28);
  doc.rect(margin, 4.5, contentW, 5.2, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.8);
  doc.setTextColor(255, 255, 255);
  doc.text(
    'OFFICIAL QUOTATION ONLY — NOT A TAX INVOICE  •  NOT VALID FOR GOODS COLLECTION  •  SYSTEM-LOCKED PRICES',
    pageW / 2,
    8.1,
    { align: 'center' }
  );

  // 1. Exact Real Hyperfeeds Sage Logo PNG (includes EXCEEDING YOUR EXPECTATION)
  const logoPng = await loadSageLogoDataUrl();
  if (logoPng) {
    doc.addImage(logoPng, 'PNG', margin, 11.5, 72, 30.5);
  } else {
    doc.setFillColor(16, 24, 80);
    doc.ellipse(margin + 33, 22.5, 32, 9.5, 'F');
    doc.setFont('helvetica', 'bolditalic');
    doc.setFontSize(16);
    doc.setTextColor(255, 255, 255);
    doc.text('hyperfeeds', margin + 33, 24.5, { align: 'center' });
    doc.setFontSize(8.2);
    doc.setTextColor(15, 23, 42);
    doc.text('EXCEEDING YOUR EXPECTATION', margin + 34, 37.5, { align: 'center' });
  }

  // 2. Center Title + Top-Right Page / VAT / TIN
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(10, 20, 110);
  doc.text('QUOTATION', pageW / 2 + 8, 19, { align: 'center' });
  doc.setFontSize(7.5);
  doc.setTextColor(185, 28, 28);
  doc.text('NOT A TAX INVOICE', pageW / 2 + 8, 23.2, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text('Page 1 of 1', pageW - margin, 14, { align: 'right' });

  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text('VAT #', 136, 28);
  doc.text('220319760', 162, 28);
  doc.text('TIN #', 136, 33);
  doc.text('2000615810', 162, 33);

  // 3. Company Address Block (Sage style left column)
  let y = 44;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text('Hyperfeeds Animal Nutrition Pvt Ltd', margin, y);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.text('584 Margolis Road, Derbyshire', margin, y + 4.3);
  doc.text('Waterfalls', margin, y + 8.6);
  doc.text('Harare, Zimbabwe', margin, y + 12.9);
  doc.setFont('helvetica', 'bold');
  doc.text('0778 882849/8', margin, y + 17.6);
  doc.setTextColor(29, 78, 216);
  doc.text('hyperfeeds@hyperfeeds.co.zw', margin, y + 22);
  doc.setDrawColor(29, 78, 216);
  doc.setLineWidth(0.25);
  doc.line(margin, y + 22.8, margin + 45, y + 22.8);

  // 4. Customer Details Block (Exact Sage vertical key-value stack)
  y = 69;
  const custRows: Array<[string, string, boolean?]> = [
    ['Customer Name:', q.customer_name || '', true],
    ['Customer Address:', shipTo !== q.customer_name ? shipTo : '', false],
    ['Customer Telephone:', q.customer_phone || '', false],
    ['Customer VAT:', q.customer_vat_number || '', false],
    ['Customer TIN:', q.customer_bp_number || '', false],
  ];
  doc.setFontSize(8.8);
  custRows.forEach(([label, val, boldVal], idx) => {
    const cy = y + idx * 5.2;
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(label, margin, cy);
    doc.setFont('helvetica', boldVal ? 'bold' : 'normal');
    doc.text(String(val || ''), margin + 39, cy);
  });

  // Ship To line
  const shipY = y + custRows.length * 5.2 + 3.5;
  doc.setFont('helvetica', 'bold');
  doc.text('Ship To', margin, shipY);
  doc.text(String(shipTo || q.customer_name || ''), margin + 39, shipY);

  // 5. 5 Quotation Reference Boxes (Account | Date | Order No | Valid Until | Quotation No — never Invoice/Delivery Note)
  const boxTopY = shipY + 9;
  const boxes = [
    { label: 'Account', val: accountCode, w: 32 },
    { label: 'Quote Date', val: dateStr, w: 35 },
    { label: 'Order / Cust Ref', val: q.order_reference || '', w: 38 },
    { label: 'Valid Until', val: q.valid_until ? fmtDateSlash(q.valid_until) : '7 Days', w: 32 },
    { label: 'Quotation No', val: q.quote_number, w: contentW - 32 - 35 - 38 - 32 - 8 },
  ];
  let bx = margin;
  boxes.forEach((b) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.setTextColor(15, 23, 42);
    doc.text(b.label, bx + b.w / 2, boxTopY, { align: 'center' });
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.35);
    doc.rect(bx, boxTopY + 1.5, b.w, 6.2, 'S');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.text(String(b.val || '').slice(0, 20), bx + 2, boxTopY + 5.8);
    bx += b.w + 2;
  });

  // 6. Items Table (Exact Sage underlined headers)
  let ty = boxTopY + 14;
  const colX = {
    code: margin,
    desc: margin + 26,
    qty: margin + 106,
    unit: margin + 114,
    price: margin + 140,
    disc: margin + 154,
    vat: margin + 167,
    total: pageW - margin,
  };
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text('Item Code', colX.code, ty);
  doc.text('Item Description', colX.desc, ty);
  doc.text('Quantity', colX.qty, ty, { align: 'right' });
  doc.text('Unit', colX.unit, ty);
  doc.text('Price (In)', colX.price, ty, { align: 'right' });
  doc.text('Disc %', colX.disc, ty, { align: 'right' });
  doc.text('VAT%', colX.vat, ty, { align: 'right' });
  doc.text('Total (Incl)', colX.total, ty, { align: 'right' });

  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.4);
  doc.line(margin, ty + 1.5, pageW - margin, ty + 1.5);

  ty += 6;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  for (const l of lines) {
    if (ty > 215) {
      doc.addPage();
      ty = 20;
    }
    doc.text(String(l.item_code || '').slice(0, 12), colX.code, ty);
    doc.text(ensurePackSizeInDescription(l.description, l.item_code).slice(0, 44), colX.desc, ty);
    doc.text(fmtQty(l.quantity), colX.qty, ty, { align: 'right' });
    doc.text(String(l.unit || 'Each'), colX.unit, ty);
    doc.text(fmtLinePrice(l.unit_price, l.discount_pct), colX.price, ty, { align: 'right' });
    doc.text(`${Number(l.discount_pct || 0).toFixed(2)} %`, colX.disc, ty, { align: 'right' });
    doc.text(`${Number(l.vat_pct || 0).toFixed(2)}`, colX.vat, ty, { align: 'right' });
    doc.text(fmtLineTotal(l.line_total, l.unit_price, l.discount_pct), colX.total, ty, { align: 'right' });
    ty += 5.2;
  }

  if (q.notes) {
    ty += 4;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.text('Notes:', margin, ty);
    doc.setFont('helvetica', 'normal');
    doc.text(String(q.notes).slice(0, 110), margin + 12, ty);
  }

  // 7. Bottom Section (Exact Sage positioning)
  const bottomY = Math.max(ty + 12, 194);

  // Left: Quotation Preparation & Verification Block (replaces invoice/delivery receipt signature lines)
  doc.setDrawColor(185, 28, 28);
  doc.setFillColor(254, 242, 242);
  doc.setLineWidth(0.3);
  doc.rect(margin, bottomY - 2.5, 86, 17, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(153, 27, 27);
  doc.text('QUOTATION ONLY — NOT A TAX INVOICE', margin + 2.5, bottomY + 1.5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(51, 65, 85);
  doc.text(`Quotation No: ${q.quote_number}`, margin + 2.5, bottomY + 6.0);
  doc.text(`Prepared By: ${String(q.rep_name || 'Sales / Merchandiser').slice(0, 32)}`, margin + 2.5, bottomY + 10.0);
  doc.text('Do not release goods against this quotation.', margin + 2.5, bottomY + 13.3);

  // Left: Banking Details
  const bankY = bottomY + 21;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.6);
  doc.text('Banking Details:', margin, bankY);
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.3);
  doc.line(margin, bankY + 1, margin + 25, bankY + 1);

  const bankRows: Array<[string, string]> = [
    ['Account Name:', bank.account_name],
    ['Account #:', bank.account_number],
    ['Bank:', bank.bank],
    ['Branch:', bank.branch],
    ['Swift Code:', bank.swift_code],
    ['Branch Code:', bank.branch_code],
  ];
  doc.setFontSize(8.3);
  bankRows.forEach(([k, v], idx) => {
    const by = bankY + 5.2 + idx * 4.4;
    doc.setFont('helvetica', 'bold');
    doc.text(k, margin, by);
    doc.text(String(v || ''), margin + 32, by);
  });

  // Right: Excl Amount / VAT Total / Discount / Quotation Total
  const totX = 132;
  const totY = bottomY + 14;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text('Excl Amount', totX, totY);
  doc.text(fmtMoney(subtotal), pageW - margin, totY, { align: 'right' });

  doc.text('VAT Total', totX, totY + 5.5);
  doc.text(fmtMoney(taxTotal), pageW - margin, totY + 5.5, { align: 'right' });

  doc.text('Discount', totX, totY + 11);
  doc.text(fmtMoney(discount), pageW - margin, totY + 11, { align: 'right' });

  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.45);
  doc.line(totX, totY + 13.5, pageW - margin, totY + 13.5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text(`Quotation Total ${cur}`, totX, totY + 19);
  doc.text(fmtMoney(grandTotal), pageW - margin, totY + 19, { align: 'right' });

  // 8. Terms & Conditions Block (Validity, Payable in USD, E&OE)
  const termsY = Math.min(bankY + 34, pageH - 36);
  const termsLines = buildQuotationTerms(q);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.3);
  doc.line(margin, termsY - 3, pageW - margin, termsY - 3);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(15, 23, 42);
  doc.text('Terms & Conditions:', margin, termsY + 0.5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(51, 65, 85);
  let curTermY = termsY + 4.5;
  for (const tLine of termsLines) {
    const wrapped = doc.splitTextToSize(tLine, contentW);
    doc.text(wrapped, margin, curTermY);
    curTermY += wrapped.length * 3.5 + 0.8;
  }

  // Bottom subtle rule & tamper-evident footer
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.3);
  doc.line(margin, pageH - 16, pageW - margin, pageH - 16);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);
  doc.setTextColor(100, 116, 139);
  doc.text(
    `Hyperfeeds Verified Quotation · ID: ${q.quote_number} · Not a Tax Invoice / Not Valid for Collection`,
    margin,
    pageH - 11
  );
  doc.text(`Printed ${format(new Date(), 'dd/MM/yyyy HH:mm:ss')}`, pageW - margin, pageH - 11, { align: 'right' });

  const safeQuoteNo = String(q.quote_number || 'Quotation').replace(/[^A-Za-z0-9_-]/g, '_');
  const filename = `Hyperfeeds-Quotation-${safeQuoteNo}.pdf`;
  const pdfBlob = doc.output('blob');
  const file = new File([pdfBlob], filename, { type: 'application/pdf' });
  return { file, filename, doc };
}

export async function shareQuotationPdfOnWhatsApp(q: PrintableQuotation): Promise<void> {
  const { file, filename, doc } = await generateQuotationPdfFile(q);
  const shortNote = buildWhatsAppQuoteMessage(q);

  const isMobileDevice =
    typeof navigator !== 'undefined' &&
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');

  // Mobile (iOS / Android): native share sheet lists WhatsApp and attaches the PDF directly
  if (isMobileDevice) {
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
  }

  // MacBook / Desktop: save official PDF to Downloads and open WhatsApp Desktop app directly
  doc.save(filename);
  const rawPhone = (q.customer_phone || '').replace(/[^\d]/g, '');
  const intl = rawPhone.startsWith('0')
    ? `263${rawPhone.slice(1)}`
    : rawPhone.startsWith('263')
      ? rawPhone
      : rawPhone;

  const params = new URLSearchParams();
  if (intl) params.set('phone', intl);
  params.set('text', shortNote);

  // Trigger WhatsApp Desktop URI directly (avoids macOS Share Sheet & popup blockers)
  const appUrl = `whatsapp://send?${params.toString()}`;
  const link = document.createElement('a');
  link.href = appUrl;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  setTimeout(() => link.remove(), 500);

  toast.success(`PDF saved (${filename}) & opening WhatsApp Desktop — attach the PDF from Downloads!`, {
    duration: 6000,
  });
}

interface Props {
  quotation: PrintableQuotation | null;
  open: boolean;
  onClose: () => void;
}

export default function QuotationPrintModal({ quotation, open, onClose }: Props) {
  useEffect(() => {
    if (!open || !quotation) return;

    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, quotation, onClose]);

  if (!open || !quotation) return null;

  const cur = normalizeQuotationCurrency(quotation.currency);
  const dateStr = fmtDateTimeSlash(quotation.quote_date, quotation.created_at);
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
  const termsLines = buildQuotationTerms(quotation);

  const handleWhatsApp = () => {
    void shareQuotationPdfOnWhatsApp(quotation);
  };

  const handlePrint = () => {
    const rowsHtml = lines
      .map(
        (l) => `
        <tr>
          <td class="c-code">${esc(l.item_code)}</td>
          <td class="c-desc">${esc(ensurePackSizeInDescription(l.description, l.item_code))}</td>
          <td class="num">${fmtQty(l.quantity)}</td>
          <td class="c-unit">${esc(l.unit || 'Each')}</td>
          <td class="num">${fmtLinePrice(l.unit_price, l.discount_pct)}</td>
          <td class="num">${Number(l.discount_pct || 0).toFixed(2)} %</td>
          <td class="num">${Number(l.vat_pct || 0).toFixed(2)}</td>
          <td class="num">${fmtLineTotal(l.line_total, l.unit_price, l.discount_pct)}</td>
        </tr>`
      )
      .join('');

    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Quotation ${esc(quotation.quote_number)} - ${esc(quotation.customer_name)}</title>
  <style>
    @page { size: A4 portrait; margin: 0; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    html, body { margin: 0; padding: 0; font-family: Arial, Helvetica, sans-serif; color: #000; background: #fff; font-size: 11px; }
    .sheet { width: 100%; min-height: 296mm; padding: 10mm 11mm; display: flex; flex-direction: column; justify-content: space-between; position: relative; overflow: hidden; }
    .watermark { position: fixed; top: 48%; left: 50%; transform: translate(-50%, -50%) rotate(-32deg); font-size: 40px; font-weight: 900; letter-spacing: 2px; color: rgba(185, 28, 28, 0.085); white-space: nowrap; pointer-events: none; z-index: 0; text-transform: uppercase; }
    .non-invoice-banner { background: #b91c1c; color: #fff; text-align: center; font-size: 9px; font-weight: 800; letter-spacing: 0.7px; padding: 4px 8px; margin-bottom: 10px; text-transform: uppercase; }
    .quote-stamp-box { border: 1.2px solid #b91c1c; background: #fef2f2; padding: 7px 10px; font-size: 10px; line-height: 1.45; max-width: 280px; margin-bottom: 8px; }
    .quote-stamp-title { color: #991b1b; font-weight: 800; font-size: 10.5px; margin-bottom: 2px; }
    .top-grid { display: grid; grid-template-columns: 235px 1fr 210px; align-items: start; gap: 8px; }
    .logo-wrap { display: flex; flex-direction: column; align-items: center; }
    .tagline { font-size: 10px; font-weight: 900; font-style: italic; letter-spacing: 0.2px; margin-top: 2px; color: #000; }
    .doc-title { text-align: center; font-size: 23px; font-weight: 700; color: #0a146e; margin: 6px 0 0; }
    .page-no { text-align: right; font-size: 9.5px; color: #64748b; }
    .tax-ids { margin-top: 18px; display: grid; grid-template-columns: 75px 1fr; row-gap: 3px; font-size: 11px; }
    .company-block { margin-top: 10px; line-height: 1.4; font-size: 11px; }
    .company-name { font-weight: 700; }
    .company-phone { font-weight: 700; margin-top: 2px; }
    .company-email { font-weight: 700; color: #1d4ed8; text-decoration: underline; }
    .cust-list { margin-top: 10px; display: grid; grid-template-columns: 125px 1fr; row-gap: 4px; font-size: 11px; }
    .cust-lbl { font-weight: 700; }
    .ship-row { margin-top: 10px; display: grid; grid-template-columns: 125px 1fr; font-size: 11px; font-weight: 700; }
    .boxes-grid { margin-top: 14px; display: grid; grid-template-columns: 1fr 1fr 1.1fr 1.1fr 1.3fr; gap: 5px; }
    .box-lbl { text-align: center; font-weight: 700; font-size: 11px; margin-bottom: 2px; }
    .box-val { border: 1.2px solid #000; height: 22px; display: flex; align-items: center; padding: 0 6px; font-size: 11px; }
    table.items { width: 100%; border-collapse: collapse; margin-top: 10px; table-layout: fixed; font-size: ${isDense ? '10px' : '11px'}; }
    table.items thead th { font-weight: 700; text-decoration: underline; padding: 4px 3px 5px; text-align: left; }
    table.items thead th.num, table.items tbody td.num { text-align: right; font-variant-numeric: tabular-nums; }
    table.items tbody td { padding: ${isDense ? '2px 3px' : '3px 3px'}; vertical-align: top; }
    .bottom-section { margin-top: 18px; display: grid; grid-template-columns: 1.15fr 0.85fr; gap: 22px; align-items: end; }
    .sig-row { display: flex; align-items: baseline; gap: 8px; margin-bottom: 10px; font-size: 11px; }
    .sig-lbl { width: 72px; }
    .sig-dots { flex: 1; border-bottom: 1px dotted #000; height: 11px; max-width: 210px; }
    .bank-title { font-weight: 700; text-decoration: underline; margin: 12px 0 5px; font-size: 11px; }
    .bank-grid { display: grid; grid-template-columns: 105px 1fr; row-gap: 3px; font-size: 11px; font-weight: 700; }
    .totals-box { width: 100%; font-size: 11.5px; }
    .tot-row { display: flex; justify-content: space-between; padding: 2.5px 0; font-variant-numeric: tabular-nums; }
    .tot-grand { border-top: 1.5px solid #000; margin-top: 5px; padding-top: 6px; font-weight: 700; font-size: 12.5px; }
    .terms-box { margin-top: 14px; border-top: 1px solid #cbd5e1; padding-top: 8px; font-size: 9.8px; color: #334155; line-height: 1.45; }
    .terms-title { font-weight: 700; color: #0f172a; text-decoration: underline; margin-bottom: 3px; font-size: 10.2px; }
    .footer-bar { margin-top: 12px; border-top: 1px solid #94a3b8; padding-top: 5px; display: flex; justify-content: space-between; font-size: 9.5px; color: #64748b; }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="watermark">QUOTATION &mdash; NOT AN INVOICE</div>
    <div style="position:relative;z-index:1;">
      <div class="non-invoice-banner">OFFICIAL QUOTATION ONLY &mdash; NOT A TAX INVOICE &bull; NOT VALID FOR GOODS COLLECTION &bull; SYSTEM-LOCKED PRICES</div>
      <div class="top-grid">
        <div class="logo-wrap">
          <img src="${esc(getSageLogoUrl())}" alt="Hyperfeeds Animal Nutrition" style="width:235px;height:auto;display:block;" />
        </div>
        <div class="doc-title">QUOTATION<div style="font-size:9.5px;color:#b91c1c;font-weight:800;letter-spacing:0.6px;margin-top:2px;">NOT A TAX INVOICE</div></div>
        <div>
          <div class="page-no">Page 1 of 1</div>
          <div class="tax-ids">
            <span>VAT #</span><span>220319760</span>
            <span>TIN #</span><span>2000615810</span>
          </div>
        </div>
      </div>

      <div class="company-block">
        <div class="company-name">Hyperfeeds Animal Nutrition Pvt Ltd</div>
        <div>584 Margolis Road, Derbyshire</div>
        <div>Waterfalls</div>
        <div>Harare, Zimbabwe</div>
        <div class="company-phone">0778 882849/8</div>
        <div class="company-email">hyperfeeds@hyperfeeds.co.zw</div>
      </div>

      <div class="cust-list">
        <span class="cust-lbl">Customer Name:</span><span style="font-weight:700;">${esc(quotation.customer_name)}</span>
        <span class="cust-lbl">Customer Address:</span><span>${esc(shipTo !== quotation.customer_name ? shipTo : '')}</span>
        <span class="cust-lbl">Customer Telephone:</span><span>${esc(quotation.customer_phone || '')}</span>
        <span class="cust-lbl">Customer VAT:</span><span>${esc(quotation.customer_vat_number || '')}</span>
        <span class="cust-lbl">Customer TIN:</span><span>${esc(quotation.customer_bp_number || '')}</span>
      </div>

      <div class="ship-row">
        <span>Ship To</span><span>${esc(shipTo)}</span>
      </div>

      <div class="boxes-grid">
        <div><div class="box-lbl">Account</div><div class="box-val">${esc(accountCode)}</div></div>
        <div><div class="box-lbl">Quote Date</div><div class="box-val">${esc(dateStr)}</div></div>
        <div><div class="box-lbl">Order / Cust Ref</div><div class="box-val">${esc(quotation.order_reference || '')}</div></div>
        <div><div class="box-lbl">Valid Until</div><div class="box-val">${esc(quotation.valid_until ? fmtDateSlash(quotation.valid_until) : '7 Days')}</div></div>
        <div><div class="box-lbl">Quotation No</div><div class="box-val" style="font-weight:700;">${esc(quotation.quote_number)}</div></div>
      </div>

      <table class="items">
        <colgroup>
          <col style="width:13%;" />
          <col style="width:34%;" />
          <col style="width:11%;" />
          <col style="width:7%;" />
          <col style="width:11%;" />
          <col style="width:8%;" />
          <col style="width:6%;" />
          <col style="width:10%;" />
        </colgroup>
        <thead>
          <tr>
            <th>Item Code</th>
            <th>Item Description</th>
            <th class="num">Quantity</th>
            <th>Unit</th>
            <th class="num">Price (In)</th>
            <th class="num">Disc %</th>
            <th class="num">VAT%</th>
            <th class="num">Total (Incl)</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      ${quotation.notes ? `<div style="margin-top:8px;font-size:10.5px;"><strong>Notes:</strong> ${esc(quotation.notes)}</div>` : ''}
    </div>

    <div style="position:relative;z-index:1;">
      <div class="bottom-section">
        <div>
          <div class="quote-stamp-box">
            <div class="quote-stamp-title">QUOTATION ONLY &mdash; NOT A TAX INVOICE</div>
            <div><strong>Quotation No:</strong> ${esc(quotation.quote_number)}</div>
            <div><strong>Prepared By:</strong> ${esc(quotation.rep_name || 'Sales / Merchandiser')}</div>
            <div style="color:#475569;margin-top:2px;">Do not release goods against this quotation.</div>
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
          <div class="tot-row"><span>Excl Amount</span><span>${fmtMoney(subtotal)}</span></div>
          <div class="tot-row"><span>VAT Total</span><span>${fmtMoney(taxTotal)}</span></div>
          <div class="tot-row"><span>Discount</span><span>${fmtMoney(discount)}</span></div>
          <div class="tot-row tot-grand"><span>Quotation Total ${esc(cur)}</span><span>${fmtMoney(grandTotal)}</span></div>
        </div>
      </div>

      <div class="terms-box">
        <div class="terms-title">Terms &amp; Conditions:</div>
        ${termsLines.map((t) => `<div>${esc(t)}</div>`).join('')}
      </div>

      <div class="footer-bar">
        <span>Hyperfeeds Verified Quotation &middot; ID: ${esc(quotation.quote_number)} &middot; Not a Tax Invoice / Not Valid for Collection</span>
        <span>Printed ${format(new Date(), 'dd/MM/yyyy HH:mm:ss')}</span>
      </div>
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
      className="fixed inset-0 z-[100] flex items-center justify-center p-2 sm:p-3 bg-slate-950/70 backdrop-blur-xs overflow-hidden overscroll-contain"
      role="dialog"
      aria-modal="true"
      aria-label={`Quotation ${quotation.quote_number}`}
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl w-full max-w-[740px] max-h-[97vh] flex flex-col overflow-hidden border border-slate-200 overscroll-contain"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Action Bar */}
        <div className="shrink-0 bg-[#0a1829] text-white px-3.5 py-2 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 border-b-2 border-[#f39200]">
          <div className="flex items-center gap-2 min-w-0">
            <div className="p-1.5 bg-teal-500/20 rounded-lg border border-teal-400/30 text-teal-300 shrink-0">
              <FileText className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="font-extrabold text-[13px] leading-tight truncate">
                Official Hyperfeeds Quotation · {quotation.quote_number}
              </h3>
              <p className="text-[10px] text-slate-300 truncate">
                {quotation.customer_name} · {cur} {fmtMoney(grandTotal)} · Raised {dateStr}
                {quotation.rep_name ? ` · ${quotation.rep_name}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleWhatsApp}
              className="inline-flex items-center gap-1 bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold whitespace-nowrap shadow-sm transition-all"
              title="Generate official PDF and share on WhatsApp"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              WhatsApp PDF
            </button>
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1 bg-[#f39200] hover:bg-[#d98100] text-white px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold whitespace-nowrap shadow-sm transition-all"
            >
              <Printer className="w-3.5 h-3.5" />
              Print / Save PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-300 hover:text-white hover:bg-white/10 rounded-lg shrink-0"
              aria-label="Close quotation preview"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Visual Sheet Preview — True Portrait A4 (210:297) scaled to show the entire page whole on screen */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain bg-slate-200/80 p-2 sm:p-3 flex justify-center items-start">
          <div className="relative overflow-hidden w-full sm:w-[min(560px,calc((97vh-72px)*0.707))] sm:min-h-[min(792px,calc(97vh-72px))] bg-white shadow-lg border border-slate-300 px-3.5 sm:px-5 py-3 text-black flex flex-col justify-between">
            {/* Diagonal Watermark */}
            <div
              aria-hidden="true"
              className="pointer-events-none select-none absolute inset-0 flex items-center justify-center z-0"
            >
              <span className="rotate-[-32deg] text-2xl sm:text-3xl font-black tracking-wider text-red-700/[0.07] uppercase whitespace-nowrap">
                QUOTATION — NOT AN INVOICE
              </span>
            </div>

            <div className="relative z-10 flex flex-col flex-1 justify-between">
            <div>
            {/* Prominent Non-Invoice Banner */}
            <div className="mb-2 rounded bg-red-700 px-2 py-1 text-center text-[6.8px] sm:text-[7.2px] font-extrabold uppercase tracking-wide text-white sm:whitespace-nowrap">
              Official Quotation Only — Not a Tax Invoice &bull; Not Valid for Goods Collection &bull; System-Locked Prices
            </div>

            {/* Top Logo + Quotation Title + Page/VAT/TIN */}
            <div className="grid grid-cols-12 gap-1.5 items-start">
              <div className="col-span-5 flex flex-col items-start">
                <img
                  src={getSageLogoUrl()}
                  alt="Hyperfeeds Animal Nutrition — Exceeding Your Expectation"
                  className="w-[125px] sm:w-[140px] h-auto block"
                />
                <div className="mt-1 text-[8px] leading-tight space-y-0.5">
                  <p className="font-bold">Hyperfeeds Animal Nutrition Pvt Ltd</p>
                  <p>584 Margolis Road, Derbyshire, Waterfalls</p>
                  <p>Harare, Zimbabwe</p>
                  <p className="font-bold">0778 882849/8</p>
                  <p className="font-bold text-blue-700 underline">hyperfeeds@hyperfeeds.co.zw</p>
                </div>
              </div>
              <div className="col-span-4 text-center pt-1">
                <h1 className="text-base sm:text-lg font-extrabold text-[#0a146e] tracking-tight uppercase leading-none">Quotation</h1>
                <p className="text-[8px] font-extrabold tracking-wider text-red-700 uppercase mt-0.5">Not a Tax Invoice</p>
              </div>
              <div className="col-span-3 text-[8.5px]">
                <p className="text-right text-[7.5px] text-slate-500">Page 1 of 1</p>
                <div className="mt-2 space-y-0.5">
                  <div className="grid grid-cols-[36px_1fr]">
                    <span>VAT #</span>
                    <span className="font-mono">220319760</span>
                  </div>
                  <div className="grid grid-cols-[36px_1fr]">
                    <span>TIN #</span>
                    <span className="font-mono">2000615810</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Customer Info Stack (True Sage A4 vertical order) */}
            <div className="mt-2.5 space-y-0.5 text-[8.5px] leading-tight">
              <div className="grid grid-cols-[95px_1fr]">
                <span className="font-bold">Customer Name:</span>
                <span className="font-bold">{quotation.customer_name}</span>
              </div>
              <div className="grid grid-cols-[95px_1fr]">
                <span className="font-bold">Customer Address:</span>
                <span>{shipTo !== quotation.customer_name ? shipTo : ''}</span>
              </div>
              <div className="grid grid-cols-[95px_1fr]">
                <span className="font-bold">Customer Telephone:</span>
                <span className="font-mono">{quotation.customer_phone || ''}</span>
              </div>
              <div className="grid grid-cols-[95px_1fr]">
                <span className="font-bold">Customer VAT:</span>
                <span className="font-mono">{quotation.customer_vat_number || ''}</span>
              </div>
              <div className="grid grid-cols-[95px_1fr]">
                <span className="font-bold">Customer TIN:</span>
                <span className="font-mono">{quotation.customer_bp_number || ''}</span>
              </div>
              <div className="grid grid-cols-[95px_1fr] pt-1 font-bold">
                <span>Ship To</span>
                <span>{shipTo}</span>
              </div>
            </div>

            {/* 5 Quotation Reference Boxes (No Delivery Note / Invoice disguise) */}
            <div className="mt-2.5 grid grid-cols-5 gap-1 text-[8px]">
              <div>
                <div className="font-bold text-center mb-0.5">Account</div>
                <div className="border border-black h-[18px] flex items-center px-1 font-mono truncate">
                  {accountCode}
                </div>
              </div>
              <div>
                <div className="font-bold text-center mb-0.5">Quote Date</div>
                <div className="border border-black h-[18px] flex items-center px-1 font-mono truncate">
                  {dateStr}
                </div>
              </div>
              <div>
                <div className="font-bold text-center mb-0.5">Order / Cust Ref</div>
                <div className="border border-black h-[18px] flex items-center px-1 font-mono truncate">
                  {quotation.order_reference || ''}
                </div>
              </div>
              <div>
                <div className="font-bold text-center mb-0.5">Valid Until</div>
                <div className="border border-black h-[18px] flex items-center px-1 font-mono truncate">
                  {quotation.valid_until ? fmtDateSlash(quotation.valid_until) : '7 Days'}
                </div>
              </div>
              <div>
                <div className="font-bold text-center mb-0.5">Quotation No</div>
                <div className="border border-black h-[18px] flex items-center px-1 font-mono font-bold truncate">
                  {quotation.quote_number}
                </div>
              </div>
            </div>

            {/* Items — Clean Mobile Cards on Phone (<640px) */}
            <div className="mt-2 sm:hidden divide-y divide-slate-200 border-y border-black">
              {lines.map((l, idx) => (
                <div key={`m-${l.item_code}-${idx}`} className="py-1.5 text-[10px]">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-mono font-bold text-[#0a146e]">{l.item_code}</span>
                      <p className="font-semibold text-slate-900 leading-snug">
                        {ensurePackSizeInDescription(l.description, l.item_code)}
                      </p>
                    </div>
                    <span className="font-mono font-extrabold text-slate-900 shrink-0 tabular-nums">
                      {Number(l.unit_price || 0) <= 0 && !Number(l.discount_pct || 0) ? 'POA' : `${cur} ${fmtMoney(l.line_total)}`}
                    </span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[9.5px] text-slate-600 font-mono">
                    <span>
                      Qty: <strong className="text-slate-900">{fmtQty(l.quantity)}</strong> {l.unit || 'Each'}
                    </span>
                    <span>@ {fmtLinePrice(l.unit_price, l.discount_pct)}</span>
                    {Number(l.discount_pct || 0) > 0 && <span className="text-amber-700">Disc {l.discount_pct}%</span>}
                    {Number(l.vat_pct || 0) > 0 && <span>VAT {l.vat_pct}%</span>}
                  </div>
                </div>
              ))}
            </div>

            {/* Items Table — Full 8-Column A4 Layout on Tablet/Desktop (>=640px) */}
            <div className="mt-2.5 hidden sm:block">
              <table className={`w-full table-fixed border-collapse ${isDense ? 'text-[7.5px]' : 'text-[8.5px]'}`}>
                <colgroup>
                  <col style={{ width: '11%' }} />
                  <col style={{ width: '37%' }} />
                  <col style={{ width: '9%' }} />
                  <col style={{ width: '7%' }} />
                  <col style={{ width: '10%' }} />
                  <col style={{ width: '8%' }} />
                  <col style={{ width: '7%' }} />
                  <col style={{ width: '11%' }} />
                </colgroup>
                <thead>
                  <tr>
                    <th className="py-0.5 pr-1 text-left font-bold underline">Item Code</th>
                    <th className="py-0.5 px-1 text-left font-bold underline">Item Description</th>
                    <th className="py-0.5 px-0.5 text-right font-bold underline">Qty</th>
                    <th className="py-0.5 px-0.5 text-left font-bold underline">Unit</th>
                    <th className="py-0.5 px-0.5 text-right font-bold underline">Price (In)</th>
                    <th className="py-0.5 px-0.5 text-right font-bold underline">Disc %</th>
                    <th className="py-0.5 px-0.5 text-right font-bold underline">VAT%</th>
                    <th className="py-0.5 pl-0.5 text-right font-bold underline">Total (Incl)</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, idx) => (
                    <tr key={`${l.item_code}-${idx}`} className="hover:bg-slate-50/70">
                      <td className="py-0.5 pr-1 font-mono truncate">{l.item_code}</td>
                      <td className="py-0.5 px-1 truncate">{ensurePackSizeInDescription(l.description, l.item_code)}</td>
                      <td className="py-0.5 px-0.5 text-right font-mono tabular-nums">{fmtQty(l.quantity)}</td>
                      <td className="py-0.5 px-0.5 text-left text-[8px]">{l.unit || 'Each'}</td>
                      <td className="py-0.5 px-0.5 text-right font-mono tabular-nums">{fmtLinePrice(l.unit_price, l.discount_pct)}</td>
                      <td className="py-0.5 px-0.5 text-right font-mono tabular-nums">
                        {Number(l.discount_pct || 0).toFixed(2)}%
                      </td>
                      <td className="py-0.5 px-0.5 text-right font-mono tabular-nums">
                        {Number(l.vat_pct || 0).toFixed(2)}
                      </td>
                      <td className="py-0.5 pl-0.5 text-right font-mono tabular-nums">{fmtLineTotal(l.line_total, l.unit_price, l.discount_pct)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {quotation.notes && (
              <p className="mt-1.5 text-[8px] text-slate-600">
                <strong>Notes:</strong> {quotation.notes}
              </p>
            )}
            </div>

            {/* Bottom A4 Footer Section — anchored cleanly to bottom of the portrait A4 sheet */}
            <div className="pt-4">
            <div className="grid grid-cols-12 gap-3 items-end text-[8.5px]">
              <div className="col-span-7 space-y-2">
                <div className="rounded border border-red-700/70 bg-red-50 px-2 py-1.5 text-[8px] leading-tight max-w-[235px]">
                  <p className="font-extrabold text-red-800 uppercase">Quotation Only — Not a Tax Invoice</p>
                  <p className="text-slate-700 mt-0.5">
                    <strong>Quotation No:</strong> <span className="font-mono">{quotation.quote_number}</span>
                  </p>
                  <p className="text-slate-700">
                    <strong>Prepared By:</strong> {quotation.rep_name || 'Sales / Merchandiser'}
                  </p>
                  <p className="text-slate-500 text-[7.5px] mt-0.5">Do not release goods against this quotation.</p>
                </div>

                <div>
                  <p className="font-bold underline mb-0.5 text-[8.5px]">Banking Details:</p>
                  <div className="grid grid-cols-[74px_1fr] gap-y-0.5 text-[8px] leading-tight font-bold">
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

              <div className="col-span-5 space-y-0.5 text-[8.5px]">
                <div className="flex justify-between">
                  <span>Excl Amount</span>
                  <span className="font-mono tabular-nums">{fmtMoney(subtotal)}</span>
                </div>
                <div className="flex justify-between">
                  <span>VAT Total</span>
                  <span className="font-mono tabular-nums">{fmtMoney(taxTotal)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Discount</span>
                  <span className="font-mono tabular-nums">{fmtMoney(discount)}</span>
                </div>
                <div className="flex justify-between border-t-[1.5px] border-black pt-1 mt-0.5 font-extrabold text-[10px]">
                  <span>Quotation Total {cur}</span>
                  <span className="font-mono tabular-nums">{fmtMoney(grandTotal)}</span>
                </div>
              </div>
            </div>

            {/* Terms & Conditions */}
            <div className="mt-2.5 pt-1.5 border-t border-slate-200 text-[7.5px] leading-snug text-slate-700">
              <p className="font-bold text-slate-900 underline mb-0.5">Terms &amp; Conditions:</p>
              {termsLines.map((line, idx) => (
                <p key={idx}>{line}</p>
              ))}
            </div>

            <div className="mt-2 pt-1 border-t border-slate-300 flex flex-wrap justify-between gap-2 text-[7.5px] text-slate-500">
              <span>Hyperfeeds Verified Quotation · ID: {quotation.quote_number} · Not a Tax Invoice / Not Valid for Collection</span>
              <span>Printed {format(new Date(), 'dd/MM/yyyy HH:mm:ss')}</span>
            </div>
            </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
