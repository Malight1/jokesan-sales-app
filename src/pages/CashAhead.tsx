import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft, Landmark, UserPlus, ShoppingBag, TrendingUp, X, CheckCircle2, AlertTriangle, ChevronDown, RefreshCw,
} from 'lucide-react';
import {
  ComposedChart, Area, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine,
} from 'recharts';
import { cashAhead } from '../lib/api';
import { useQuery } from '../lib/hooks';
import { useAuth } from '../lib/AuthContext';
import { hasFeature } from '../lib/features';
import { naira } from '../lib/money';
import {
  Forecast, WhatIf, applyWhatIfs, verdict, describeIdea, loanMonthly, loanTotalCost,
} from '../lib/forecast';
import { ErrorState } from '../components/DataStates';
import PlanLock from '../components/PlanLock';
import SideSheet from '../components/SideSheet';
import NumberInput from '../components/NumberInput';
import './CashAhead.scss';

type Kind = WhatIf['kind'];

const short = (iso: string) => new Date(iso + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const compact = (n: number) => {
  const a = Math.abs(n);
  const s = a >= 1e6 ? `${(a / 1e6).toFixed(a >= 1e7 ? 0 : 1)}m` : a >= 1e3 ? `${Math.round(a / 1e3)}k` : `${Math.round(a)}`;
  return `${n < 0 ? '−' : ''}₦${s}`;
};

let nextId = 1;

export default function CashAhead() {
  const { tenant } = useAuth();
  const allowed = hasFeature(tenant, 'cash_forecast');
  const q = useQuery<Forecast | null>(() => (allowed ? cashAhead.forecast(13) : Promise.resolve(null)), [allowed]);
  const [ideas, setIdeas] = useState<WhatIf[]>([]);
  const [adding, setAdding] = useState<Kind | null>(null);
  const [showHow, setShowHow] = useState(false);

  const f = q.data;
  const planned = useMemo(() => (f ? applyWhatIfs(f, ideas) : []), [f, ideas]);
  const base = useMemo(() => (f ? verdict(f, f.weeks) : null), [f]);
  const v = useMemo(() => (f ? verdict(f, planned) : null), [f, planned]);

  const header = (
    <>
      <Link to="/reports" className="ca-back"><ArrowLeft size={14} aria-hidden="true" /> All reports</Link>
      <div className="page-header">
        <div className="page-title">
          <h1>Cash ahead</h1>
          <p>Will there be enough money over the next 13 weeks? Try an idea and see.</p>
        </div>
        {allowed && f && (
          <button className="btn-secondary" onClick={() => q.refetch()} disabled={q.loading}>
            <RefreshCw size={15} className={q.loading ? 'spin' : ''} aria-hidden="true" /> Refresh
          </button>
        )}
      </div>
    </>
  );

  if (!allowed) return (
    <div className="ca">
      {header}
      <PlanLock feature="cash_forecast" title="Know if you can afford it, before you spend" preview="cash"
        points={['Your cash, week by week, for the next 3 months', 'Try a loan, a new hire or a big buy and see the effect', 'A plain yes or no, with the week you would run short']}>
        <p>Worked out from your own sales, debts, bills and repeat costs.</p>
      </PlanLock>
    </div>
  );
  if (q.error) return <div className="ca">{header}<ErrorState message={q.error} onRetry={q.refetch} /></div>;
  if (!f || !v || !base) return <div className="ca">{header}<CashAheadSkeleton /></div>;

  const chartData = [
    { label: 'Now', closing: f.start_cash, base: f.start_cash },
    ...planned.map(w => ({ label: short(w.from), closing: w.closing, base: w.base_closing, week: w.week })),
  ];
  const anyIdeas = ideas.length > 0;
  const thin = f.history_weeks < 3;

  const addIdea = (w: WhatIf) => { setIdeas(list => [...list, w]); setAdding(null); };
  const removeIdea = (id: string) => setIdeas(list => list.filter(x => x.id !== id));

  return (
    <div className="ca">
      {header}

      <section className={`ca-answer ${v.ok ? 'is-ok' : 'is-short'}`} aria-live="polite">
        <span className="ca-answer-icon" aria-hidden="true">{v.ok ? <CheckCircle2 size={22} /> : <AlertTriangle size={22} />}</span>
        <div>
          <h2>
            {anyIdeas
              ? (v.ok ? 'Yes, you can afford it.' : 'Not yet. You would run short.')
              : (v.ok ? 'You stay above zero for the next 13 weeks.' : 'You are heading for a short week.')}
          </h2>
          <p>
            {v.ok
              ? <>Your lowest point is <strong>{naira(v.lowest)}</strong>{v.lowestWeek > 0 ? <> in week {v.lowestWeek} ({short(planned[v.lowestWeek - 1].from)})</> : ' today'}. In 13 weeks you would have <strong>{naira(v.end)}</strong>.</>
              : <>Money runs out in week {v.shortWeek} ({short(planned[(v.shortWeek ?? 1) - 1].from)}), and at the worst point you would be <strong>{naira(v.shortBy)}</strong> short.</>}
            {anyIdeas && <> Without these ideas your lowest point is {naira(base.lowest)}.</>}
          </p>
        </div>
      </section>

      <div className="ca-stats">
        <div className="ca-stat"><span>Money now</span><strong>{naira(f.start_cash)}</strong><small>All your bank, cash and wallet accounts</small></div>
        <div className={`ca-stat${v.lowest < 0 ? ' is-bad' : ''}`}><span>Lowest point</span><strong>{naira(v.lowest)}</strong><small>{v.lowestWeek ? `Week ${v.lowestWeek}` : 'Today'}</small></div>
        <div className={`ca-stat${v.end < 0 ? ' is-bad' : ''}`}><span>In 13 weeks</span><strong>{naira(v.end)}</strong><small>{short(f.weeks[f.weeks.length - 1].to)}</small></div>
      </div>

      <section className="card ca-chart" aria-label="Balance week by week">
        <div className="ca-chart-head">
          <h3>Balance week by week</h3>
          <div className="ca-legend" aria-hidden="true">
            <span><i className="dot is-plan" /> {anyIdeas ? 'With your ideas' : 'Expected balance'}</span>
            {anyIdeas && <span><i className="dot is-base" /> As things are</span>}
          </div>
        </div>
        <div className="ca-chart-box">
          <ResponsiveContainer width="100%" height={280}>
            <ComposedChart data={chartData} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="caFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#2563eb" stopOpacity={0.16} />
                  <stop offset="100%" stopColor="#2563eb" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} interval="preserveStartEnd" />
              <YAxis tickFormatter={(x: any) => compact(Number(x))} tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} width={64} />
              <Tooltip formatter={(x: any, name: any) => [naira(Number(x)), name === 'base' ? 'As things are' : anyIdeas ? 'With your ideas' : 'Balance']}
                       labelFormatter={(l: any) => (l === 'Now' ? 'Today' : `Week of ${l}`)} />
              <ReferenceLine y={0} stroke="#dc2626" strokeDasharray="4 4" label={{ value: '₦0', position: 'insideBottomRight', fill: '#dc2626', fontSize: 11 }} />
              {anyIdeas && <Line type="monotone" dataKey="base" stroke="#94a3b8" strokeWidth={1.5} strokeDasharray="5 4" dot={false} isAnimationActive={false} />}
              <Area type="monotone" dataKey="closing" stroke="#2563eb" strokeWidth={2.25} fill="url(#caFill)" dot={{ r: 2.5, fill: '#2563eb' }}
                    activeDot={{ r: 5 }} animationDuration={500} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </section>

      <section className="card ca-ideas" aria-labelledby="ca-ideas-h">
        <h3 id="ca-ideas-h">Can I afford it?</h3>
        <p className="ca-sub">Add one or more ideas. The answer and the chart update straight away. Nothing is saved.</p>
        <div className="ca-idea-buttons" role="group" aria-label="Ideas to try">
          <IdeaButton kind="loan" active={adding} onPick={setAdding} icon={<Landmark size={16} />} label="Take a loan" />
          <IdeaButton kind="hire" active={adding} onPick={setAdding} icon={<UserPlus size={16} />} label="Hire someone" />
          <IdeaButton kind="buy" active={adding} onPick={setAdding} icon={<ShoppingBag size={16} />} label="Buy something big" />
          <IdeaButton kind="price" active={adding} onPick={setAdding} icon={<TrendingUp size={16} />} label="Raise prices" />
        </div>

        {adding && (
          <SideSheet title={IDEA_TITLE[adding].title} subtitle={IDEA_TITLE[adding].sub} icon={IDEA_TITLE[adding].icon} onClose={() => setAdding(null)} width={460}
            footer={<><button type="button" className="btn-secondary" onClick={() => setAdding(null)}>Cancel</button>
              <button type="submit" form="ca-idea-form" className="btn-primary">Add to forecast</button></>}>
            <IdeaForm kind={adding} onAdd={addIdea} weeks={f.weeks.length} salesWeek={f.basis.sales_week}
                      preview={(w) => verdict(f, applyWhatIfs(f, w ? [...ideas, w] : ideas))} />
          </SideSheet>
        )}

        {anyIdeas && (
          <ul className="ca-chips" aria-label="Ideas in the forecast">
            {ideas.map(w => (
              <li key={w.id} className="ca-chip">
                <span>{describeIdea(w, naira)}</span>
                {w.kind === 'loan' && <small>{naira(loanMonthly(w.amount, w.ratePct, w.months))} a month · {naira(loanTotalCost(w.amount, w.ratePct, w.months))} interest in all</small>}
                <button type="button" onClick={() => removeIdea(w.id)} aria-label={`Remove: ${describeIdea(w, naira)}`}><X size={14} /></button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card ca-table-card" aria-labelledby="ca-weeks-h">
        <h3 id="ca-weeks-h">Week by week</h3>
        <div className="ca-table-wrap">
          <table className="ca-table">
            <thead>
              <tr><th scope="col">Week</th><th scope="col">Money in</th><th scope="col">Money out</th><th scope="col">Balance at the end</th></tr>
            </thead>
            <tbody>
              {planned.map(w => (
                <tr key={w.week} className={w.closing < 0 ? 'is-neg' : ''}>
                  <th scope="row"><strong>{w.week}</strong><span>{short(w.from)} to {short(w.to)}</span></th>
                  <td title={`Sales ${naira(w.sales_in)} · Debts due ${naira(w.debts_in)}${w.extra_in ? ` · Ideas ${naira(w.extra_in)}` : ''}`}>{naira(w.money_in)}</td>
                  <td title={`Repeats ${naira(w.repeats_out)} · Bills ${naira(w.bills_out)} · Orders ${naira(w.orders_out)} · Everyday spending ${naira(w.other_out)}${w.extra_out ? ` · Ideas ${naira(w.extra_out)}` : ''}`}>{naira(w.money_out)}</td>
                  <td className="ca-bal">{naira(w.closing)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="ca-how">
        <button type="button" className="ca-how-toggle" onClick={() => setShowHow(s => !s)} aria-expanded={showHow}>
          How we worked this out <ChevronDown size={15} className={showHow ? 'is-open' : ''} aria-hidden="true" />
        </button>
        {showHow && (
          <div className="ca-how-body">
            {thin && <p className="ca-thin"><AlertTriangle size={14} aria-hidden="true" /> You have less than 3 weeks of records, so the averages are rough. The forecast gets better every week you use ProfixBook.</p>}
            <ul>
              <li><strong>Start:</strong> {naira(f.start_cash)} across your accounts today.</li>
              <li><strong>Sales paid on the day:</strong> about {naira(f.basis.sales_week)} a week, the average of your last {f.history_weeks} week{f.history_weeks === 1 ? '' : 's'}.</li>
              <li><strong>Customer debts:</strong> counted in the week they fall due. Of the {naira(f.basis.late_debts)} already late, we assume half comes in over the next 4 weeks.</li>
              <li><strong>Repeat costs, supplier bills and open orders:</strong> on their dates. Late bills are put in week 1.</li>
              <li><strong>Everyday spending:</strong> about {naira(f.basis.stock_week + f.basis.expenses_week + f.basis.owner_week)} a week (stock paid on the spot {naira(f.basis.stock_week)}, other expenses {naira(f.basis.expenses_week)}, owner drawings {naira(f.basis.owner_week)}).</li>
              <li><strong>Loans:</strong> worked out at a flat rate a month on the full amount, the way most small business lenders charge.</li>
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}

const IDEA_TITLE: Record<Kind, { title: string; sub: string; icon: React.ReactNode }> = {
  loan: { title: 'Take a loan', sub: 'Money in now, repaid every month.', icon: <Landmark size={20} /> },
  hire: { title: 'Hire someone', sub: 'A new monthly salary from the week they start.', icon: <UserPlus size={20} /> },
  buy: { title: 'Buy something big', sub: 'A one-off payment in the week you choose.', icon: <ShoppingBag size={20} /> },
  price: { title: 'Raise prices', sub: 'More money from the same sales.', icon: <TrendingUp size={20} /> },
};

function IdeaButton({ kind, active, onPick, icon, label }: { kind: Kind; active: Kind | null; onPick: (k: Kind | null) => void; icon: React.ReactNode; label: string }) {
  return (
    <button type="button" className={`ca-idea-btn${active === kind ? ' is-on' : ''}`} aria-haspopup="dialog"
            onClick={() => onPick(kind)}>
      {icon} {label}
    </button>
  );
}

function IdeaForm({ kind, onAdd, weeks, salesWeek, preview }: {
  kind: Kind; onAdd: (w: WhatIf) => void; weeks: number; salesWeek: number;
  preview: (w: WhatIf | null) => ReturnType<typeof verdict>;
}) {
  const [amount, setAmount] = useState<number>(kind === 'loan' ? 500000 : kind === 'hire' ? 60000 : kind === 'buy' ? 450000 : 0);
  const [rate, setRate] = useState<number>(4);
  const [months, setMonths] = useState<number>(6);
  const [week, setWeek] = useState(kind === 'buy' ? 2 : 1);
  const [pct, setPct] = useState<number>(10);
  const [label, setLabel] = useState(kind === 'buy' ? 'Freezer' : '');

  const weekOptions = Array.from({ length: weeks }, (_, i) => i + 1);
  const valid = kind === 'price' ? !!pct && pct > 0 : !!amount && amount > 0 && (kind !== 'loan' || (!!months && months > 0));
  const draft: WhatIf | null = !valid ? null
    : kind === 'loan' ? { id: 'draft', kind, amount, ratePct: rate, months, week }
    : kind === 'hire' ? { id: 'draft', kind, monthlyPay: amount, week }
    : kind === 'buy' ? { id: 'draft', kind, amount, week, label }
    : { id: 'draft', kind, pct };
  const v = preview(draft);
  const [tried, setTried] = useState(false);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!draft) return;
    onAdd({ ...draft, id: `w${nextId++}` } as WhatIf);
  };

  return (
    <form id="ca-idea-form" className="ca-form" onSubmit={submit} noValidate>
      {kind === 'loan' && (
        <>
          <Field label="How much" id="ca-amt"><NumberInput id="ca-amt" value={amount} onChange={setAmount} min={1} /></Field>
          <Field label="Interest a month (%)" id="ca-rate"><NumberInput id="ca-rate" value={rate} onChange={setRate} min={0} max={30} /></Field>
          <Field label="Months to pay back" id="ca-months"><NumberInput id="ca-months" value={months} onChange={setMonths} min={1} max={36} /></Field>
          <Field label="Money arrives in" id="ca-week"><WeekSelect id="ca-week" value={week} onChange={setWeek} options={weekOptions} /></Field>
          {amount && months ? <p className="ca-form-note">You would pay back {naira(loanMonthly(amount, rate, months))} a month, {naira(amount + loanTotalCost(amount, rate, months))} in all.</p> : null}
        </>
      )}
      {kind === 'hire' && (
        <>
          <Field label="Pay a month" id="ca-pay"><NumberInput id="ca-pay" value={amount} onChange={setAmount} min={1} /></Field>
          <Field label="Starts in" id="ca-week"><WeekSelect id="ca-week" value={week} onChange={setWeek} options={weekOptions} /></Field>
          <p className="ca-form-note">Paid at the end of each month they work.</p>
        </>
      )}
      {kind === 'buy' && (
        <>
          <Field label="What is it" id="ca-what"><input id="ca-what" value={label} onChange={e => setLabel(e.target.value)} maxLength={40} placeholder="Freezer, generator, delivery bike" /></Field>
          <Field label="Cost" id="ca-amt"><NumberInput id="ca-amt" value={amount} onChange={setAmount} min={1} /></Field>
          <Field label="Pay in" id="ca-week"><WeekSelect id="ca-week" value={week} onChange={setWeek} options={weekOptions} /></Field>
        </>
      )}
      {kind === 'price' && (
        <>
          <Field label="Raise prices by (%)" id="ca-pct"><NumberInput id="ca-pct" value={pct} onChange={setPct} min={1} max={100} /></Field>
          <p className="ca-form-note">
            If customers keep buying the same, that is about {naira((salesWeek * pct) / 100)} more a week.
          </p>
        </>
      )}
      {tried && !valid && <p className="ca-form-err" role="alert">{kind === 'price' ? 'Enter a percentage above 0.' : 'Enter an amount above ₦0.'}</p>}
      {draft && (
        <div className={`ca-preview ${v.ok ? 'is-ok' : 'is-short'}`} aria-live="polite">
          <span className="ca-preview-icon" aria-hidden="true">{v.ok ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />}</span>
          <div>
            <strong>{v.ok ? 'You can afford it.' : 'You would run short.'}</strong>
            <span>{v.ok
              ? <>Lowest point {naira(v.lowest)}{v.lowestWeek > 0 ? ` in week ${v.lowestWeek}` : ' today'}. {naira(v.end)} in 13 weeks.</>
              : <>Money runs out in week {v.shortWeek}, {naira(v.shortBy)} short at the worst point.</>}</span>
          </div>
        </div>
      )}
    </form>
  );
}

function Field({ label, id, children }: { label: string; id: string; children: React.ReactNode }) {
  return <div className="form-group"><label htmlFor={id}>{label}</label>{children}</div>;
}

function WeekSelect({ id, value, onChange, options }: { id: string; value: number; onChange: (n: number) => void; options: number[] }) {
  return (
    <select id={id} value={value} onChange={e => onChange(Number(e.target.value))}>
      {options.map(o => <option key={o} value={o}>Week {o}{o === 1 ? ' (this week)' : ''}</option>)}
    </select>
  );
}

function CashAheadSkeleton() {
  return (
    <div className="ca-skel" role="status" aria-label="Working out your cash ahead">
      <div className="sk sk-answer" />
      <div className="ca-stats">{[0, 1, 2].map(i => <div key={i} className="sk sk-stat" />)}</div>
      <div className="sk sk-chart" />
      <span className="ca-skel-label">Working out your next 13 weeks…</span>
    </div>
  );
}
