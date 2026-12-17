import { briefActions, briefHeadline, briefPrintHtml, BriefData } from '../brief';

const base = (over: Partial<BriefData> = {}): BriefData => ({
  week_start: '2026-11-30', week_end: '2026-12-06', this_monday: '2026-12-07',
  last: { sales: 500000, profit: 150000, count: 40 },
  prev: { sales: 500000, profit: 150000, count: 38 },
  top: [{ name: 'Peak Milk', revenue: 90000, before: 60000 }],
  fallers: [],
  overdue: { total: 0, customers: 0, over_30: 0 },
  bills_week: { total: 0, count: 0 },
  running_out: [], running_out_count: 0, expiring: 0,
  ...over,
});

test('a quiet week has no actions and says so', () => {
  const b = base();
  expect(briefActions(b)).toEqual([]);
  const html = briefPrintHtml(b, [], 'Mama Put & Sons');
  expect(html).toContain('Nothing urgent this week');
  expect(html).toContain('Mama Put &amp; Sons');
});

test('never more than three, ranked, each with its number', () => {
  const b = base({
    overdue: { total: 184000, customers: 3, over_30: 50000 },
    running_out: [{ name: 'Indomie', qty: 4, per_day: 2, days_left: 2 }], running_out_count: 1,
    bills_week: { total: 70000, count: 2 },
    expiring: 2,
    bank_lines: 9,
    cash: { start: 100000, lowest: -40000, lowest_week: 5 },
  });
  const a = briefActions(b);
  expect(a).toHaveLength(3);
  expect(a[0].id).toBe('cash');
  expect(a[0].figure).toBe('−₦40,000');
  expect(a.map(x => x.id)).toContain('debts');
  expect(a.find(x => x.id === 'debts')!.title).toBe('Chase ₦184,000 from 3 customers who are late');
});

test('a sales drop of 15% or more names the products that fell', () => {
  const b = base({
    last: { sales: 300000, profit: 90000, count: 20 },
    fallers: [{ name: 'Milo', revenue: 10000, before: 60000 }],
  });
  const a = briefActions(b);
  expect(a[0].id).toBe('sales-down');
  expect(a[0].because).toContain('Sales fell 40%');
  expect(a[0].title).toContain('Milo');
});

test('a slipping margin is flagged with both percentages', () => {
  const b = base({ last: { sales: 500000, profit: 100000, count: 40 } });
  const m = briefActions(b).find(x => x.id === 'margin')!;
  expect(m.because).toContain('20%');
  expect(m.because).toContain('30%');
});

test('the headline compares with the week before', () => {
  expect(briefHeadline(base({ last: { sales: 600000, profit: 0, count: 41 } }))).toBe('₦600,000 sales last week from 41 sales, up 20% on the week before.');
});
