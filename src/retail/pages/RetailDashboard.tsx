import React, { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ScanBarcode, PackagePlus, Truck, Receipt, Landmark, HandCoins, BarChart2, ArrowUpRight, ArrowDownRight, Minus, ArrowRight } from 'lucide-react';
import { DashboardSummary } from '../../lib/api';
import { naira, count, plural, lastSevenDays, greeting } from '../../pages/Dashboard';
import DebtorsPanel from '../components/DebtorsPanel';
import RestockList from '../components/RestockList';
import DeadStockList from '../components/DeadStockList';
import WeekBars from '../components/WeekBars';
import QuickActions from '../components/QuickActions';
import BestSellers from '../components/BestSellers';
import '../RetailDashboard.scss';

const num = (n: unknown) => Number(n) || 0;

// Direction in words and an arrow, never by colour alone.
function Versus({ now, before }: { now: number; before: number }) {
  if (before <= 0) return <>No sales yesterday to compare with</>;
  const p = ((now - before) / before) * 100;
  if (Math.abs(p) < 1) return <><Minus size={16} aria-hidden="true" /> Same as yesterday</>;
  const Icon = p > 0 ? ArrowUpRight : ArrowDownRight;
  return <><Icon size={16} aria-hidden="true" /> {p > 0 ? 'Up' : 'Down'} {Math.abs(p).toFixed(0)}% on yesterday</>;
}

// The shop owner's home. The day's takings fill one blue block with the
// week inside it; beside it, the four things done most at a counter. Then
// what sells, what is running out, who owes, and what is not moving.
export default function RetailDashboard({ d, onReminded, brief }: {
  d: DashboardSummary; onReminded: () => void; brief?: React.ReactNode;
}) {
  const week = useMemo(() => lastSevenDays(d.week_trend ?? []), [d.week_trend]);
  const unpaid = num(d.today_unpaid);
  const sv = d.stock_value;
  const low = num(d.low_goods_count);

  // The accounts role sees this page too, but can't sell or buy stock.
  const actions = d.role === 'accounts' ? [
    { to: '/money', icon: Landmark, label: 'Bank and cash', hint: 'Record money in or out' },
    { to: '/expenses?open=new-expense', icon: Receipt, label: 'Log expense', hint: 'Rent, fuel, transport' },
    { to: '/money-received', icon: HandCoins, label: 'Money received', hint: 'Check what came in' },
    { to: '/reports', icon: BarChart2, label: 'Reports', hint: 'Profit, cash flow, debts' },
  ] : [
    { to: '/pos', icon: ScanBarcode, label: 'New sale', hint: 'Open the till' },
    { to: '/purchases?open=buy-stock', icon: Truck, label: 'Buy stock', hint: 'Record a delivery' },
    { to: '/finished-goods?open=new-product', icon: PackagePlus, label: 'Add product', hint: 'Price and barcode' },
    { to: '/expenses?open=new-expense', icon: Receipt, label: 'Log expense', hint: 'Rent, fuel, transport' },
  ];

  return (
    <div className="rt">
      <div className="rt-top">
        <section className="rt-today" aria-labelledby="rt-today-title">
          <div className="rt-today-text">
            <p>{greeting()}</p>
            <h1 id="rt-today-title">Today's takings{d.multi_branch ? ', all branches' : ''}</h1>
            <strong className="rt-today-value">{naira(d.today_total)}</strong>
            <p className="rt-today-vs"><Versus now={num(d.today_total)} before={num(d.yesterday_total)} /></p>
            <p className="rt-today-credit">{unpaid > 0 ? `${naira(unpaid)} of it still to be collected` : 'Nothing left on credit today'}</p>
          </div>
          <WeekBars week={week} />
        </section>

        <QuickActions items={actions} />
      </div>

      <dl className="rt-facts">
        <div><dt>Cash tied up in stock</dt><dd>{sv?.value_at_cost == null ? 'Not shown' : naira(sv.value_at_cost)}</dd><small>{sv ? `${plural(num(sv.product_count), 'product')}, ${count(sv.units_on_hand)} units` : ' '}</small></div>
        <div><dt>Customers owe you</dt><dd>{naira(d.outstanding)}</dd><small>{(d.reminders ?? []).length > 0 ? `${plural((d.reminders ?? []).length, 'customer')} overdue` : 'No one is overdue'}</small></div>
        <div><dt>Running out</dt><dd>{count(low)}</dd><small>{low === 1 ? 'product to reorder' : 'products to reorder'}</small></div>
        <Link to="/reports">See all reports <ArrowRight size={16} aria-hidden="true" /></Link>
      </dl>

      {brief}

      <div className="rt-cols">
        <BestSellers d={d} />
        <RestockList d={d} canBuy={d.role === 'admin'} />
      </div>
      <div className="rt-cols is-flip">
        <DebtorsPanel d={d} onReminded={onReminded} />
        <DeadStockList d={d} />
      </div>
    </div>
  );
}
