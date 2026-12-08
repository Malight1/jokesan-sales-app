import { matchesQuery, matchScore } from '../fuzzy';
import { daysLeft, daysLeftText } from '../stockDays';
import { groupBySupplier, reorderMessage } from '../reorderMessage';
import type { ReorderSuggestion } from '../api';

describe('fuzzy search', () => {
  test('every word must appear, in any order, ignoring case and accents', () => {
    expect(matchesQuery('Bola Adeyemi · Bola Supermarket', 'super bola')).toBe(true);
    expect(matchesQuery('Café Lagos', 'cafe')).toBe(true);
    expect(matchesQuery('Bola Adeyemi', 'bola musa')).toBe(false);
  });
  test('digits match a phone however it was typed', () => {
    expect(matchesQuery('Musa 0803-123-4567', '0803 1234')).toBe(true);
    expect(matchesQuery('Musa 0803-123-4567', '0803 99')).toBe(false);
  });
  test('a label starting with the query ranks above one that only contains it', () => {
    expect(matchScore('Sales Orders', 'sal')).toBeGreaterThan(matchScore('Point of Sale', 'sal'));
    expect(matchScore('Point of Sale', 'sal')).toBeGreaterThan(matchScore('Bank & Cash', 'sal'));
  });
});

describe('days of stock left', () => {
  test('shelf divided by daily sales, rounded down', () => {
    expect(daysLeft(30, 4)).toEqual({ days: 7, tone: 'low' });
    expect(daysLeft(100, 4)).toEqual({ days: 25, tone: 'ok' });
  });
  test('nothing on the shelf, or nothing selling', () => {
    expect(daysLeftText(daysLeft(0, 3))).toBe('None left');
    expect(daysLeftText(daysLeft(12, 0))).toBe('No sales yet');
    expect(daysLeftText(daysLeft(5000, 1))).toBe('Over a year');
    expect(daysLeftText(daysLeft(1, 1))).toBe('1 day');
  });
});

const sug = (over: Partial<ReorderSuggestion>): ReorderSuggestion => ({
  product_kind: 'finished_good', product_id: 'p', name: 'Item', unit: 'pcs', branch_id: 'b',
  daily_usage: 1, daily_stddev: 0, on_hand: 0, on_order: 0, lead_time_days: 3,
  supplier_id: null, supplier_name: null, safety_stock: 0, reorder_point: 0, cover_days: 14,
  suggested_qty: 5, reason: '', ...over,
});

describe('reorder list for WhatsApp', () => {
  const rows = [
    sug({ product_id: '1', name: 'Peak Milk', unit: 'tins', suggested_qty: 24, supplier_id: 's2', supplier_name: 'Zed Foods' }),
    sug({ product_id: '2', name: 'Indomie', unit: 'cartons', suggested_qty: 3, supplier_id: 's1', supplier_name: 'Ade Wholesale' }),
    sug({ product_id: '3', name: 'Sugar', suggested_qty: 2 }),
    sug({ product_id: '4', name: 'Milo', suggested_qty: 6, supplier_id: 's2', supplier_name: 'Zed Foods' }),
    sug({ product_id: '5', name: 'Not needed', suggested_qty: 0, supplier_id: 's1', supplier_name: 'Ade Wholesale' }),
  ];
  test('one group per supplier, A to Z, with no-supplier items last and zero buys left out', () => {
    const g = groupBySupplier(rows);
    expect(g.map(x => x.supplierName)).toEqual(['Ade Wholesale', 'Zed Foods', 'No supplier yet']);
    expect(g[0].items.map(i => i.name)).toEqual(['Indomie']);
    expect(g[1].items.map(i => i.name)).toEqual(['Peak Milk', 'Milo']);
  });
  test('the message names the supplier, the shop, and each quantity', () => {
    const msg = reorderMessage(groupBySupplier(rows)[1], 'Mama Put Stores');
    expect(msg).toContain('Hello Zed Foods, this is Mama Put Stores.');
    expect(msg).toContain('• 24 tins of Peak Milk');
    expect(msg).toContain('• 6 pcs of Milo');
    expect(msg).toContain('confirm the price');
  });
});
