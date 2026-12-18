import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronLeft, ChevronRight, FileDown, Mail } from 'lucide-react';
import { customers as customersApi, dailyReport, team, DailyReportData, DayStaff, DayTill } from '../lib/api';
import { useAuth } from '../lib/AuthContext';
import { useBranches } from '../lib/useBranches';
import { useMutation, useQuery } from '../lib/hooks';
import { useOfflineSent } from '../components/OfflineSender';
import { useToast } from '../lib/ToastContext';
import { addDays, todayIso } from '../lib/batches';
import { hasFeature } from '../lib/features';
import { pluralUnit } from '../lib/units';
import { exportReport, exportPack } from '../lib/exporters';
import { ROLE_WORD, clock, longDay, shopDoc, shortOver, staffDoc, staffLines, versusLastWeek } from '../lib/dayReport';
import { PlanChip } from '../components/PlanHint';
import { Loading, ErrorState } from '../components/DataStates';
import './ReportsHome.scss';
import './DailyReport.scss';

const naira = (n: number) => (Number(n) < 0 ? '-' : '') + '₦' + Math.abs(Number(n) || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 });
const s1 = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const validDay = (d: string | null) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(+new Date(d)) ? d : null);

// One day in the shop, and one day for each person in it.
export default function DailyReport() {
  const { tenant, profile } = useAuth();
  const toast = useToast();
  const { multi, active, nameOf } = useBranches();
  const [params, setParams] = useSearchParams();
  const today = todayIso();
  const asked = validDay(params.get('day'));
  const day = asked && asked <= today ? asked : today;
  const staffId = params.get('staff');
  const byStaff = params.get('view') === 'staff';
  const branch = params.get('branch') ?? '';
  const go = (patch: Record<string, string | null>, replace = true) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) { if (v) next.set(k, v); else next.delete(k); }
    setParams(next, { replace });
  };
  const { data, error, refetch } = useQuery<DailyReportData>(() => dailyReport.get(day, branch || null), [day, branch]);
  useOfflineSent(refetch);
  const teamQ = useQuery(() => team.members(), []);
  const d = data && data.day === day ? data : null;
  const where = multi ? (branch ? nameOf(branch) : 'All branches') : '';
  const person = staffId ? d?.staff.find(s => s.id === staffId) : undefined;
  const member = staffId ? teamQ.data?.find(m => m.id === staffId) : undefined;
  const personName = person?.name ?? member?.full_name ?? member?.email ?? 'This person';

  const download = async (kind: 'pdf' | 'xlsx') => {
    if (!d) return;
    const business = tenant?.name;
    try {
      if (staffId) { if (person) await exportReport(kind, staffDoc(d, person, business, where)); }
      else if (byStaff) await exportPack(kind, `staff-reports-${d.day}`, [business, 'Staff daily reports', longDay(d.day)].filter(Boolean).join(' · '), d.staff.map(s => staffDoc(d, s, business, where)));
      else await exportReport(kind, shopDoc(d, business, where));
    } catch { toast.error('Could not make the file. Please try again.'); }
  };
  const canDownload = !!d && (staffId ? !!person : !byStaff || d.staff.length > 0);

  return (
    <div className="day-report">
      {staffId && <button type="button" className="rv-back" onClick={() => go({ staff: null, view: 'staff' })}><ArrowLeft size={14} aria-hidden="true" /> All staff</button>}
      <div className="page-header">
        <div className="page-title">
          <h1>{staffId ? personName : 'Daily report'}</h1>
          <p>{longDay(day)}{day === today ? ', so far' : ''}{staffId && (person?.role ?? member?.role) ? `. ${ROLE_WORD[(person?.role ?? member?.role)!] ?? ''}` : ''}</p>
        </div>
        <div className="rv-actions">
          <button className="btn-secondary" onClick={() => download('pdf')} disabled={!canDownload}><FileDown size={16} /> PDF</button>
          <button className="btn-secondary" onClick={() => download('xlsx')} disabled={!canDownload}><FileDown size={16} /> Excel</button>
        </div>
      </div>

      <div className="dr-bar">
        <div className="dr-day">
          <button type="button" onClick={() => go({ day: addDays(day, -1) })} aria-label="The day before"><ChevronLeft size={18} /></button>
          <input type="date" value={day} max={today} aria-label="Day" onChange={e => { const v = validDay(e.target.value); if (v) go({ day: v === today ? null : v }); }} />
          <button type="button" onClick={() => { const n = addDays(day, 1); go({ day: n >= today ? null : n }); }} disabled={day >= today} aria-label="The day after"><ChevronRight size={18} /></button>
        </div>
        {day !== today && <button type="button" className="btn-ghost btn-sm" onClick={() => go({ day: null })}>Back to today</button>}
        {multi && active.length > 1 && (
          <select value={branch} onChange={e => go({ branch: e.target.value || null })} aria-label="Branch">
            <option value="">All branches</option>{active.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
        {!staffId && (
          <div className="seg" role="group" aria-label="What to show">
            <button type="button" aria-pressed={!byStaff} className={!byStaff ? 'is-on' : ''} onClick={() => go({ view: null })}>The whole day</button>
            <button type="button" aria-pressed={byStaff} className={byStaff ? 'is-on' : ''} onClick={() => go({ view: 'staff' })}>By staff</button>
          </div>
        )}
      </div>

      {error ? <ErrorState message={error} onRetry={refetch} />
        : !d ? <Loading shape="dashboard" label="Adding up the day" />
        : staffId ? (person ? <Person d={d} s={person} branch={branch} /> : <p className="dr-none">{personName} recorded nothing on this day.</p>)
        : byStaff ? <StaffTable staff={d.staff} onOpen={id => go({ staff: id }, false)} />
        : <WholeDay d={d} onStaff={id => go({ staff: id }, false)} />}

      {!staffId && !byStaff && profile?.role === 'admin' && <EveningEmail />}
    </div>
  );
}

const Row = ({ label, value, strong, bad }: { label: React.ReactNode; value: React.ReactNode; strong?: boolean; bad?: boolean }) => (
  <div className={`dr-row${strong ? ' is-strong' : ''}${bad ? ' is-bad' : ''}`}><span>{label}</span><span>{value}</span></div>
);
const Variance = ({ n }: { n: number | null }) => n === null ? <span className="dr-dim">Not counted</span>
  : n === 0 ? <span className="badge-success">Balanced</span>
  : <span className={n < 0 ? 'badge-danger' : 'badge-warning'}>{naira(Math.abs(n))} {shortOver(n).toLowerCase()}</span>;

function Tills({ tills, names }: { tills: DayTill[]; names: boolean }) {
  return (
    <ul className="dr-tills">
      {tills.map(t => (
        <li key={t.id}>
          <div><strong>{names ? t.who ?? 'Someone' : t.doc_no ?? 'Till'}</strong><small>{clock(t.opened_at)} to {t.closed_at ? clock(t.closed_at) : 'now, still open'}</small></div>
          <div><span>{naira(t.expected ?? 0)} expected</span>{t.status === 'closed' ? <small>{naira(t.counted ?? 0)} counted</small> : <small>in the drawer now</small>}</div>
          {t.status === 'closed' ? <Variance n={t.variance} /> : <span className="badge-primary">Open</span>}
        </li>
      ))}
    </ul>
  );
}

function WholeDay({ d, onStaff }: { d: DailyReportData; onStaff: (id: string) => void }) {
  const vs = versusLastWeek(d.day, d.sales.total, d.last_week);
  const cashOwed = d.tills.reduce((t, x) => t + Number(x.expected ?? 0), 0);
  const quiet = d.sales.count === 0 && d.money_in.total === 0 && d.expenses.total === 0 && d.tills.length === 0;
  return (
    <>
      <dl className="dr-top">
        <div><dt>Sales</dt><dd>{naira(d.sales.total)}</dd><span>{s1(d.sales.count, 'sale')}{vs && <em className={vs.up ? 'is-up' : 'is-down'}>{vs.text}</em>}</span></div>
        <div className={d.sales.profit < 0 ? 'is-neg' : ''}><dt>Profit on what was sold</dt><dd>{naira(d.sales.profit)}</dd><span>Before expenses</span></div>
        <div><dt>Money received</dt><dd>{naira(d.money_in.total)}</dd><span>{d.money_in.old_debt > 0 ? `${naira(d.money_in.old_debt)} from older debts` : 'Cash, transfer and card'}</span></div>
        <div><dt>Expenses</dt><dd>{naira(d.expenses.total)}</dd><span>{d.expenses.list.length ? s1(d.expenses.list.length, 'expense') : 'None recorded'}</span></div>
      </dl>
      {quiet && <p className="dr-none">Nothing has been recorded for this day.</p>}
      <div className="dr-grid">
        <section>
          <h2>Money received</h2>
          {d.money_in.methods.length === 0 && <p className="dr-dim">No money came in.</p>}
          {d.money_in.methods.map(m => <Row key={m.name} label={m.name} value={naira(m.amount)} />)}
          {d.money_in.methods.length > 1 && <Row strong label="Total" value={naira(d.money_in.total)} />}
          {d.money_in.deposits > 0 && <Row label="Of this, customer deposits" value={naira(d.money_in.deposits)} />}
          {d.money_in.refunds > 0 && <Row bad label="Given back to customers" value={naira(d.money_in.refunds)} />}
        </section>
        <section>
          <h2>Cash in the tills</h2>
          {d.tills.length ? <><Tills tills={d.tills} names />{d.tills.length > 1 && <Row strong label="Cash expected in all" value={naira(cashOwed)} />}</> : <p className="dr-dim">No till was opened. Opening a till lets the app tell you how much cash should be there.</p>}
        </section>
        <section>
          <h2>Who sold</h2>
          {d.staff.filter(s => s.sales_count > 0 || s.money_in > 0).slice(0, 6).map(s => (
            <button type="button" key={s.id} className="dr-row is-link" onClick={() => onStaff(s.id)}><span>{s.name}<small>{s1(s.sales_count, 'sale')}</small></span><span>{naira(s.sales_total)}</span></button>
          ))}
          {!d.staff.some(s => s.sales_count > 0 || s.money_in > 0) && <p className="dr-dim">No sales yet.</p>}
        </section>
        <section>
          <h2>Best sellers</h2>
          {d.top.length ? d.top.map(t => <Row key={t.name} label={<>{t.name}<small>{Number(t.qty).toLocaleString()} sold</small></>} value={naira(t.amount)} />) : <p className="dr-dim">Nothing sold.</p>}
        </section>
        <section>
          <h2>Keep an eye on</h2>
          <Row label="Sold on credit" value={naira(d.sales.credit)} bad={d.sales.credit > 0} />
          <Row label="Customers owe you in all" value={<Link to="/customers">{naira(d.owed_total)}</Link>} />
          {d.sales.discount > 0 && <Row label="Discounts given" value={naira(d.sales.discount)} />}
          {d.sales.returns_count > 0 && <Row bad label={`Goods returned (${d.sales.returns_count})`} value={naira(d.sales.returns)} />}
          {d.voids.map((v, i) => <Row bad key={i} label={<>{v.doc_no ?? 'A sale'} cancelled<small>by {v.who ?? 'someone'} at {clock(v.at)}</small></>} value={naira(v.total)} />)}
        </section>
        <section>
          <h2>Running low now</h2>
          {d.low.length ? d.low.map(l => <Row key={l.name} label={l.name} bad={Number(l.qty) <= 0} value={Number(l.qty) <= 0 ? 'Finished' : `${Number(l.qty).toLocaleString()} ${pluralUnit(l.unit, Number(l.qty))} left`} />) : <p className="dr-dim">Nothing is running low.</p>}
          {d.low_count > d.low.length && <Link className="rv-more" to="/stock-alerts">See all {d.low_count}</Link>}
        </section>
        {d.expenses.list.length > 0 && (
          <section>
            <h2>Expenses</h2>
            {d.expenses.list.map((e, i) => <Row key={i} label={<>{e.what}{e.who && <small>recorded by {e.who}</small>}</>} value={naira(e.amount)} />)}
          </section>
        )}
      </div>
    </>
  );
}

function StaffTable({ staff, onOpen }: { staff: DayStaff[]; onOpen: (id: string) => void }) {
  if (!staff.length) return <p className="dr-none">Nobody recorded anything on this day.</p>;
  return (
    <div className="dr-staff">
      <table>
        <thead><tr><th>Name</th><th className="r">Sales</th><th className="r">Sold</th><th className="r">Money received</th><th className="r">On credit</th><th className="r">Till</th></tr></thead>
        <tbody>
          {staff.map(s => (
            <tr key={s.id} onClick={() => onOpen(s.id)}>
              <td><button type="button" onClick={e => { e.stopPropagation(); onOpen(s.id); }}>{s.name}</button><small>{ROLE_WORD[s.role ?? ''] ?? 'Former staff'}{s.voids_count ? `, ${s1(s.voids_count, 'sale')} cancelled` : ''}</small></td>
              <td className="r" data-label="Sales">{s.sales_count.toLocaleString()}</td>
              <td className="r is-main" data-label="Sold">{naira(s.sales_total)}</td>
              <td className="r" data-label="Money received">{naira(s.money_in)}</td>
              <td className="r" data-label="On credit">{s.credit > 0 ? naira(s.credit) : <span className="dr-dim">None</span>}</td>
              <td className="r" data-label="Till">{s.variance === null ? <span className="dr-dim">No closed till</span> : <Variance n={Number(s.variance)} />}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Person({ d, s, branch }: { d: DailyReportData; s: DayStaff; branch: string }) {
  const salesQ = useQuery(() => dailyReport.sales(d.day, s.id), [d.day, s.id]);
  const custQ = useQuery(() => customersApi.list().catch(() => []), []);
  const names = useMemo(() => new Map((custQ.data ?? []).map(c => [c.id, `${c.first_name ?? ''} ${c.last_name ?? ''}`.trim() || c.company_store || 'Customer'])), [custQ.data]);
  const tills = d.tills.filter(t => t.who_id === s.id);
  const [all, setAll] = useState(false);
  useEffect(() => setAll(false), [d.day, s.id]);
  const sales = (salesQ.data ?? []).filter(x => !branch || x.branch_id === branch);
  return (
    <>
      <dl className="dr-top is-three">
        <div><dt>Sales made</dt><dd>{naira(s.sales_total)}</dd><span>{s1(s.sales_count, 'sale')}, {s1(Number(s.items), 'item')}</span></div>
        <div><dt>Money received</dt><dd>{naira(s.money_in)}</dd><span>{s.cash > 0 ? `${naira(s.cash)} in cash` : 'No cash'}</span></div>
        <div><dt>Selling time</dt><dd>{s.first_sale ? clock(s.first_sale) : 'No sales'}</dd><span>{s.last_sale ? `First sale. Last one at ${clock(s.last_sale)}` : 'Nothing sold this day'}</span></div>
      </dl>
      <div className="dr-grid">
        <section>
          <h2>What they did</h2>
          {staffLines(s).map(l => <Row key={l.label} bad={l.bad} label={l.count ? `${l.label} (${l.count})` : l.label} value={l.money ? naira(l.value) : l.value.toLocaleString()} />)}
        </section>
        <section>
          <h2>Their till</h2>
          {tills.length ? <Tills tills={tills} names={false} /> : <p className="dr-dim">They did not open a till.</p>}
        </section>
        <section className="is-wide">
          <h2>Their sales</h2>
          {salesQ.error ? <ErrorState message={salesQ.error} onRetry={salesQ.refetch} /> : salesQ.loading && !salesQ.data ? <Loading label="Loading their sales" />
            : sales.length === 0 ? <p className="dr-dim">No sales.</p>
            : (all ? sales : sales.slice(0, 20)).map(x => (
              <Link key={x.id} className="dr-row is-link" to={`/sales?find=${encodeURIComponent(x.doc_no ?? '')}`}>
                <span>{x.doc_no ?? 'Sale'}<small>{clock(x.created_at)}, {x.customer_id ? names.get(x.customer_id) ?? 'Customer' : 'Walk-in customer'}</small></span>
                <span>{x.voided && <i className="badge-danger">Cancelled</i>}{!x.voided && Number(x.balance) > 0 && <i className="badge-warning">{naira(x.balance)} owed</i>} {naira(x.total_amount)}</span>
              </Link>
            ))}
          {!all && sales.length > 20 && <button type="button" className="btn-secondary btn-sm" onClick={() => setAll(true)}>Show all {sales.length}</button>}
        </section>
      </div>
    </>
  );
}

// The same figures, in the owner's inbox every evening.
function EveningEmail() {
  const { tenant, profile } = useAuth();
  const toast = useToast();
  const on = hasFeature(tenant, 'daily_email');
  const q = useQuery(() => dailyReport.email(), []);
  const mut = useMutation(dailyReport.setEmail);
  useEffect(() => { if (mut.error) toast.error(mut.error); }, [mut.error, toast]);
  if (!q.data) return null;
  const { daily_email, daily_email_hour } = q.data;
  const save = async (want: boolean, hour: number) => {
    if ((await mut.mutate(want, hour)) !== null) { q.setData({ daily_email: want, daily_email_hour: hour }); toast.success(want ? 'Your evening summary is on.' : 'Your evening summary is off.'); }
  };
  const hours = [17, 18, 19, 20, 21, 22, 23];
  return (
    <section className="dr-email" data-tour="daily-email">
      <Mail size={20} aria-hidden="true" />
      <div>
        <h2>Get this by email every evening {!on && <PlanChip feature="daily_email" label="Evening summary" tip="Sales, profit, cash expected, who owes you and what is running low, sent to you every evening." />}</h2>
        <p>Sales, profit, cash expected, who sold, who owes you and what is running low{profile?.email ? `, sent to ${profile.email}` : ''}.</p>
      </div>
      {on && (
        <div className="dr-email-set">
          {daily_email && (
            <select value={daily_email_hour} disabled={mut.pending} aria-label="What time" onChange={e => save(true, Number(e.target.value))}>
              {hours.map(h => <option key={h} value={h}>{h - 12}pm</option>)}
            </select>
          )}
          <button type="button" className={daily_email ? 'btn-secondary' : 'btn-primary'} disabled={mut.pending} onClick={() => save(!daily_email, daily_email_hour)}>{daily_email ? 'Turn off' : 'Turn on'}</button>
        </div>
      )}
    </section>
  );
}
