import React from 'react';
import { X, ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import Modal from './Modal';
import { stock, StockMovement } from '../lib/api';
import { useQuery } from '../lib/hooks';
import { useBranches } from '../lib/useBranches';
import { pluralUnit } from '../lib/units';
import { StockQty } from './StockViews';
import './ItemCard.scss';

export interface ItemStat { label: string; value: React.ReactNode; hint?: string; tone?: 'ok' | 'warn' | 'danger' }
export interface ItemAction { icon: React.ReactNode; label: string; onClick: () => void; primary?: boolean; danger?: boolean }

const TYPE: Record<string, string> = {
  PURCHASE: 'Bought in', PRODUCTION: 'Made', SALE: 'Sold', ADJUSTMENT: 'Adjusted', TRANSFER: 'Transfer',
  RETURN: 'Customer return', SUPPLIER_RETURN: 'Sent back to supplier',
};
const when = (s: string) => new Date(s).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// One product or material on its own card: where its stock stands, the
// last things that happened to it, and what you can do next. Opened by
// clicking its row, the way Shopify and Zoho open an item.
export default function ItemCard({
  kind, id, name, sub, qty, min, unit, stats, branches, actions, onClose,
}: {
  kind: 'material' | 'finished_good';
  id: string;
  name: string;
  sub?: string;
  qty: number;
  min: number;
  unit: string;
  stats: ItemStat[];
  branches?: { name: string; qty: number }[];
  actions: ItemAction[];
  onClose: () => void;
}) {
  const { multi, nameOf } = useBranches();
  const histQ = useQuery<StockMovement[]>(() => stock.movementsFor(kind, id, 15), [kind, id]);
  const primary = actions.filter(a => a.primary);
  const rest = actions.filter(a => !a.primary);

  return (
    <Modal onClose={onClose} maxWidth={700}>
      <div className="modal-header ic-head">
        <div className="ic-title">
          <h2>{name}</h2>
          {sub && <p>{sub}</p>}
        </div>
        <button className="close-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
      </div>
      <div className="modal-body ic-body">
        <div className="ic-stock">
          <span className="ic-label">In stock</span>
          <StockQty qty={qty} min={min} unit={pluralUnit(unit, qty)} />
          <span className="ic-min">Warns at {min.toLocaleString()} {pluralUnit(unit, min)}</span>
        </div>

        {stats.length > 0 && (
          <dl className="ic-stats">
            {stats.map(s => (
              <div key={s.label} className={s.tone ? `is-${s.tone}` : undefined}>
                <dt>{s.label}</dt>
                <dd>{s.value}</dd>
                {s.hint && <small>{s.hint}</small>}
              </div>
            ))}
          </dl>
        )}

        {branches && branches.length > 1 && (
          <section className="ic-section">
            <h3>By branch</h3>
            <ul className="ic-branches">
              {branches.map(b => (
                <li key={b.name}><span>{b.name}</span><strong>{b.qty.toLocaleString()} {pluralUnit(unit, b.qty)}</strong></li>
              ))}
            </ul>
          </section>
        )}

        <section className="ic-section">
          <h3>Recent stock changes</h3>
          {histQ.loading ? (
            <ul className="ic-hist" aria-busy="true">{[0, 1, 2].map(i => <li key={i} className="ic-skel" />)}</ul>
          ) : histQ.error ? (
            <p className="ic-empty">Couldn't load the history. <button type="button" className="link-inline" onClick={histQ.refetch}>Try again</button></p>
          ) : !histQ.data?.length ? (
            <p className="ic-empty">Nothing yet. Purchases, sales{kind === 'material' ? ', production' : ''} and adjustments show up here.</p>
          ) : (
            <ul className="ic-hist">
              {histQ.data.map(m => {
                const up = m.quantity > 0;
                return (
                  <li key={m.id}>
                    <span className={`ic-dir ${up ? 'is-in' : 'is-out'}`} aria-hidden="true">
                      {up ? <ArrowDownLeft size={14} /> : <ArrowUpRight size={14} />}
                    </span>
                    <span className="ic-what">
                      <strong>{m.movement_type === 'PRODUCTION' && m.quantity < 0 ? 'Used in production' : m.movement_type === 'TRANSFER' ? (up ? 'Transfer in' : 'Transfer out') : TYPE[m.movement_type] ?? m.movement_type}</strong>
                      <small>{when(m.created_at)}{multi && m.branch_id ? ` · ${nameOf(m.branch_id)}` : ''}</small>
                    </span>
                    <span className={`ic-qty ${up ? 'is-in' : 'is-out'}`}>
                      {up ? '+' : '−'}{Math.abs(m.quantity).toLocaleString()} {pluralUnit(unit, Math.abs(m.quantity))}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
      {actions.length > 0 && (
        <div className="modal-footer ic-actions">
          {rest.map(a => (
            <button key={a.label} type="button" className={a.danger ? 'btn-ghost ic-danger' : 'btn-secondary'} onClick={a.onClick}>
              {a.icon} {a.label}
            </button>
          ))}
          {primary.map(a => (
            <button key={a.label} type="button" className="btn-primary" onClick={a.onClick}>{a.icon} {a.label}</button>
          ))}
        </div>
      )}
    </Modal>
  );
}
