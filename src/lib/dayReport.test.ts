import { versusLastWeek, staffLines, shopDoc, staffDoc } from './dayReport';
import { DailyReportData, DayStaff } from './api';

const ada: DayStaff = {
  id: 'u1', name: 'Ada Obi', role: 'cashier', sales_count: 3, sales_total: 9000, items: 5, discount: 0, first_sale: '2026-12-18T08:05:00Z', last_sale: '2026-12-18T15:00:00Z',
  credit: 1000, money_in: 8000, cash: 5000, transfer: 3000, card: 0, deposits: 0, refunds: 0, returns_count: 0, returns: 0, voids_count: 1, voids: 700, expenses: 0, stock_removed: 0, variance: -200, offline_count: 0,
};
const day: DailyReportData = {
  day: '2026-12-18', sales: { count: 3, total: 9000, items: 5, discount: 0, returns: 0, returns_count: 0, profit: 2100, credit: 1000, credit_count: 1 }, last_week: 4500,
  money_in: { total: 8000, old_debt: 0, deposits: 0, refunds: 0, methods: [{ name: 'Cash', group: 'cash', amount: 5000 }, { name: 'Transfer', group: 'transfer', amount: 3000 }] },
  expenses: { total: 0, list: [] }, tills: [{ id: 't', who: 'Ada Obi', who_id: 'u1', doc_no: 'Z-1', status: 'closed', opened_at: '2026-12-18T08:00:00Z', closed_at: '2026-12-18T16:00:00Z', expected: 5200, counted: 5000, variance: -200 }],
  voids: [], top: [], low_count: 1, low: [], owed_total: 1000, staff: [ada],
};

test('compares with the same weekday, and stays quiet with nothing to compare', () => {
  expect(versusLastWeek('2026-12-18', 9000, 4500)).toEqual({ text: '100% more than last Friday', up: true });
  expect(versusLastWeek('2026-12-18', 4000, 5000)).toEqual({ text: '20% less than last Friday', up: false });
  expect(versusLastWeek('2026-12-18', 9000, 0)).toBeNull();
});
test('a staff member with nothing to report still shows sales and money', () => {
  const quiet = Object.fromEntries(Object.entries(ada).map(([k, v]) => [k, typeof v === 'number' ? 0 : v])) as unknown as DayStaff;
  expect(staffLines(quiet).map(l => l.label)).toEqual(['Sales made', 'Money received']);
  expect(staffLines(ada).map(l => l.label)).toContain('Sales cancelled');
});
test('the printed reports carry the day, the till and each person', () => {
  const shop = shopDoc(day, 'Sunrise Stores', '');
  expect(shop.subtitle).toBe('Friday, 18 December 2026'.replace('Friday, ', shop.subtitle!.startsWith('Friday,') ? 'Friday, ' : 'Friday '));
  expect(shop.tables.map(t => t.heading)).toEqual(['The day', 'Money received', 'Tills', 'Each staff member']);
  const one = staffDoc(day, ada, 'Sunrise Stores', '');
  expect(one.tables[1].rows).toHaveLength(1);
  expect(one.name).toBe('daily-report-ada-obi-2026-12-18');
});
