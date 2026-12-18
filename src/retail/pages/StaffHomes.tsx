import React, { useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  ScanBarcode, UserPlus, FileText, HandCoins, Truck, PackagePlus, ClipboardList, Bell, CheckCircle2, ArrowDownLeft, ArrowUpRight,
} from 'lucide-react';
import { DashboardSummary, ExpiryOverview } from '../../lib/api';
import { useAuth } from '../../lib/AuthContext';
import { naira, count, plural, lastSevenDays, greeting } from '../../pages/Dashboard';
import { expiryLabel } from '../../lib/batches';
import RestockList from '../components/RestockList';
import WeekBars from '../components/WeekBars';
import QuickActions from '../components/QuickActions';
import '../RetailDashboard.scss';

const num = (n: unknown) => Number(n) || 0;
const day = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const hello = (name?: string | null) => `${greeting()}${name?.trim() ? `, ${name.trim().split(/\s+/)[0]}` : ''}`;
const PAY: Record<string, [string, string]> = { full: ['Paid', 'good'], part: ['Part paid', 'warn'], unpaid: ['Unpaid', 'bad'] };

// A sales person's home: their own day first, then money still to collect,
// then what they can't promise a customer because it is running out.
export function SalesHome({ d }: { d: DashboardSummary }) {
  const { profile } = useAuth();
  const week = useMemo(() => lastSevenDays(d.week_trend ?? []), [d.week_trend]);
  const mine = num(d.my_today_count);
  const recent = d.my_recent ?? [];
  const owing = recent.filter(s => num(s.balance) > 0);

  return (
    <div className="rt">
      <div className="rt-top">
        <section className="rt-today" aria-labelledby="sh-title">
          <div className="rt-today-text">
            <p>{hello(profile?.full_name)}</p>
            <h1 id="sh-title">You have sold today</h1>
            <strong className="rt-today-value">{naira(d.my_today_total)}</strong>
            <p className="rt-today-vs">{mine === 0 ? 'No sales yet. Open the till to start.' : `${plural(mine, 'sale')} rung up by you`}</p>
            <p className="rt-today-credit">{d.multi_branch ? d.branch_name : 'The whole shop'}: {naira(d.today_total)} today</p>
          </div>
          <WeekBars week={week} />
        </section>
        <QuickActions items={[
          { to: '/pos', icon: ScanBarcode, label: 'New sale', hint: 'Open the till' },
          { to: '/sales', icon: HandCoins, label: 'Take a payment', hint: 'For an unpaid sale' },
          { to: '/quotes?open=new-quote', icon: FileText, label: 'New quote', hint: 'Price before they buy' },
          { to: '/customers?open=new-customer', icon: UserPlus, label: 'Add customer', hint: 'Name and phone' },
        ]} />
      </div>

      <div className="rt-cols">
        <section className="rt-panel" aria-labelledby="sh-recent">
          <header className="rt-panel-head">
            <div><h2 id="sh-recent">Your latest sales</h2><p className="rt-panel-sub">{owing.length > 0 ? `${plural(owing.length, 'sale')} here still to be paid` : 'All of these are paid'}</p></div>
            <Link to="/sales" className="rt-link">All sales</Link>
          </header>
          {recent.length === 0 ? (
            <div className="rt-empty"><ScanBarcode size={26} aria-hidden="true" /><p>Sales you ring up will show here.</p></div>
          ) : (
            <ul className="rt-list">
              {recent.map(s => {
                const [word, tone] = PAY[s.status] ?? PAY.full;
                return (
                  <li key={s.id}>
                    <div className="rt-list-main"><span className="rt-list-title">{s.customer}</span><span className="rt-list-meta">{day(s.date)}{num(s.balance) > 0 ? `, ${naira(s.balance)} left to pay` : ''}</span></div>
                    <div className="rt-list-end"><strong className="rt-num">{naira(s.total)}</strong><span className={`rt-chip ${tone}`}>{word}</span></div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        <RestockList d={d} canBuy={false} />
      </div>
    </div>
  );
}

// A stock keeper's home: the state of the shelves, then what to reorder,
// what is about to expire, and what moved.
const MOVED: Record<string, string> = { SALE: 'Sold', PURCHASE: 'Bought in', TRANSFER: 'Moved branch', ADJUSTMENT: 'Adjusted', RETURN: 'Customer return', PRODUCTION: 'Made' };
export function StockHome({ d, expiry }: { d: DashboardSummary; expiry?: ExpiryOverview | null }) {
  const { profile } = useAuth();
  const total = num(d.stock_items), out = num(d.out_of_stock_count);
  const low = Math.max(0, num(d.low_goods_count) - out);
  const fine = Math.max(0, total - low - out);
  const moves = (d.recent_movements ?? []).filter(m => m.kind === 'finished_good').slice(0, 7);
  const items = (expiry?.items ?? []).slice(0, 5);
  const shelf = [
    { key: 'out', n: out, label: 'Out of stock' },
    { key: 'low', n: low, label: 'Running low' },
    { key: 'fine', n: fine, label: 'Well stocked' },
  ];

  return (
    <div className="rt">
      <div className="rt-top">
        <section className="rt-today rt-shelf" aria-labelledby="st-title">
          <div className="rt-today-text">
            <p>{hello(profile?.full_name)}</p>
            <h1 id="st-title">{out + low > 0 ? 'Products that need you' : 'The shelves look good'}</h1>
            <strong className="rt-today-value">{count(out + low)}</strong>
            <p className="rt-today-credit">out of {plural(total, 'product')}{d.multi_branch ? ` at ${d.branch_name}` : ''}</p>
          </div>
          <dl className="rt-shelf-list">
            {shelf.map(s => (
              <div key={s.key} className={`is-${s.key}`}>
                <dt>{s.label}</dt><dd>{count(s.n)}</dd>
                <i aria-hidden="true"><b style={{ width: `${total > 0 ? (s.n / total) * 100 : 0}%` }} /></i>
              </div>
            ))}
          </dl>
        </section>
        <QuickActions items={[
          { to: '/purchases?open=buy-stock', icon: Truck, label: 'Receive stock', hint: 'Goods have arrived' },
          { to: '/purchases?open=order-stock', icon: ClipboardList, label: 'Order stock', hint: 'Arriving later' },
          { to: '/finished-goods?open=new-product', icon: PackagePlus, label: 'Add product', hint: 'Price and barcode' },
          { to: '/stock-alerts', icon: Bell, label: 'Stock alerts', hint: 'Low and expiring' },
        ]} />
      </div>

      <div className="rt-cols">
        <RestockList d={d} />
        <section className="rt-panel" aria-labelledby="st-exp">
          <header className="rt-panel-head">
            <div><h2 id="st-exp">Expiring</h2><p className="rt-panel-sub">{expiry ? `Expired, on hold, or within ${expiry.warning_days} days` : 'Batches to sell first'}</p></div>
            <Link to="/batches" className="rt-link">All batches</Link>
          </header>
          {items.length === 0 ? (
            <div className="rt-empty is-good"><CheckCircle2 size={26} aria-hidden="true" /><p>Nothing is close to expiring.</p></div>
          ) : (
            <ul className="rt-list">
              {items.map(i => (
                <li key={i.batch_id}>
                  <div className="rt-list-main"><span className="rt-list-title">{i.name}</span><span className="rt-list-meta">{count(i.qty)} left{i.batch_no ? `, batch ${i.batch_no}` : ''}</span></div>
                  <div className="rt-list-end"><span className={`rt-chip ${i.status !== 'available' || num(i.days_left) < 0 ? 'bad' : 'warn'}`}>{i.status === 'recalled' ? 'Recalled' : i.status !== 'available' ? 'On hold' : expiryLabel(i.expiry_date)}</span></div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="rt-panel" aria-labelledby="st-moves">
        <header className="rt-panel-head">
          <div><h2 id="st-moves">What moved</h2><p className="rt-panel-sub">The latest stock in and out</p></div>
          <Link to="/stock-movement" className="rt-link">Full history</Link>
        </header>
        {moves.length === 0 ? <div className="rt-empty"><Truck size={26} aria-hidden="true" /><p>Deliveries and sales will show here.</p></div> : (
          <ul className="rt-list">
            {moves.map(m => {
              const q = num(m.qty), In = q > 0;
              return (
                <li key={m.id}>
                  <div className="rt-list-main"><span className="rt-list-title">{m.name ?? 'Product'}</span><span className="rt-list-meta">{MOVED[m.type] ?? 'Changed'}, {day(m.at)}</span></div>
                  <div className="rt-list-end"><strong className={`rt-num ${In ? 'is-in' : ''}`}>{In ? <ArrowDownLeft size={15} aria-hidden="true" /> : <ArrowUpRight size={15} aria-hidden="true" />} {In ? '+' : '-'}{count(Math.abs(q))}</strong></div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
