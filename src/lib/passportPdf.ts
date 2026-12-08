// ============================================================
// The Financial Passport as an official PDF (migration 0072).
//
// Two A4 pages, issued by ProfixBook about the business:
//   1. who the business is, the evidence score, the safe loan size,
//      six key figures and sales by month;
//   2. how the score is made, and a "Check this Passport" panel with a
//      QR code to the live verify page and the full SHA-256 fingerprint
//      of the signed figures.
// The PDF is a copy: the link is the proof. Anyone holding the paper can
// scan the code and see whether the figures are still exactly as signed.
// Built in the browser with the same fonts and helpers as invoices, so no
// extra server work is needed.
// ============================================================
import type { PassportSnapshot } from './api';
import { start, font, Ctx } from './invoice';

type RGB = [number, number, number];
const INK: RGB = [15, 23, 42];
const BODY: RGB = [51, 65, 85];
const MUTED: RGB = [100, 116, 139];
const FAINT: RGB = [148, 163, 184];
const LINE: RGB = [226, 232, 240];
const TRACK: RGB = [241, 245, 249];
const ACCENT: RGB = [37, 99, 235];
const ACCENT_DARK: RGB = [29, 78, 216];
const ACCENT_SOFT: RGB = [239, 246, 255];
const GOOD: RGB = [21, 128, 61];
const GOOD_SOFT: RGB = [240, 253, 244];
const AMBER: RGB = [217, 119, 6];
const RED: RGB = [220, 38, 38];
const M = 16;

export interface PassportPdfInput {
  snapshot: PassportSnapshot;
  hash: string;           // full sha-256 hex of the signed text
  url: string;            // the verify link
  issuedAt: string;
  expiresAt: string;
  lenderName?: string | null;
}

const longDate = (d: string) => new Date(d.length <= 10 ? `${d}T00:00:00` : d)
  .toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const monthShort = (ym: string) => new Date(`${ym}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'short' });
const bandColour = (band: string): RGB => band === 'Strong' ? GOOD : band === 'Good' ? ACCENT : band === 'Fair' ? AMBER : FAINT;
export const passportRef = (hash: string) => `PFB-${hash.slice(0, 4)}-${hash.slice(4, 8)}-${hash.slice(8, 12)}`.toUpperCase();
export const passportFileName = (business: string, issuedAt: string) =>
  `Financial Passport - ${business.replace(/[\\/:*?"<>|]+/g, '').trim()} - ${issuedAt.slice(0, 10)}.pdf`;

async function logoDataUrl(): Promise<string | null> {
  try {
    const base = (typeof process !== 'undefined' && process.env?.PUBLIC_URL) || '';
    const r = await fetch(`${base}/logo192.png`);
    if (!r.ok) return null;
    const blob = await r.blob();
    return await new Promise<string>((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = rej; fr.readAsDataURL(blob); });
  } catch { return null; }
}

function compactMoney(c: Ctx, n: number) {
  const sign = c.money(0).replace(/0$/, '');
  const a = Math.abs(n);
  return sign + (a >= 1e6 ? `${(a / 1e6).toFixed(1)}m` : a >= 1e3 ? `${Math.round(a / 1e3)}k` : `${Math.round(a)}`);
}

function ring(c: Ctx, cx: number, cy: number, r: number, pct: number, colour: RGB) {
  const { doc } = c;
  doc.setLineCap('round');
  doc.setLineWidth(3.6);
  doc.setDrawColor(...TRACK);
  doc.circle(cx, cy, r, 'S');
  const end = Math.max(0, Math.min(1, pct)) * 360;
  if (end > 0) {
    doc.setDrawColor(...colour);
    let prev: [number, number] | null = null;
    for (let a = 0; a <= end + 0.01; a += 2) {
      const t = ((Math.min(a, end) - 90) * Math.PI) / 180;
      const pt: [number, number] = [cx + r * Math.cos(t), cy + r * Math.sin(t)];
      if (prev) doc.line(prev[0], prev[1], pt[0], pt[1]);
      prev = pt;
    }
  }
  doc.setLineCap('butt');
}

function footer(c: Ctx, page: number, pages: number, business: string) {
  const { doc, W, H } = c;
  doc.setDrawColor(...LINE); doc.setLineWidth(0.3);
  doc.line(M, H - 16, W - M, H - 16);
  font(c, 'regular', 7.2, MUTED);
  const note = doc.splitTextToSize(
    `Issued by ProfixBook for ${business}. Figures come from the business's own sales, payment and bank records kept in ProfixBook. The signature proves they have not been changed since signing. It is not an audit.`, 150);
  doc.text(note, M, H - 11.5);
  font(c, 'semibold', 7.2, MUTED);
  doc.text(`Page ${page} of ${pages}`, W - M, H - 11.5, { align: 'right' });
}

function topBar(c: Ctx) { c.doc.setFillColor(...ACCENT); c.doc.rect(0, 0, c.W, 2, 'F'); }

export async function generatePassportPdf(input: PassportPdfInput, out?: { blob?: boolean }): Promise<Blob | undefined> {
  const [c, logo, QR] = await Promise.all([start(), logoDataUrl(), import('qrcode')]);
  const { doc, W } = c;
  const s = input.snapshot;
  const f = s.figures;
  const CW = W - 2 * M;
  const ref = passportRef(input.hash);
  const colour = bandColour(s.band);
  doc.setProperties({ title: `Financial Passport, ${s.business.name}`, subject: `Ref ${ref}`, creator: 'ProfixBook', author: 'ProfixBook' });

  // ---------------- page 1 ----------------
  topBar(c);
  let x = M;
  if (logo) { try { doc.addImage(logo, 'PNG', M, 11, 12, 12); x = M + 15.5; } catch { /* no logo, no problem */ } }
  font(c, 'bold', 13); doc.text('ProfixBook', x, 18.6);
  font(c, 'regular', 7.8, MUTED); doc.text('Business records you can check', x, 22.8);
  font(c, 'bold', 17); doc.text('Financial Passport', W - M, 18.4, { align: 'right' });
  font(c, 'semibold', 8.5, MUTED); doc.text(`Ref ${ref}`, W - M, 23.4, { align: 'right' });
  doc.setDrawColor(...LINE); doc.setLineWidth(0.3); doc.line(M, 29, W - M, 29);

  // Signed band
  let y = 34;
  doc.setFillColor(...GOOD_SOFT); doc.setDrawColor(187, 247, 208);
  doc.roundedRect(M, y, CW, 13, 2, 2, 'FD');
  font(c, 'bold', 9.5, GOOD); doc.text('Signed by ProfixBook and checkable online', M + 5, y + 5.4);
  font(c, 'regular', 8.2, BODY); doc.text(`Signed ${longDate(input.issuedAt)}. Valid until ${longDate(input.expiresAt)}.`, M + 5, y + 9.8);
  if (input.lenderName) {
    font(c, 'regular', 7.6, MUTED); doc.text('Prepared for', W - M - 5, y + 5.2, { align: 'right' });
    font(c, 'semibold', 9.5, INK); doc.text(input.lenderName, W - M - 5, y + 9.8, { align: 'right' });
  }

  // Business
  y = 57;
  font(c, 'semibold', 7.6, MUTED); doc.text('BUSINESS', M, y);
  font(c, 'bold', 17); doc.text(doc.splitTextToSize(s.business.name, CW)[0], M, y + 7.5);
  font(c, 'regular', 8.8, BODY);
  const meta1 = [s.business.rc_number ? `RC ${String(s.business.rc_number).replace(/^\s*RC[\s.:-]*/i, '')}` : null, s.business.address].filter(Boolean).join('   |   ');
  if (meta1) doc.text(doc.splitTextToSize(meta1, CW)[0], M, y + 13.5);
  font(c, 'regular', 8.2, MUTED);
  doc.text(`On ProfixBook since ${longDate(s.business.on_profixbook_since)}. Figures as of ${longDate(s.as_of)}.`, M, y + (meta1 ? 18.5 : 13.5));

  // Score panel
  y = 84;
  const PH = 56;
  doc.setDrawColor(...LINE); doc.setLineWidth(0.3); doc.roundedRect(M, y, CW, PH, 2.5, 2.5, 'S');
  const cx = M + 28, cy = y + PH / 2;
  ring(c, cx, cy, 18, s.score / 100, colour);
  font(c, 'bold', 25); doc.text(String(s.score), cx, cy + 2.6, { align: 'center' });
  font(c, 'semibold', 8, MUTED); doc.text(`${s.band} / 100`, cx, cy + 8.6, { align: 'center' });
  const rx = M + 58, rw = CW - 62;
  font(c, 'semibold', 7.6, MUTED); doc.text('EVIDENCE SCORE', rx, y + 9);
  font(c, 'bold', 13.5); doc.text(s.band === 'Building' ? 'Still building a record' : `${s.band} record`, rx, y + 15.5);
  font(c, 'regular', 8.6, BODY);
  const why = doc.splitTextToSize(`Worked out from ${f.months_of_data} month${f.months_of_data === 1 ? '' : 's'} of recorded sales${s.bank.lines ? ` and ${s.bank.lines} bank statement lines` : ''}, scoring trading history, complete records, bank backing, steady sales, margin, debt collection and a clean bank record.`, rw);
  doc.text(why, rx, y + 21);
  const by = y + PH - 23;
  doc.setFillColor(...ACCENT_SOFT); doc.roundedRect(rx, by, rw, 18, 2, 2, 'F');
  font(c, 'semibold', 8.2, ACCENT_DARK); doc.text('Safe loan size', rx + 4, by + 6);
  font(c, 'bold', 14, INK); doc.text(s.safe_loan.amount > 0 ? c.money(s.safe_loan.amount) : 'Not yet', rx + rw - 4, by + 6.6, { align: 'right' });
  font(c, 'regular', 7.6, BODY);
  doc.text(s.safe_loan.amount > 0
    ? `About ${c.money(s.safe_loan.monthly_payment)} a month for ${s.safe_loan.months} months at ${s.safe_loan.rate_pct}% a month, within 30% of monthly free cash.`
    : 'Money in and out over 6 months does not yet leave room for repayments.', rx + 4, by + 12, { maxWidth: rw - 8 });

  // Key figures
  y = 148;
  const figs: [string, string, boolean][] = [
    ['Sales, last 6 months', c.money(f.sales_6m), false],
    ['Sales, last 12 months', c.money(f.sales_12m), false],
    ['Gross margin', f.gross_margin_pct === null ? 'No sales' : `${f.gross_margin_pct}%`, false],
    ['Free cash a month', c.money(f.free_cash_month), f.free_cash_month < 0],
    ['Average balance, 90 days', c.money(f.avg_balance_90d), false],
    ['Lowest balance, 90 days', c.money(f.lowest_balance_90d), f.lowest_balance_90d < 0],
  ];
  const gw = (CW - 8) / 3;
  figs.forEach(([label, value, bad], i) => {
    const fx = M + (i % 3) * (gw + 4), fy = y + Math.floor(i / 3) * 21;
    doc.setDrawColor(...LINE); doc.setLineWidth(0.3); doc.roundedRect(fx, fy, gw, 17, 2, 2, 'S');
    font(c, 'regular', 7.6, MUTED); doc.text(label, fx + 4, fy + 6);
    font(c, 'bold', 12, bad ? RED : INK); doc.text(value, fx + 4, fy + 13);
  });

  // Sales by month
  y = 198;
  font(c, 'bold', 11); doc.text('Sales by month', M, y);
  font(c, 'regular', 7.6, MUTED); doc.text('Last 12 months, after returns', W - M, y, { align: 'right' });
  const top = y + 6, chartH = 52, axisW = 16;
  const values = s.monthly_sales.map(m => Number(m.sales));
  const max = Math.max(...values, 0);
  const nice = max > 0 ? Math.pow(10, Math.floor(Math.log10(max))) * Math.ceil(max / Math.pow(10, Math.floor(Math.log10(max)))) : 1;
  for (let k = 0; k <= 4; k++) {
    const gy = top + chartH - (chartH * k) / 4;
    doc.setDrawColor(...TRACK); doc.setLineWidth(0.25); doc.line(M + axisW, gy, W - M, gy);
    font(c, 'regular', 6.8, FAINT); doc.text(compactMoney(c, (nice * k) / 4), M + axisW - 2, gy + 1, { align: 'right' });
  }
  const slot = (CW - axisW) / Math.max(values.length, 1);
  values.forEach((v, i) => {
    const h = max > 0 ? (chartH * v) / nice : 0;
    const bx = M + axisW + i * slot + slot * 0.18;
    if (h > 0) { doc.setFillColor(...ACCENT); doc.roundedRect(bx, top + chartH - h, slot * 0.64, h, 0.8, 0.8, 'F'); }
    font(c, 'regular', 6.8, MUTED); doc.text(monthShort(s.monthly_sales[i].month), bx + slot * 0.32, top + chartH + 4.5, { align: 'center' });
  });
  if (max === 0) { font(c, 'regular', 9, MUTED); doc.text('No sales recorded in the last 12 months.', W / 2, top + chartH / 2, { align: 'center' }); }

  // ---------------- page 2 ----------------
  doc.addPage();
  topBar(c);
  font(c, 'semibold', 9, MUTED); doc.text('ProfixBook  |  Financial Passport', M, 13);
  font(c, 'semibold', 9, INK); doc.text(s.business.name, W - M, 13, { align: 'right' });
  doc.setDrawColor(...LINE); doc.line(M, 17, W - M, 17);

  y = 29;
  font(c, 'bold', 13); doc.text('How the score is made', M, y);
  font(c, 'bold', 11, colour); doc.text(`${s.score} / 100, ${s.band}`, W - M, y, { align: 'right' });
  y += 9;
  s.parts.forEach(p => {
    const pts = Number(p.points), share = p.max ? pts / p.max : 0;
    font(c, 'semibold', 9.6, INK); doc.text(p.label, M, y);
    font(c, 'semibold', 8.6, MUTED); doc.text(`${Math.round(pts)} / ${p.max}`, W - M, y, { align: 'right' });
    doc.setFillColor(...TRACK); doc.roundedRect(M, y + 2.4, CW, 2, 1, 1, 'F');
    if (share > 0) { doc.setFillColor(...(share < 0.4 ? RED : share < 0.75 ? AMBER : ACCENT)); doc.roundedRect(M, y + 2.4, CW * share, 2, 1, 1, 'F'); }
    font(c, 'regular', 8.2, MUTED); doc.text(p.detail, M, y + 9);
    y += 17;
  });
  if (s.bank.statements > 0 && s.bank.from && s.bank.to) {
    font(c, 'regular', 8.6, BODY);
    doc.text(doc.splitTextToSize(`Bank evidence: ${s.bank.statements} statement${s.bank.statements === 1 ? '' : 's'} from ${longDate(s.bank.from)} to ${longDate(s.bank.to)}. ${s.bank.matched} of ${s.bank.lines} lines are matched to recorded sales, payments and expenses.`, CW), M, y + 1);
    y += 10;
  }
  font(c, 'regular', 8.6, BODY);
  doc.text(`Owed by customers when signed: ${c.money(f.owed_by_customers)}.`, M, y + 1);

  // Check panel
  y = Math.max(y + 12, 176);
  const VH = 66;
  doc.setDrawColor(...ACCENT); doc.setLineWidth(0.5); doc.roundedRect(M, y, CW, VH, 2.5, 2.5, 'S');
  const qr = await QR.default.toDataURL(input.url, { margin: 1, width: 360, errorCorrectionLevel: 'M', color: { dark: '#0f172a', light: '#ffffff' } });
  doc.addImage(qr, 'PNG', M + 6, y + 8, 46, 46);
  font(c, 'semibold', 7, MUTED); doc.text('Scan to check', M + 29, y + 59, { align: 'center' });
  const tx = M + 60, tw = CW - 66;
  font(c, 'bold', 12.5); doc.text('Check this Passport', tx, y + 10);
  font(c, 'regular', 8.6, BODY);
  const how = doc.splitTextToSize('Scan the code or open the link. The page shows whether these figures are exactly as ProfixBook signed them, and whether the Passport is still valid.', tw);
  doc.text(how, tx, y + 16);
  let ty = y + 16 + how.length * 4 + 2;
  font(c, 'semibold', 8.4, ACCENT_DARK);
  const link = doc.splitTextToSize(input.url, tw);
  doc.textWithLink(link[0], tx, ty, { url: input.url });
  if (link[1]) { ty += 4; doc.textWithLink(link.slice(1).join(''), tx, ty, { url: input.url }); }
  ty += 7;
  font(c, 'semibold', 7.6, MUTED); doc.text('Fingerprint (SHA-256 of the signed figures)', tx, ty);
  doc.setFont('courier', 'normal'); doc.setFontSize(8.4); doc.setTextColor(...INK);
  const groups = input.hash.match(/.{1,4}/g) ?? [];
  doc.text(groups.slice(0, 8).join(' '), tx, ty + 4.6);
  doc.text(groups.slice(8, 16).join(' '), tx, ty + 8.8);

  y += VH + 8;
  font(c, 'semibold', 8.6, RED);
  doc.text(doc.splitTextToSize('If the page says the figures changed, or that the Passport was withdrawn or has expired, do not rely on this document. Ask the business for a new one.', CW), M, y);
  font(c, 'regular', 7.8, MUTED);
  doc.text(doc.splitTextToSize('Shared by the business, with its consent, for this lender to assess a loan. Please do not pass it on for any other purpose.', CW), M, y + 9);

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) { doc.setPage(i); footer(c, i, pages, s.business.name); }

  if (out?.blob) return doc.output('blob');
  doc.save(passportFileName(s.business.name, input.issuedAt));
  return undefined;
}
