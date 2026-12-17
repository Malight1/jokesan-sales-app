import React, { useState } from 'react';
import { ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import { stock, materials as materialsApi, finishedGoods as goodsApi, StockMovement as Movement, Material, FinishedGood } from '../lib/api';
import { useQuery } from '../lib/hooks';
import DataTable, { Column } from '../components/DataTable';
import StockViews from '../components/StockViews';
import { useBranches } from '../lib/useBranches';
import { useAuth } from '../lib/AuthContext';
import { isRetail, label } from '../retail';
import { pluralUnit } from '../lib/units';

// What happened, in words a shop owner uses. Production is "made" when
// stock goes up (a product) and "used" when it goes down (a material).
const what = (m: Movement) =>
  m.movement_type === 'PRODUCTION' ? (m.quantity < 0 ? 'Used in production' : 'Made')
  : m.movement_type === 'TRANSFER' ? (m.quantity < 0 ? 'Transfer out' : 'Transfer in')
  : ({ PURCHASE: 'Bought in', SALE: 'Sold', ADJUSTMENT: 'Adjusted', RETURN: 'Customer return', SUPPLIER_RETURN: 'Sent back to supplier' } as Record<string, string>)[m.movement_type]
    ?? m.movement_type;

const VIEW_TYPES: Record<string, string[]> = {
  sales: ['SALE', 'RETURN'], purchases: ['PURCHASE', 'SUPPLIER_RETURN'], production: ['PRODUCTION'],
  adjustments: ['ADJUSTMENT'], transfers: ['TRANSFER'],
};

export default function StockMovement() {
  const { data: rows, loading, error, refetch } = useQuery<Movement[]>(() => stock.movements(500), []);
  // Staff only receive their own branch's rows (RLS, migration 0020); admin
  // and accounts see every branch, so label them.
  const { multi, nameOf } = useBranches();
  const { tenant } = useAuth();
  const retail = isRetail(tenant);
  const { data: materials } = useQuery<Material[]>(() => materialsApi.list(), []);
  const { data: goods } = useQuery<FinishedGood[]>(() => goodsApi.list(), []);
  const [view, setView] = useState('all');

  const item = (m: Movement) => m.product_kind === 'material'
    ? materials?.find(x => x.id === m.product_id)
    : goods?.find(x => x.id === m.product_id);
  const productName = (m: Movement) => item(m)?.name ?? (m.product_kind === 'material' ? 'Material' : 'Product');
  const unitOf = (m: Movement) => item(m)?.unit ?? '';

  const fmtDate = (s: string) => new Date(s).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  const all = rows ?? [];
  const count = (k: string) => all.filter(m => VIEW_TYPES[k].includes(m.movement_type)).length;
  const VIEWS = [
    { key: 'all', label: 'Everything', count: all.length },
    { key: 'sales', label: 'Sales', count: count('sales') },
    { key: 'purchases', label: 'Purchases', count: count('purchases') },
    ...(!retail ? [{ key: 'production', label: 'Production', count: count('production') }] : []),
    { key: 'adjustments', label: 'Adjustments', count: count('adjustments') },
    ...(multi ? [{ key: 'transfers', label: 'Transfers', count: count('transfers') }] : []),
  ];
  const shown = rows ? rows.filter(m => view === 'all' || VIEW_TYPES[view]?.includes(m.movement_type)) : rows;

  const columns: Column<Movement>[] = [
    { key: 'created_at', header: 'When', value: m => m.created_at, render: m => <span className="nowrap">{fmtDate(m.created_at)}</span> },
    { key: 'item', header: 'Item', value: m => productName(m),
      render: m => (
        <span className="item-cell">
          <strong>{productName(m)}</strong>
          <small>{m.product_kind === 'material' ? 'Raw material' : label(retail, 'Finished good', 'Product')}</small>
        </span>
      ) },
    { key: 'movement_type', header: 'What happened', value: m => what(m),
      render: m => (
        <span className={`mv-what ${m.quantity < 0 ? 'is-out' : 'is-in'}`}>
          {m.quantity < 0 ? <ArrowUpRight size={14} aria-hidden="true" /> : <ArrowDownLeft size={14} aria-hidden="true" />}
          {what(m)}
        </span>
      ) },
    ...(multi ? [{ key: 'branch', header: 'Branch', value: (m: Movement) => nameOf(m.branch_id) } as Column<Movement>] : []),
    { key: 'quantity', header: 'Change', align: 'right', value: m => m.quantity,
      render: m => (
        <span className={`mv-qty ${m.quantity < 0 ? 'is-out' : 'is-in'}`}>
          {m.quantity > 0 ? '+' : '−'}{Math.abs(m.quantity).toLocaleString()} <small>{pluralUnit(unitOf(m), Math.abs(m.quantity))}</small>
        </span>
      ) },
  ];

  return (
    <div>
      <div className="page-header">
        <div className="page-title">
          <h1>Stock Movement</h1>
          <p>Every time stock went in or out, newest first{rows && rows.length >= 500 ? ' (last 500 changes)' : ''}</p>
        </div>
      </div>

      <DataTable
        columns={columns}
        rows={shown}
        views={rows && rows.length > 0 ? <StockViews views={VIEWS} value={view} onChange={setView} label="Show changes" /> : null}
        loading={loading}
        error={error}
        onRetry={refetch}
        getRowKey={m => m.id}
        mobileRow={m => (
          <>
            <span className="dt-m-main"><strong>{productName(m)}</strong><small>{what(m)} · {fmtDate(m.created_at)}</small></span>
            <span className="dt-m-side">
              <span className={`mv-qty ${m.quantity < 0 ? 'is-out' : 'is-in'}`}>
                {m.quantity > 0 ? '+' : '−'}{Math.abs(m.quantity).toLocaleString()} <small>{pluralUnit(unitOf(m), Math.abs(m.quantity))}</small>
              </span>
            </span>
          </>
        )}
        searchKeys={[m => productName(m), m => what(m), m => nameOf(m.branch_id)]}
        searchPlaceholder="Search by item or what happened…"
        exportName="stock-movements"
        exportTitle="Stock Movement"
        emptyMessage={view === 'all'
          ? 'No stock changes yet. They appear as you record purchases, production, sales, transfers and adjustments.'
          : 'No changes of this kind yet.'}
        pageSize={20}
      />
    </div>
  );
}
