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

export function briefWhatsApp(b: BriefData, actions: BriefAction[], business: string | null | undefined, link: string): string {
  const when = new Date(b.this_monday + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
  const lines = [
    `*ProfixBook Monday brief*${business ? ` for ${business}` : ''}, ${when}`,
    '',
    briefHeadline(b),
    '',
    ...(actions.length
      ? actions.map((a, i) => `${i + 1}. *${a.title}*\n   ${a.because}`)
      : ['Nothing urgent this week. Keep recording every sale and expense.']),
    '',
    `Open ProfixBook: ${link}`,
  ];
  return lines.join('\n');
}
