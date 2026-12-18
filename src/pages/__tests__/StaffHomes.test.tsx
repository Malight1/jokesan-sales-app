import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DashboardView } from '../Dashboard';
import { cashierFixture, inventoryFixture } from '../../dev/dashboardFixtures';

jest.mock('../../lib/supabase', () => ({ supabase: { rpc: jest.fn(), from: jest.fn() } }));
jest.mock('../../lib/AuthContext', () => ({ useAuth: () => ({ profile: { full_name: 'Ada Obi' }, tenant: { business_type: 'retail' } }) }));
jest.mock('../../lib/ToastContext', () => ({ useToast: () => ({ success: jest.fn(), error: jest.fn(), info: jest.fn() }) }));

const show = (d: any) => render(<MemoryRouter><DashboardView d={d} onRefresh={() => {}} /></MemoryRouter>);

it('gives a shop sales person their own home, with nothing they cannot open', () => {
  show({ ...cashierFixture, business_type: 'retail' });
  expect(screen.getByRole('heading', { name: 'You have sold today' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /New sale/ })).toHaveAttribute('href', '/pos');
  expect(screen.queryByRole('link', { name: 'Buy' })).not.toBeInTheDocument();
});

it('gives a shop stock keeper receiving, never production', () => {
  show({ ...inventoryFixture, business_type: 'retail' });
  expect(screen.getByRole('link', { name: /Receive stock/ })).toHaveAttribute('href', '/purchases?open=buy-stock');
  expect(screen.queryByText(/Record production/)).not.toBeInTheDocument();
});

it('keeps the production screen for a factory stock keeper', () => {
  show({ ...inventoryFixture, business_type: 'manufacturing' });
  expect(screen.getByRole('link', { name: /Record production/ })).toBeInTheDocument();
});
