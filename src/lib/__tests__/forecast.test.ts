import { applyWhatIfs, verdict, loanMonthly, loanTotalCost, monthlyWeeks, Forecast } from '../forecast';

const week = (i: number, inn: number, out: number, sales = inn) => ({
  week: i, from: `2026-12-${String(i).padStart(2, '0')}`, to: '', sales_in: sales, debts_in: inn - sales,
  repeats_out: 0, bills_out: 0, orders_out: 0, other_out: out, money_in: inn, money_out: out, closing: 0,
});
function forecast(start: number, weeks: [number, number][]): Forecast {
  let bal = start;
  return {
    as_of: '2026-12-08', start_cash: start, history_weeks: 8,
    basis: { sales_week: 0, stock_week: 0, expenses_week: 0, owner_week: 0, late_debts: 0 },
    weeks: weeks.map(([i, o], idx) => { bal += i - o; return { ...week(idx + 1, i, o), closing: bal }; }),
  };
}

test('a 4% a month loan: flat interest on the full amount', () => {
  expect(loanMonthly(500000, 4, 6)).toBeCloseTo(103333.33, 1);
  expect(loanTotalCost(500000, 4, 6)).toBe(120000);
});

test('monthly payments land about every 4 to 5 weeks', () => {
  expect(monthlyWeeks(1, 3, 13)).toEqual([5, 10, 14].filter(w => w <= 13));
});

test('with no ideas the plan is the forecast', () => {
  const f = forecast(100000, Array(13).fill([50000, 40000]));
  const p = applyWhatIfs(f, []);
  expect(p[12].closing).toBe(230000);
  expect(p.every(w => w.closing === w.base_closing)).toBe(true);
});

test('a loan adds money in at once and repayments later', () => {
  const f = forecast(0, Array(13).fill([10000, 10000]));
  const p = applyWhatIfs(f, [{ id: 'a', kind: 'loan', amount: 300000, ratePct: 4, months: 3, week: 1 }]);
  expect(p[0].extra_in).toBe(300000);
  const repaid = p.reduce((s, w) => s + w.extra_out, 0);
  // 2 of 3 repayments fall inside 13 weeks (weeks 5 and 10)
  expect(repaid).toBeCloseTo(2 * (100000 + 12000), 1);
});

test('a big buy can push the balance below zero, and the verdict says when', () => {
  const f = forecast(200000, Array(13).fill([30000, 30000]));
  const p = applyWhatIfs(f, [{ id: 'b', kind: 'buy', amount: 450000, week: 2 }]);
  const v = verdict(f, p);
  expect(v.ok).toBe(false);
  expect(v.shortWeek).toBe(2);
  expect(v.shortBy).toBe(250000);
});

test('raising prices adds that share of the weekly sales', () => {
  const f = forecast(0, Array(13).fill([100000, 100000]));
  const p = applyWhatIfs(f, [{ id: 'c', kind: 'price', pct: 10 }]);
  expect(p[0].extra_in).toBe(10000);
  expect(p[12].closing).toBe(130000);
});

test('hiring adds the monthly pay each month', () => {
  const f = forecast(500000, Array(13).fill([0, 0]));
  const p = applyWhatIfs(f, [{ id: 'd', kind: 'hire', monthlyPay: 60000, week: 1 }]);
  expect(p.filter(w => w.extra_out === 60000).map(w => w.week)).toEqual([5, 10]);
});
