import React, { useMemo, useState } from 'react';
import { auditLog, team, AuditLogEntry, TeamMember } from '../lib/api';
import { useQuery } from '../lib/hooks';
import DataTable, { Column } from '../components/DataTable';

const startOfYear = (y: number) => `${y}-01-01`;
const endOfYear = (y: number) => `${y}-12-31`;
const todayStr = () => new Date().toISOString().split('T')[0];
const daysAgoStr = (n: number) => new Date(Date.now() - n * 86400000).toISOString().split('T')[0];

const sentence = (t: string) => { const s = t.replace(/[._]/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); };
const MONEY = /price|amount|total|cost|discount|value|balance|variance|limit|cash/i;
const BARE = new Set(['name', 'doc_no', 'customer', 'supplier', 'product']);   // the thing itself: no label needed

// What changed, in words the owner uses: "Kings Oil 1L, \u20a63,400 to \u20a63,600",
// not "name: Kings Oil 1L, from: 3400, to: 3600".
function formatMeta(meta: Record<string, any> | null, action = ''): string {
  if (!meta) return '';
  const show = (v: any, key: string): string => {
    if (v === null || v === undefined || v === '') return 'nothing';
    if (typeof v === 'boolean') return v ? 'yes' : 'no';
    if (Array.isArray(v)) return v.map(x => show(x, key)).join(', ');
    if (typeof v === 'object') return 'from' in v || 'to' in v || 'old' in v || 'new' in v
      ? `${show(v.from ?? v.old, key)} to ${show(v.to ?? v.new, key)}`
      : Object.entries(v).map(([k, x]) => `${sentence(k).toLowerCase()} ${show(x, k)}`).join(', ');
    const n = Number(v);
    if (MONEY.test(key) && typeof v !== 'string' && Number.isFinite(n)) return `${n < 0 ? '-' : ''}\u20a6${Math.abs(n).toLocaleString('en-NG')}`;
    if (typeof v === 'number') return v.toLocaleString('en-NG');
    return /^[a-z]+(_[a-z]+)+$/.test(v) ? sentence(v) : String(v);
  };
  const rest = { ...meta }, out: string[] = [];
  for (const k of Object.keys(rest)) if (BARE.has(k)) { out.push(show(rest[k], k)); delete rest[k]; }
  const pair = ['from', 'to'].every(k => k in rest) ? ['from', 'to'] : ['old', 'new'].every(k => k in rest) ? ['old', 'new'] : null;
  if (pair) { out.push(`${show(rest[pair[0]], action)} to ${show(rest[pair[1]], action)}`); delete rest[pair[0]]; delete rest[pair[1]]; }
  for (const [k, v] of Object.entries(rest)) {
    if (/(^|_)id$/.test(k)) continue;                       // a row id means nothing to a person
    out.push(k === 'field' || k === 'to' ? show(v, k) : `${sentence(k)}: ${show(v, k)}`);
  }
  return out.join(', ');
}

const NICE: Record<string, string> = { offline_entries: 'Offline sale', stock_counts: 'Stock count', deposits: 'Deposit', finished_goods: 'Product', raw_materials: 'Material', sales_orders: 'Sale', profiles: 'Team member', tenants: 'Business settings', purchase_orders: 'Purchase', production_runs: 'Production' };
const prettyEntity = (e: string | null) => e ? (NICE[e] ?? sentence(e)) : '';
const DID: Record<string, string> = { stock_count_started: 'Started a stock count', stock_count_cancelled: 'Cancelled a stock count', stock_count_finished: 'Corrected stock from a count', deposit_started: 'Took a first deposit', deposit_payment: 'Took a deposit payment', deposit_collected: 'Deposit goods collected', deposit_cancelled: 'Cancelled a deposit', price_change: 'Changed a price', sale_void: 'Cancelled a sale', discount_override: 'Approved a discount', role_change: 'Changed a role', stock_adjustment: 'Adjusted stock', settings_update: 'Changed settings', below_cost_sale: 'Sold below cost', offline_entry_refused: 'Offline sale needs checking', offline_entry_recorded: 'Recorded an offline sale', offline_entry_dismissed: 'Left out an offline sale', offline_gap_settled: 'Explained a missing offline sale' };
const prettyAction = (a: string) => DID[a] ?? sentence(a);
const when = (d: string) => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const day = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

export default function Audit() {
  const year = new Date().getFullYear();
  const [from, setFrom] = useState(startOfYear(year));
  const [to, setTo] = useState(todayStr());

  const { data: rows, loading, error, refetch } = useQuery<AuditLogEntry[]>(
    () => auditLog.list({ from: `${from}T00:00:00`, to: `${to}T23:59:59` }),
    [from, to],
  );
  const { data: people } = useQuery<TeamMember[]>(() => team.members(), []);

  const userName = useMemo(() => {
    const m = new Map((people ?? []).map(p => [p.id, p.full_name || p.email || 'Unknown']));
    return (id: string | null) => id ? (m.get(id) ?? 'Deleted user') : 'System';
  }, [people]);

  const columns: Column<AuditLogEntry>[] = [
    { key: 'created_at', header: 'Date', value: r => r.created_at,
      render: r => <span style={{ whiteSpace: 'nowrap' }}>{when(r.created_at)}</span> },
    { key: 'user', header: 'Who', value: r => userName(r.user_id) },
    { key: 'action', header: 'What they did', value: r => prettyAction(r.action),
      render: r => <strong>{prettyAction(r.action)}</strong> },
    { key: 'entity', header: 'On', value: r => prettyEntity(r.entity) },
    { key: 'meta', header: 'Details', value: r => formatMeta(r.meta, r.action), sortable: false },
  ];

  return (
    <div>
      <div className="page-header">
        <div className="page-title">
          <h1>Audit Log</h1>
          <p>{rows ? `${rows.length} ${rows.length === 1 ? 'event' : 'events'}, ${day(from)} to ${day(to)}. Nothing here can be edited or deleted.` : ' '}</p>
        </div>
      </div>

      <div className="al-range">
        <div className="form-group" style={{ marginBottom: 0 }}>
          <label htmlFor="al-from">From</label>
          <input id="al-from" type="date" value={from} onChange={e => setFrom(e.target.value)} />
        </div>
        <div className="form-group" style={{ marginBottom: 0 }}>
          <label htmlFor="al-to">To</label>
          <input id="al-to" type="date" value={to} onChange={e => setTo(e.target.value)} />
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
          <button type="button" className="btn-secondary btn-sm" onClick={() => { setFrom(daysAgoStr(30)); setTo(todayStr()); }}>Last 30 days</button>
          <button type="button" className="btn-secondary btn-sm" onClick={() => { setFrom(startOfYear(year)); setTo(todayStr()); }}>This year</button>
          <button type="button" className="btn-secondary btn-sm" onClick={() => { setFrom(startOfYear(year - 1)); setTo(endOfYear(year - 1)); }}>{year - 1}</button>
          <button type="button" className="btn-secondary btn-sm" onClick={() => { setFrom('2000-01-01'); setTo(todayStr()); }}>All time</button>
        </div>
      </div>

      <DataTable
        columns={columns}
        rows={rows}
        loading={loading}
        error={error}
        onRetry={refetch}
        getRowKey={r => r.id}
        searchKeys={[r => prettyAction(r.action), r => prettyEntity(r.entity), r => r.entity_id ?? '', r => userName(r.user_id), r => formatMeta(r.meta, r.action)]}
        searchPlaceholder="Search the audit log…"
        mobileRow={r => (
          <>
            <span className="dt-m-main"><strong>{prettyAction(r.action)}</strong><small>{formatMeta(r.meta, r.action) || prettyEntity(r.entity)}</small></span>
            <span className="dt-m-side"><small>{userName(r.user_id)}</small><small>{when(r.created_at)}</small></span>
          </>
        )}
        exportName={`audit-log-${from}-to-${to}`}
        exportTitle="Audit Log"
        emptyMessage="No audit events in this range."
      />
    </div>
  );
}
