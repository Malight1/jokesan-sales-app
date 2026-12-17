import { paymentsBySale, paidByLabel, paidByDetail, methodTotals, matchesMethod, NOT_PAID, OWED } from '../paidBy';

const names: Record<string, string> = { c: 'Cash', t: 'Bank Transfer', p: 'POS' };
const nameOf = (id: string | null) => (id && names[id]) || 'Other';

const pays = [
  { sales_order_id: 's1', amount_paid: 4000, payment_type_id: 'c' },
  { sales_order_id: 's2', amount_paid: 2000, payment_type_id: 'c' },
  { sales_order_id: 's2', amount_paid: 3000, payment_type_id: 't' },
  { sales_order_id: 's3', amount_paid: 500, payment_type_id: 'p' },
  { sales_order_id: 's3', amount_paid: 500, payment_type_id: 'p' },
];

test('groups by sale and method, biggest first', () => {
  const m = paymentsBySale(pays, nameOf);
  expect(paidByLabel(m.get('s1'))).toBe('Cash');
  expect(paidByLabel(m.get('s2'))).toBe('Bank Transfer + Cash');
  expect(m.get('s3')).toEqual([{ name: 'POS', amount: 1000 }]);
  expect(paidByLabel(m.get('s4'))).toBe(NOT_PAID);
});

test('download label shows the split amounts', () => {
  const m = paymentsBySale(pays, nameOf);
  expect(paidByDetail(m.get('s2'), n => '₦' + n)).toBe('Bank Transfer ₦3000 + Cash ₦2000');
  expect(paidByDetail(m.get('s1'), n => '₦' + n)).toBe('Cash');
});

test('totals per method and what is still owed', () => {
  const m = paymentsBySale(pays, nameOf);
  const r = methodTotals([{ id: 's1', balance: 0 }, { id: 's2', balance: 0 }, { id: 's3', balance: 1500 }, { id: 's4', balance: 9000 }], m);
  expect(r.methods).toEqual([
    { name: 'Cash', amount: 6000, sales: 2 },
    { name: 'Bank Transfer', amount: 3000, sales: 1 },
    { name: 'POS', amount: 1000, sales: 1 },
  ]);
  expect(r.owed).toBe(10500);
  expect(r.owedSales).toBe(2);
});

test('filter by method, not paid, or owed', () => {
  const m = paymentsBySale(pays, nameOf);
  expect(matchesMethod(m.get('s2'), 'Cash')).toBe(true);
  expect(matchesMethod(m.get('s3'), 'Cash')).toBe(false);
  expect(matchesMethod(m.get('s4'), NOT_PAID)).toBe(true);
  expect(matchesMethod(m.get('s3'), OWED, 1500)).toBe(true);
  expect(matchesMethod(m.get('s1'), OWED, 0)).toBe(false);
  expect(matchesMethod(m.get('s1'), '')).toBe(true);
});
