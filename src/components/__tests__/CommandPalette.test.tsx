import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { LayoutDashboard, ShoppingCart } from 'lucide-react';
import CommandPalette from '../CommandPalette';

jest.mock('../../lib/api', () => ({
  customers: { list: () => Promise.resolve([{ id: 'c1', first_name: 'Bola', last_name: 'Adeyemi', company_store: null, phone: '08031234567' }]) },
  finishedGoods: { list: () => Promise.resolve([{ id: 'g1', name: 'Peak Milk', barcode: null }]) },
  suppliers: { list: () => Promise.resolve([]) },
  materials: { list: () => Promise.resolve([]) },
}));

function Where() { const l = useLocation(); return <span data-testid="where">{l.pathname + l.search}</span>; }

const pages = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, section: 'Overview' },
  { to: '/sales', label: 'Sales Orders', icon: ShoppingCart, section: 'Sales' },
];

function setup(onClose = jest.fn()) {
  render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <CommandPalette role="admin" retail={false} pages={pages} open onClose={onClose} />
      <Routes><Route path="*" element={<Where />} /></Routes>
    </MemoryRouter>);
  return { onClose, input: screen.getByRole('combobox') };
}

test('with nothing typed it offers actions first', () => {
  setup();
  const opts = screen.getAllByRole('option');
  expect(opts[0]).toHaveTextContent('New sale');
});

test('typing finds a customer and Enter opens it on the customer list', async () => {
  const { input, onClose } = setup();
  fireEvent.change(input, { target: { value: 'adeyemi' } });
  await waitFor(() => expect(screen.getByText('Bola Adeyemi')).toBeInTheDocument());
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(onClose).toHaveBeenCalled();
  expect(screen.getByTestId('where').textContent).toBe('/customers?find=Bola%20Adeyemi');
});

test('arrow keys move the highlight and Escape closes', () => {
  const { input, onClose } = setup();
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(onClose).toHaveBeenCalled();
});

test('a role only sees the actions it may use', () => {
  render(
    <MemoryRouter>
      <CommandPalette role="inventory" retail={false} pages={[]} open onClose={() => {}} />
    </MemoryRouter>);
  const labels = screen.getAllByRole('option').map(o => o.textContent);
  expect(labels.some(l => l?.includes('New sale'))).toBe(false);
  expect(labels.some(l => l?.includes('Order stock'))).toBe(true);
});
