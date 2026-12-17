// The Monday brief: three things to do this week, each tied to the number
// it came from. weekly_brief() (0070) supplies the numbers; these plain
// rules pick and word the actions, so the brief works without any AI and
// every line can be checked.
import { naira } from './money';

export interface BriefData {
  week_start: string;
  week_end: string;
  this_monday: string;
  last: { sales: number; profit: number; count: number };
  prev: { sales: number; profit: number; count: number };
  top: { name: string; revenue: number; before: number }[];
  fallers: { name: string; revenue: number; before: number }[];
  overdue: { total: number; customers: number; over_30: number };
  bills_week: { total: number; count: number };
  running_out: { name: string; qty: number; per_day: number; days_left: number }[];
  running_out_count: number;
  expiring: number;
  bank_lines?: number;
  cash?: { start: number; lowest: number; lowest_week: number };
}

export interface BriefAction {
  id: string;
  title: string;       // what to do
  because: string;     // the number behind it
  figure: string;      // the headline number, shown big
  to: string;          // where to do it
  cta: string;         // button text
  tone: 'urgent' | 'money' | 'stock' | 'growth' | 'check';
  score: number;
}

const pct = (a: number, b: number) => (b > 0 ? Math.round(((a - b) / b) * 100) : null);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (names: string[]) =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

export function salesChange(b: BriefData): number | null {
  return pct(b.last.sales, b.prev.sales);
}

export function margin(s: { sales: number; profit: number }): number | null {
  return s.sales > 0 ? Math.round((s.profit / s.sales) * 1000) / 10 : null;
}

export function briefActions(b: BriefData): BriefAction[] {
  const out: BriefAction[] = [];
  const weekly = Math.max(b.last.sales, b.prev.sales, 1);

  if (b.cash && b.cash.lowest < 0) {
    out.push({
      id: 'cash', tone: 'urgent', score: 300,
      title: `Plan for week ${b.cash.lowest_week}: money could run short`,
      because: `At the current pace your bank and cash fall to ${naira(b.cash.lowest)} in week ${b.cash.lowest_week}. Chase debts, delay a big buy, or line up a loan now.`,
      figure: naira(b.cash.lowest),
      to: '/reports/cash-ahead', cta: 'See cash ahead',
    });
  }

  if (b.overdue.total > 0) {
    out.push({
      id: 'debts', tone: 'money', score: 100 + Math.min(150, (b.overdue.total / weekly) * 60),
      title: `Chase ${naira(b.overdue.total)} from ${plural(b.overdue.customers, 'customer')} who are late`,
      because: b.overdue.over_30 > 0
        ? `${naira(b.overdue.over_30)} of it is over 30 days late. The longer it waits, the harder it is to collect.`
        : `That is ${Math.round((b.overdue.total / weekly) * 100)}% of a week's sales sitting with customers.`,
      figure: naira(b.overdue.total),
      to: '/reports/debtors', cta: 'See who owes',
    });
  }

  if (b.running_out_count > 0 && b.running_out.length > 0) {
    const first = b.running_out[0];
    const names = b.running_out.slice(0, 3).map(r => r.name);
    out.push({
      id: 'restock', tone: 'stock', score: 90 + b.running_out_count * 8 + (first.days_left <= 2 ? 40 : 0),
      title: b.running_out_count === 1 ? `Restock ${first.name}` : `Restock ${list(names)}${b.running_out_count > 3 ? ` and ${b.running_out_count - 3} more` : ''}`,
      because: first.days_left <= 0
        ? `${first.name} has run out. It sells about ${first.per_day} a day, so every day without it is lost sales.`
        : `${first.name} has about ${plural(first.days_left, 'day')} left at ${first.per_day} a day. Order now so the shelf isn't empty.`,
      figure: first.days_left <= 0 ? 'Out' : plural(first.days_left, 'day'),
      to: '/insights', cta: 'See what to reorder',
    });
  }

  const change = salesChange(b);
  if (change !== null && change <= -15) {
    const fall = b.fallers.map(f => f.name);
    out.push({
      id: 'sales-down', tone: 'growth', score: 70 + Math.min(80, -change),
      title: fall.length ? `Find out why ${list(fall.slice(0, 2))} sold less` : 'Find out why sales slowed',
      because: `Sales fell ${-change}% last week: ${naira(b.last.sales)} against ${naira(b.prev.sales)} the week before.`,
      figure: `${change}%`,
      to: '/reports/sales', cta: 'Open sales report',
    });
  } else if (change !== null && change >= 15 && b.top.length > 0) {
    out.push({
      id: 'sales-up', tone: 'growth', score: 45,
      title: `Keep ${b.top[0].name} in stock, it is selling`,
      because: `Sales rose ${change}% last week to ${naira(b.last.sales)}. ${b.top[0].name} brought in ${naira(b.top[0].revenue)}.`,
      figure: `+${change}%`,
      to: '/reports/products', cta: 'See best sellers',
    });
  }

  const mNow = margin(b.last);
  const mBefore = margin(b.prev);
  if (mNow !== null && mBefore !== null && mBefore - mNow >= 5) {
    out.push({
      id: 'margin', tone: 'growth', score: 75 + (mBefore - mNow) * 2,
      title: 'Check your prices: profit per sale slipped',
      because: `You kept ${mNow}% of each naira sold last week, down from ${mBefore}%. A supplier price may have gone up, or discounts crept in.`,
      figure: `${mNow}%`,
      to: '/reports/products', cta: 'See product profit',
    });
  }

  if (b.bills_week.count > 0) {
    out.push({
      id: 'bills', tone: 'money', score: 60 + Math.min(40, (b.bills_week.total / weekly) * 20),
      title: `Pay ${naira(b.bills_week.total)} to suppliers this week`,
      because: `${plural(b.bills_week.count, 'bill')} ${b.bills_week.count === 1 ? 'is' : 'are'} due by Sunday or already late. Paying on time keeps your credit with them.`,
      figure: naira(b.bills_week.total),
      to: '/purchases', cta: 'See bills',
    });
  }

  if (b.expiring > 0) {
    out.push({
      id: 'expiry', tone: 'stock', score: 55 + b.expiring * 3,
      title: `Sell or return ${plural(b.expiring, 'batch', 'batches')} before they expire`,
      because: `${plural(b.expiring, 'batch', 'batches')} expire within 14 days. Put them in front, discount them, or send them back.`,
      figure: String(b.expiring),
      to: '/batches', cta: 'See batches',
    });
  }

  if (b.bank_lines && b.bank_lines > 0) {
    out.push({
      id: 'bank', tone: 'check', score: 40 + Math.min(30, b.bank_lines),
      title: `Match ${plural(b.bank_lines, 'bank line')} to your records`,
      because: 'Until they match, your bank balance in ProfixBook may not agree with the bank.',
      figure: String(b.bank_lines),
      to: '/money', cta: 'Check statement',
    });
  }

  return out.sort((a, b2) => b2.score - a.score).slice(0, 3);
}

export function briefHeadline(b: BriefData): string {
  const change = salesChange(b);
  const base = `${naira(b.last.sales)} sales last week from ${plural(b.last.count, 'sale')}`;
  if (change === null) return base + '.';
  if (change === 0) return `${base}, the same as the week before.`;
  return `${base}, ${change > 0 ? 'up' : 'down'} ${Math.abs(change)}% on the week before.`;
}

const esc = (t: string) => t.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const longDate = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/**
 * The brief as a one-page A4 document, for Print or Save as PDF. Plain and
 * printable: business name, the week, the headline, then each action with
 * its number.
 */
export function briefPrintHtml(b: BriefData, actions: BriefAction[], business: string | null | undefined): string {
  const items = actions.length
    ? actions.map((a, i) => `
      <li>
        <span class="n">${i + 1}</span>
        <div class="body"><h3>${esc(a.title)}</h3><p>${esc(a.because)}</p></div>
        <strong class="fig">${esc(a.figure)}</strong>
      </li>`).join('')
    : '<li class="clear"><div class="body"><p>Nothing urgent this week. No late debts, nothing running out, no bills due. Keep recording every sale and expense.</p></div></li>';
  return `<!doctype html><html><head><meta charset="utf-8"><title>Monday brief, ${esc(longDate(b.this_monday))}</title>
<style>
  @page { size: A4; margin: 18mm 16mm; }
  * { box-sizing: border-box; }
  html { background: #fff; }
  body { margin: 0; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; font-family: "Plus Jakarta Sans", -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #0f172a; font-size: 11pt; line-height: 1.5; }
  header { display: flex; justify-content: space-between; align-items: flex-end; padding-bottom: 10pt; border-bottom: 2px solid #2563eb; }
  .biz { font-size: 10pt; color: #475569; font-weight: 600; }
  h1 { margin: 2pt 0 0; font-size: 20pt; letter-spacing: -0.01em; }
  .week { text-align: right; font-size: 10pt; color: #475569; }
  .headline { margin: 14pt 0 16pt; font-size: 11.5pt; }
  ol { list-style: none; margin: 0; padding: 0; }
  li { display: flex; gap: 12pt; align-items: flex-start; padding: 12pt 0; border-bottom: 1px solid #e2e8f0; break-inside: avoid; }
  .n { flex: none; width: 20pt; height: 20pt; border-radius: 50%; background: #0f172a; color: #fff; font-weight: 700; font-size: 10pt; display: flex; align-items: center; justify-content: center; }
  .body { flex: 1; }
  h3 { margin: 0 0 2pt; font-size: 12pt; }
  p { margin: 0; color: #334155; }
  .fig { flex: none; font-size: 13pt; white-space: nowrap; }
  footer { margin-top: 18pt; font-size: 9pt; color: #64748b; }
</style></head><body>
  <header>
    <div>${business ? `<div class="biz">${esc(business)}</div>` : ''}<h1>Monday brief</h1></div>
    <div class="week">Week of ${esc(longDate(b.week_start))}<br>to ${esc(longDate(b.week_end))}</div>
  </header>
  <p class="headline">${esc(briefHeadline(b))}</p>
  <ol>${items}</ol>
  <footer>Made by ProfixBook on ${esc(longDate(new Date().toISOString().slice(0, 10)))}. Figures are from your own records.</footer>
</body></html>`;
}
