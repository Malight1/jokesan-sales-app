import React from 'react';
import { Link } from 'react-router-dom';
import { TrendingUp } from 'lucide-react';
import { DashboardSummary } from '../../lib/api';
import { count } from '../../pages/Dashboard';

// What sells, ranked, with how long the shelf will last at that speed.
export default function BestSellers({ d }: { d: DashboardSummary }) {
  const items = (d.movers?.fast_movers ?? []).slice(0, 7);
  const most = Math.max(1, ...items.map(i => Number(i.qty_sold)));
  const days = d.movers?.period_days ?? 30;
  return (
    <section className="rt-panel" aria-labelledby="rt-best-title">
      <header className="rt-panel-head">
        <div><h2 id="rt-best-title">Best sellers</h2><p className="rt-panel-sub">Units sold in the last {days} days</p></div>
        {d.role === 'admin' && <Link to="/finished-goods" className="rt-link">Open inventory</Link>}
      </header>
      {items.length === 0 ? (
        <div className="rt-empty">
          <TrendingUp size={26} aria-hidden="true" />
          <p>Ring up a few sales to see your best sellers here.</p>
        </div>
      ) : (
        <ol className="rt-rank">
          {items.map(i => (
            <li key={i.product_id}>
              <span className="rt-rank-name">{i.name}</span>
              <span className="rt-rank-sold">{count(i.qty_sold)} sold</span>
              <i aria-hidden="true"><b style={{ width: `${(Number(i.qty_sold) / most) * 100}%` }} /></i>
              <small className={i.days_of_cover != null && i.days_of_cover <= 5 ? 'is-low' : undefined}>
                {i.days_of_cover == null ? `${count(i.on_hand)} left` : `${count(i.on_hand)} left, about ${plural1(Math.round(i.days_of_cover))}`}
              </small>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
const plural1 = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;
