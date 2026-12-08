import React from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import type { PassportSnapshot } from '../../lib/api';
import { naira } from '../../lib/money';
import './PassportReport.scss';

const monthLabel = (ym: string) => new Date(ym + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'short' });
const longDate = (d: string) => new Date(d.slice(0, 10) + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const compact = (n: number) => {
  const a = Math.abs(n);
  return '₦' + (a >= 1e6 ? `${(a / 1e6).toFixed(1)}m` : a >= 1e3 ? `${Math.round(a / 1e3)}k` : `${Math.round(a)}`);
};

export function ScoreRing({ score, band, size = 148 }: { score: number; band: string; size?: number }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, score)) / 100;
  return (
    <div className={`pp-ring band-${band.toLowerCase()}`} style={{ width: size, height: size }}>
      <svg viewBox="0 0 120 120" width={size} height={size} role="img" aria-label={`Evidence score ${score} out of 100, ${band}`}>
        <circle cx="60" cy="60" r={r} className="pp-ring-track" />
        <circle cx="60" cy="60" r={r} className="pp-ring-fill" strokeDasharray={c} strokeDashoffset={c * (1 - pct)} transform="rotate(-90 60 60)" />
      </svg>
      <div className="pp-ring-text" aria-hidden="true">
        <strong>{score}</strong>
        <span>{band}</span>
      </div>
    </div>
  );
}

// The body of a Passport: who, the score and its parts, the safe loan, and
// the figures. Shown to the owner as a preview and to lenders on the link.
export default function PassportReport({ s, audience }: { s: PassportSnapshot; audience: 'owner' | 'lender' }) {
  const f = s.figures;
  const maxSales = Math.max(...s.monthly_sales.map(m => Number(m.sales)), 0);
  return (
    <div className="pp">
      <section className="pp-hero">
        <ScoreRing score={s.score} band={s.band} />
        <div className="pp-hero-text">
          <span className="pp-eyebrow">Evidence score</span>
          <h2>{s.band === 'Building' ? 'Still building a record' : `${s.band} record`}</h2>
          <p>
            Worked out from {f.months_of_data} month{f.months_of_data === 1 ? '' : 's'} of sales
            {s.bank.lines > 0 ? <> and {s.bank.lines} bank statement lines</> : null} recorded in ProfixBook, as of {longDate(s.as_of)}.
          </p>
          <div className="pp-loan">
            <span>Safe loan size</span>
            <strong>{s.safe_loan.amount > 0 ? naira(s.safe_loan.amount) : 'Not yet'}</strong>
            <small>
              {s.safe_loan.amount > 0
                ? <>About {naira(s.safe_loan.monthly_payment)} a month for {s.safe_loan.months} months at {s.safe_loan.rate_pct}% a month. Repayments stay within 30% of the free cash the business makes each month.</>
                : <>The business's money in and money out over 6 months doesn't yet leave room for repayments.</>}
            </small>
          </div>
        </div>
      </section>

      <section className="pp-figures" aria-label="Key figures">
        <Fig label="Sales, last 6 months" value={naira(f.sales_6m)} />
        <Fig label="Sales, last 12 months" value={naira(f.sales_12m)} />
        <Fig label="Gross margin" value={f.gross_margin_pct === null ? 'No sales' : `${f.gross_margin_pct}%`} />
        <Fig label="Free cash a month" value={naira(f.free_cash_month)} bad={f.free_cash_month < 0} />
        <Fig label="Average balance, 90 days" value={naira(f.avg_balance_90d)} />
        <Fig label="Lowest balance, 90 days" value={naira(f.lowest_balance_90d)} bad={f.lowest_balance_90d < 0} />
      </section>

      <section className="pp-card" aria-labelledby="pp-monthly">
        <h3 id="pp-monthly">Sales by month</h3>
        {maxSales === 0 ? <p className="pp-muted">No sales recorded in the last 12 months.</p> : (
          <div className="pp-chart">
            <ResponsiveContainer width="100%" height={200}>
              <BarChart data={s.monthly_sales.map(m => ({ ...m, label: monthLabel(m.month), sales: Number(m.sales) }))} margin={{ top: 6, right: 6, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis tickFormatter={(v: any) => compact(Number(v))} tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} width={56} />
                <Tooltip formatter={(v: any) => [naira(Number(v)), 'Sales']} cursor={{ fill: '#eff6ff' }} />
                <Bar dataKey="sales" fill="#2563eb" radius={[4, 4, 0, 0]} isAnimationActive={audience === 'owner'} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      <section className="pp-card" aria-labelledby="pp-parts">
        <h3 id="pp-parts">How the score is made</h3>
        <ul className="pp-parts">
          {s.parts.map(p => {
            const share = p.max ? Number(p.points) / p.max : 0;
            return (
              <li key={p.key}>
                <div className="pp-part-top">
                  <span className="pp-part-label">{p.label}</span>
                  <span className="pp-part-pts">{Math.round(Number(p.points))} / {p.max}</span>
                </div>
                <span className="pp-bar" aria-hidden="true"><span style={{ width: `${share * 100}%` }} className={share < 0.4 ? 'is-low' : share < 0.75 ? 'is-mid' : ''} /></span>
                <span className="pp-part-detail">{p.detail}</span>
              </li>
            );
          })}
        </ul>
        {s.bank.statements > 0 && s.bank.from && s.bank.to && (
          <p className="pp-muted pp-bankline">
            Bank evidence: {s.bank.statements} statement{s.bank.statements === 1 ? '' : 's'} from {longDate(s.bank.from)} to {longDate(s.bank.to)}, {s.bank.matched} of {s.bank.lines} lines matched to recorded sales, payments and expenses.
          </p>
        )}
      </section>
    </div>
  );
}

function Fig({ label, value, bad }: { label: string; value: string; bad?: boolean }) {
  return (
    <div className={`pp-fig${bad ? ' is-bad' : ''}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
