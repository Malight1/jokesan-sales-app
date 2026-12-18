import { readPending, writePending, settle, summarise } from './countQueue';

beforeEach(() => localStorage.clear());

test('figures not yet sent survive a reload, and the key goes once all are sent', () => {
  writePending('c1', { a: 4, b: null });
  expect(readPending('c1')).toEqual({ a: 4, b: null });
  expect(readPending('c2')).toEqual({});
  writePending('c1', {});
  expect(localStorage.length).toBe(0);
});
test('a figure retyped while the old one was being sent is kept', () => {
  expect(settle({ a: 9 }, 'a', 4)).toEqual({ a: 9 });
  expect(settle({ a: 4, b: 1 }, 'a', 4)).toEqual({ b: 1 });
});
test('the biggest loss comes first, and each side is worth what it cost', () => {
  const line = (name: string, expected: number, counted: number, unit_cost: number) => ({ product_id: name, name, unit: 'pcs', expected, counted, unit_cost });
  const s = summarise([line('Soap', 10, 8, 100), line('Milk', 10, 9, 900), line('Rice', 5, 5, 1), line('Salt', 2, 4, 50)]);
  expect(s.short.map(l => l.name)).toEqual(['Milk', 'Soap']);
  expect([s.shortValue, s.overValue, s.match]).toEqual([1100, 100, 1]);
});
