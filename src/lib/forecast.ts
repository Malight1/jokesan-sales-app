// Cash ahead (0069): the weekly forecast comes from the server; the
// "can I afford it?" ideas are worked out here, on top, so trying one
// costs nothing. Pure functions, unit tested.

export interface ForecastWeek {
  week: number; from: string; to: string;
  sales_in: number; debts_in: number;
  repeats_out: number; bills_out: number; orders_out: number; other_out: number;
  money_in: number; money_out: number; closing: number;
}
export interface Forecast {
  as_of: string;
  start_cash: number;
  history_weeks: number;
  basis: { sales_week: number; stock_week: number; expenses_week: number; owner_week: number; late_debts: number };
  weeks: ForecastWeek[];
}

export type WhatIf =
  | { id: string; kind: 'loan'; amount: number; ratePct: number; months: number; week: number }
  | { id: string; kind: 'hire'; monthlyPay: number; week: number }
  | { id: string; kind: 'buy'; amount: number; week: number; label?: string }
  | { id: string; kind: 'price'; pct: number };

export interface PlannedWeek extends ForecastWeek {
  extra_in: number;
  extra_out: number;
  base_closing: number;
}

const WEEKS_PER_MONTH = 52 / 12; // 4.33

// Weeks (1-based) a monthly payment lands on, the first a month after `start`.
export function monthlyWeeks(start: number, count: number, horizon: number): number[] {
  const out: number[] = [];
  for (let k = 1; k <= count; k++) {
    const w = start + Math.round(WEEKS_PER_MONTH * k);
    if (w > horizon) break;
    out.push(w);
  }
  return out;
}

// A loan at a flat rate a month on the full amount, the way most small
// business lenders quote it: each month you pay back amount / months
// plus amount x rate.
export function loanMonthly(amount: number, ratePct: number, months: number): number {
  if (amount <= 0 || months <= 0) return 0;
  return amount / months + amount * (ratePct / 100);
}
export function loanTotalCost(amount: number, ratePct: number, months: number): number {
  return amount * (ratePct / 100) * months;
}

export function applyWhatIfs(f: Forecast, ideas: WhatIf[]): PlannedWeek[] {
  const n = f.weeks.length;
  const extraIn = new Array(n + 1).fill(0);
  const extraOut = new Array(n + 1).fill(0);
  for (const w of ideas) {
    if (w.kind === 'loan') {
      const start = clampWeek(w.week, n);
      extraIn[start] += w.amount;
      const pay = loanMonthly(w.amount, w.ratePct, w.months);
      for (const wk of monthlyWeeks(start, w.months, n)) extraOut[wk] += pay;
    } else if (w.kind === 'hire') {
      const start = clampWeek(w.week, n);
      for (const wk of monthlyWeeks(start, 100, n)) extraOut[wk] += w.monthlyPay;
    } else if (w.kind === 'buy') {
      extraOut[clampWeek(w.week, n)] += w.amount;
    } else if (w.kind === 'price') {
      for (let i = 1; i <= n; i++) extraIn[i] += (f.weeks[i - 1].sales_in * w.pct) / 100;
    }
  }
  let bal = f.start_cash;
  return f.weeks.map((wk, idx) => {
    const i = idx + 1;
    const ei = round2(extraIn[i]);
    const eo = round2(extraOut[i]);
    const money_in = round2(wk.money_in + ei);
    const money_out = round2(wk.money_out + eo);
    bal = round2(bal + money_in - money_out);
    return { ...wk, money_in, money_out, extra_in: ei, extra_out: eo, base_closing: wk.closing, closing: bal };
  });
}

export interface Verdict {
  ok: boolean;
  lowest: number;
  lowestWeek: number;
  shortWeek: number | null;   // first week below zero
  shortBy: number;            // how far below zero at the lowest point
  end: number;
}

export function verdict(f: Forecast, weeks: { closing: number }[]): Verdict {
  let lowest = f.start_cash;
  let lowestWeek = 0;
  let shortWeek: number | null = null;
  weeks.forEach((w, idx) => {
    if (w.closing < lowest) { lowest = w.closing; lowestWeek = idx + 1; }
    if (shortWeek === null && w.closing < 0) shortWeek = idx + 1;
  });
  return {
    ok: shortWeek === null,
    lowest,
    lowestWeek,
    shortWeek,
    shortBy: lowest < 0 ? -lowest : 0,
    end: weeks.length ? weeks[weeks.length - 1].closing : f.start_cash,
  };
}

export function describeIdea(w: WhatIf, money: (n: number) => string): string {
  switch (w.kind) {
    case 'loan': return `Loan of ${money(w.amount)} at ${w.ratePct}% a month for ${w.months} month${w.months === 1 ? '' : 's'}`;
    case 'hire': return `Hire someone at ${money(w.monthlyPay)} a month from week ${w.week}`;
    case 'buy': return `${w.label?.trim() || 'Buy something'} for ${money(w.amount)} in week ${w.week}`;
    case 'price': return `Raise prices by ${w.pct}%`;
  }
}

const clampWeek = (w: number, n: number) => Math.min(Math.max(Math.round(w) || 1, 1), n);
const round2 = (x: number) => Math.round(x * 100) / 100;
