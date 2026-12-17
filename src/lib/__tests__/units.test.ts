import { pluralUnit, qtyWithUnit } from '../units';

test('plurals for counts other than one', () => {
  expect(pluralUnit('bottle', 9)).toBe('bottles');
  expect(pluralUnit('bottle', 1)).toBe('bottle');
  expect(pluralUnit('box', 3)).toBe('boxes');
  expect(pluralUnit('loaf', 2)).toBe('loaves');
  expect(pluralUnit('battery', 4)).toBe('batteries');
  expect(pluralUnit('crates', 4)).toBe('crates');
  expect(pluralUnit('Carton', 0)).toBe('Cartons');
});
test('measurements stay as typed', () => {
  expect(pluralUnit('kg', 5)).toBe('kg');
  expect(pluralUnit('ml', 500)).toBe('ml');
  expect(pluralUnit('50kg bag', 2)).toBe('50kg bag');
  expect(qtyWithUnit(2.5, 'kg')).toBe('2.5 kg');
  expect(qtyWithUnit(9, 'bottle')).toBe('9 bottles');
  expect(qtyWithUnit(3, null)).toBe('3');
});
