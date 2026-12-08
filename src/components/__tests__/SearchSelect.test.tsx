import React, { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import SearchSelect from '../SearchSelect';

const people = [
  { value: 'c3', label: 'Zainab Bello', hint: '0809 000 1111' },
  { value: 'c1', label: 'Bola Adeyemi · Bola Supermarket', hint: '08031234567' },
  { value: 'c2', label: 'chinedu Okafor', hint: '08051112222' },
];

function Harness({ onCreate }: { onCreate?: (q: string) => void }) {
  const [v, setV] = useState('');
  return (
    <>
      <SearchSelect id="cust" aria-label="Customer" value={v} onChange={setV} options={people} noun="customer"
                    emptyLabel="Walk-in customer" createLabel={onCreate ? q => `Add ${q}` : undefined} onCreate={onCreate} />
      <span data-testid="picked">{v}</span>
    </>
  );
}

const rows = () => screen.getAllByRole('option').map(o => o.querySelector('.ss-label')!.textContent);

test('lists customers A to Z, with walk-in first', () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole('combobox'));
  expect(rows()).toEqual(['Walk-in customer', 'Bola Adeyemi · Bola Supermarket', 'chinedu Okafor', 'Zainab Bello']);
});

test('finds a customer by part of the name, the company or the phone number', () => {
  render(<Harness />);
  const box = screen.getByRole('combobox');
  fireEvent.change(box, { target: { value: 'supermarket' } });
  expect(rows()).toEqual(['Bola Adeyemi · Bola Supermarket']);
  fireEvent.change(box, { target: { value: '0805 111' } });
  expect(rows()).toEqual(['chinedu Okafor']);
  fireEvent.change(box, { target: { value: 'nobody' } });
  expect(screen.getByRole('status').textContent).toMatch(/No customer matches/);
});

test('arrow keys and Enter pick a customer, and the clear button goes back to walk-in', () => {
  render(<Harness />);
  const box = screen.getByRole('combobox');
  fireEvent.change(box, { target: { value: 'z' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  expect(screen.getByTestId('picked').textContent).toBe('c3');
  expect((box as HTMLInputElement).value).toBe('Zainab Bello');
  fireEvent.click(screen.getByRole('button', { name: /Clear/ }));
  expect(screen.getByTestId('picked').textContent).toBe('');
});

test('Escape closes the list without picking anything', () => {
  render(<Harness />);
  const box = screen.getByRole('combobox');
  fireEvent.keyDown(box, { key: 'ArrowDown' });
  expect(screen.getByRole('listbox')).toBeTruthy();
  fireEvent.keyDown(box, { key: 'Escape' });
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(screen.getByTestId('picked').textContent).toBe('');
});

test('offers to add a new customer with what was typed', () => {
  const onCreate = jest.fn();
  render(<Harness onCreate={onCreate} />);
  const box = screen.getByRole('combobox');
  fireEvent.change(box, { target: { value: 'Ngozi' } });
  fireEvent.click(screen.getByText('Add Ngozi'));
  expect(onCreate).toHaveBeenCalledWith('Ngozi');
});
