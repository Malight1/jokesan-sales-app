import React, { useState } from 'react';
import { FileText, CheckCircle2, XCircle, Send } from 'lucide-react';
import PlanLock from '../components/PlanLock';
import { hasFeature } from '../lib/features';
import {
  deliveries as deliveriesApi, sales as salesApi, customers as customersApi, finishedGoods as goodsApi, branding,
  Delivery, DeliveryStatus, SalesOrder, Customer, FinishedGood,
} from '../lib/api';
import { useQuery, useMutation } from '../lib/hooks';
import { useToast } from '../lib/ToastContext';
import { useAuth } from '../lib/AuthContext';
import { generateWaybillPdf } from '../lib/invoice';
import { Loading, ErrorState } from '../components/DataStates';
import DataTable, { Column, RowAction } from '../components/DataTable';
import Modal from '../components/Modal';
import StockViews from '../components/StockViews';

const STATUS_BADGE: Record<DeliveryStatus, string> = {
  pending: 'badge-gray', dispatched: 'badge-primary', delivered: 'badge-success', failed: 'badge-danger',
};
const STATUS_LABEL: Record<DeliveryStatus, string> = {
  pending: 'Not sent yet', dispatched: 'On the road', delivered: 'Delivered', failed: 'Failed',
};

export default function Deliveries() {
  const toast = useToast();
  const { tenant } = useAuth();
  const { data: rows, loading, error, refetch } = useQuery<Delivery[]>(() => deliveriesApi.list(), [], { cacheKey: 'deliveries-list' });
  const { data: sales } = useQuery<SalesOrder[]>(() => salesApi.list(), [], { cacheKey: 'deliveries-sales' });
  const { data: customers } = useQuery<Customer[]>(() => customersApi.list(), [], { cacheKey: 'deliveries-customers' });
  const { data: goods } = useQuery<FinishedGood[]>(() => goodsApi.list(), [], { cacheKey: 'deliveries-goods' });

  const [dispatchFor, setDispatchFor] = useState<Delivery | null>(null);
  const [deliverFor, setDeliverFor] = useState<Delivery | null>(null);
  const [failFor, setFailFor] = useState<Delivery | null>(null);
  const [view, setView] = useState<'all' | DeliveryStatus>('all');

  const saleFor = (id: string) => sales?.find(s => s.id === id);
  const customerName = (id: string | null | undefined) => {
    const c = customers?.find(x => x.id === id);
    return c ? `${c.first_name ?? ''} ${c.last_name ?? ''}`.trim() || c.company_store || 'Customer' : 'Walk-in';
  };
  const invoiceNo = (id: string) => saleFor(id)?.doc_no || 'INV-' + id.slice(0, 8).toUpperCase();

  const downloadWaybill = async (d: Delivery) => {
    try {
      const detail = await deliveriesApi.detail(d.id);
      const so = saleFor(d.sales_order_id);
      const saleDetail = await salesApi.detail(d.sales_order_id);
      let logo: string | null = null;
      if (tenant?.logo_url) { try { logo = await branding.toDataUrl(tenant.logo_url); } catch { /* skip logo */ } }
      const itemsById = new Map<string, any>((saleDetail.sale_items ?? []).map((i: any) => [i.id, i]));
      await generateWaybillPdf({
        companyName: tenant?.name ?? 'My Business',
        docNo: d.doc_no ?? d.id.slice(0, 8).toUpperCase(),
        date: d.created_at.split('T')[0],
        customerName: customerName(so?.customer_id),
        destination: d.destination,
        driverName: d.driver_name,
        vehicleNo: d.vehicle_no,
        note: d.note,
        items: (detail.delivery_items ?? []).map((di: any) => {
          const si = itemsById.get(di.sale_item_id);
          const g = goods?.find(x => x.id === si?.finished_good_id);
          return { name: g?.name ?? 'Item', qty: di.qty, unit: g?.unit };
        }),
        tin: tenant?.tin, logoDataUrl: logo,
      });
    } catch (e: any) {
      toast.error(e.message ?? 'Could not generate the waybill.');
    }
  };

  const when = (iso: string | null) => iso
    ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  const statusNote = (d: Delivery) =>
    d.status === 'delivered' ? [when(d.delivered_at), d.received_by_name && `to ${d.received_by_name}`].filter(Boolean).join(' ')
    : d.status === 'dispatched' ? `Left ${when(d.dispatched_at)}`
    : d.status === 'failed' ? (d.note || '') : '';
  // The one thing to do next, as a visible button rather than buried in a menu.
  const nextStep = (d: Delivery) =>
    d.status === 'pending' ? <button type="button" className="btn-secondary btn-sm" onClick={e => { e.stopPropagation(); setDispatchFor(d); }}><Send size={14} /> Send out</button>
    : d.status === 'dispatched' ? <button type="button" className="btn-primary btn-sm" onClick={e => { e.stopPropagation(); setDeliverFor(d); }}><CheckCircle2 size={14} /> Mark delivered</button>
    : null;

  const columns: Column<Delivery>[] = [
    { key: 'doc_no', header: 'Delivery note', value: d => d.doc_no ?? '',
      render: d => <span className="item-cell"><strong className="tabular">{d.doc_no}</strong><small>for {invoiceNo(d.sales_order_id)}</small></span> },
    { key: 'customer', header: 'Customer', value: d => customerName(saleFor(d.sales_order_id)?.customer_id),
      render: d => <span className="item-cell"><strong>{customerName(saleFor(d.sales_order_id)?.customer_id)}</strong>{d.destination && <small>{d.destination}</small>}</span> },
    { key: 'driver', header: 'Driver', value: d => d.driver_name ?? '',
      render: d => d.driver_name
        ? <span className="item-cell"><span>{d.driver_name}</span>{d.vehicle_no && <small>{d.vehicle_no}</small>}</span>
        : <span className="text-muted">Not assigned</span> },
    { key: 'status', header: 'Status', value: d => STATUS_LABEL[d.status],
      render: d => <span className="item-cell"><span className={STATUS_BADGE[d.status]}>{STATUS_LABEL[d.status]}</span>{statusNote(d) && <small>{statusNote(d)}</small>}</span> },
    { key: 'next', header: 'Next step', value: () => '', align: 'right', render: d => nextStep(d) },
  ];
  const all = rows ?? [];
  const n = (st: DeliveryStatus) => all.filter(d => d.status === st).length;
  const VIEWS = [
    { key: 'all', label: 'All', count: all.length },
    { key: 'pending', label: 'Not sent yet', count: n('pending'), tone: 'warn' as const },
    { key: 'dispatched', label: 'On the road', count: n('dispatched') },
    { key: 'delivered', label: 'Delivered', count: n('delivered') },
    ...(n('failed') > 0 ? [{ key: 'failed', label: 'Failed', count: n('failed'), tone: 'danger' as const }] : []),
  ];

  const rowActions: RowAction<Delivery>[] = [
    { icon: <Send size={15} />, label: 'Send out', onClick: setDispatchFor, show: d => d.status === 'pending' },
    { icon: <CheckCircle2 size={15} />, label: 'Mark delivered', onClick: setDeliverFor, show: d => d.status === 'dispatched' },
    { icon: <FileText size={15} />, label: 'Download waybill', onClick: downloadWaybill },
    { icon: <XCircle size={15} />, label: 'Mark failed', onClick: setFailFor, show: d => d.status === 'pending' || d.status === 'dispatched', variant: 'danger' },
  ];

  if (!hasFeature(tenant, 'deliveries')) return (
    <div>
      <div className="page-header"><div className="page-title"><h1>Deliveries</h1><p>Waybills and delivery status</p></div></div>
      <PlanLock feature="deliveries" title="Know where every delivery is" preview="list"
        points={['Waybills and delivery notes as a PDF', 'Mark goods sent, delivered or failed', 'See what is still on the road at a glance']}>
        <p>Track what happens after goods leave your shop.</p>
      </PlanLock>
    </div>
  );
  if (loading) return <Loading shape="table" label="Loading deliveries" />;
  if (error) return <ErrorState message={error} onRetry={refetch} />;

  return (
    <div>
      <div className="page-header">
        <div className="page-title">
          <h1>Deliveries</h1>
          <p>{all.length > 0
            ? `${n('pending')} waiting to go out · ${n('dispatched')} on the road`
            : 'Waybills for goods you deliver, and where each one is now.'}</p>
        </div>
      </div>

      <DataTable
        columns={columns}
        rows={all.filter(d => view === 'all' || d.status === view)}
        views={all.length > 0 ? <StockViews views={VIEWS} value={view} onChange={k => setView(k as typeof view)} label="Show deliveries" /> : null}
        mobileRow={d => (
          <>
            <span className="dt-m-main">
              <strong>{customerName(saleFor(d.sales_order_id)?.customer_id)}</strong>
              <small>{[d.doc_no, d.destination].filter(Boolean).join(' · ')}</small>
            </span>
            <span className="dt-m-side">
              <span className={STATUS_BADGE[d.status]}>{STATUS_LABEL[d.status]}</span>
              {d.driver_name && <small>{d.driver_name}</small>}
            </span>
          </>
        )}
        getRowKey={d => d.id}
        rowActions={rowActions}
        searchKeys={[d => d.doc_no ?? '', d => d.destination ?? '', d => d.driver_name ?? '', d => customerName(saleFor(d.sales_order_id)?.customer_id), d => invoiceNo(d.sales_order_id)]}
        searchPlaceholder="Search customer, driver or address…"
        emptyMessage={view !== 'all' ? 'No deliveries in this view.' : 'No delivery notes yet. Open a sale and choose "Create delivery note".'}
      />

      {dispatchFor && (
        <DispatchModal delivery={dispatchFor} onClose={() => setDispatchFor(null)} onDone={() => { setDispatchFor(null); refetch(); }} />
      )}
      {deliverFor && (
        <DeliverModal delivery={deliverFor} tenantId={tenant?.id ?? ''} onClose={() => setDeliverFor(null)} onDone={() => { setDeliverFor(null); refetch(); }} />
      )}
      {failFor && (
        <FailModal delivery={failFor} onClose={() => setFailFor(null)} onDone={() => { setFailFor(null); refetch(); }} />
      )}
    </div>
  );
}

function DispatchModal({ delivery, onClose, onDone }: { delivery: Delivery; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [driverName, setDriverName] = useState(delivery.driver_name ?? '');
  const [vehicleNo, setVehicleNo] = useState(delivery.vehicle_no ?? '');
  const mut = useMutation(deliveriesApi.dispatch);

  const submit = async () => {
    const res = await mut.mutate(delivery.id, driverName.trim() || null, vehicleNo.trim() || null);
    if (res !== null) { toast.success(`${delivery.doc_no} is on the road.`); onDone(); }
    else toast.error(mut.error ?? 'Could not dispatch.');
  };

  return (
    <Modal onClose={onClose} maxWidth={360}>
      <div className="modal-header"><h2>Send out {delivery.doc_no}</h2></div>
      <div className="modal-body">
        {mut.error && <ErrorState message={mut.error} />}
        <div className="form-group"><label htmlFor="dl-driver">Driver</label><input id="dl-driver" value={driverName} onChange={e => setDriverName(e.target.value)} /></div>
        <div className="form-group"><label htmlFor="dl-vehicle">Vehicle number</label><input id="dl-vehicle" value={vehicleNo} onChange={e => setVehicleNo(e.target.value)} /></div>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn-primary" disabled={mut.pending} onClick={submit}>{mut.pending ? 'Saving…' : 'Send out'}</button>
      </div>
    </Modal>
  );
}

function DeliverModal({ delivery, tenantId, onClose, onDone }: { delivery: Delivery; tenantId: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [receivedBy, setReceivedBy] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mut = useMutation(deliveriesApi.markDelivered);

  const submit = async () => {
    setUploading(true);
    setError(null);
    try {
      let proofUrl: string | null = null;
      if (file) proofUrl = await deliveriesApi.uploadProof(tenantId, delivery.id, file);
      const res = await mut.mutate(delivery.id, receivedBy.trim() || null, proofUrl);
      if (res !== null) { toast.success(`${delivery.doc_no} marked delivered.`); onDone(); }
      else setError(mut.error ?? 'Could not update.');
    } catch (e: any) {
      setError(e.message ?? 'Could not upload the proof photo.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <Modal onClose={onClose} maxWidth={360}>
      <div className="modal-header"><h2>Mark {delivery.doc_no} delivered</h2></div>
      <div className="modal-body">
        {error && <ErrorState message={error} />}
        <div className="form-group"><label htmlFor="dl-recv">Received by</label><input id="dl-recv" value={receivedBy} onChange={e => setReceivedBy(e.target.value)} placeholder="Who took the goods" /></div>
        <div className="form-group">
          <label htmlFor="dl-proof">Proof of delivery (optional photo)</label>
          <input id="dl-proof" type="file" accept="image/*" onChange={e => setFile(e.target.files?.[0] ?? null)} />
        </div>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn-primary" disabled={uploading || mut.pending} onClick={submit}>
          {uploading || mut.pending ? 'Saving…' : 'Mark delivered'}
        </button>
      </div>
    </Modal>
  );
}

function FailModal({ delivery, onClose, onDone }: { delivery: Delivery; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [note, setNote] = useState('');
  const mut = useMutation(deliveriesApi.markFailed);

  const submit = async () => {
    const res = await mut.mutate(delivery.id, note.trim() || null);
    if (res !== null) { toast.success(`${delivery.doc_no} marked failed.`); onDone(); }
    else toast.error(mut.error ?? 'Could not update.');
  };

  return (
    <Modal onClose={onClose} maxWidth={360}>
      <div className="modal-header"><h2>Mark {delivery.doc_no} failed</h2></div>
      <div className="modal-body">
        {mut.error && <ErrorState message={mut.error} />}
        <p className="form-hint adj-batch-note">
          You can put these goods on a new delivery note afterwards.
        </p>
        <div className="form-group"><label htmlFor="dl-reason">Reason</label><input id="dl-reason" value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. truck broke down" /></div>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn-primary" disabled={mut.pending} onClick={submit}>{mut.pending ? 'Saving…' : 'Mark Failed'}</button>
      </div>
    </Modal>
  );
}
