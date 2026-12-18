import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { PackagePlus, ShoppingBag, ShoppingCart, Copy, MessageCircle, Check, X } from 'lucide-react';
import Modal from './Modal';
import { reorder as reorderApi, suppliers as suppliersApi, ReorderSuggestion, Supplier } from '../lib/api';
import { useAuth } from '../lib/AuthContext';
import { whatsappLink } from '../lib/whatsapp';
import { groupBySupplier, reorderMessage } from '../lib/reorderMessage';
import { pluralUnit } from '../lib/units';
import { useQuery, useMutation } from '../lib/hooks';
import { useToast } from '../lib/ToastContext';
import { useBranches } from '../lib/useBranches';
import { Loading } from './DataStates';

// Real, server-computed reorder math (migration 0034, Phase 7a) — daily
// usage, its variability, the learned supplier lead time, a safety margin
// and a cover-days target, all worked out in plain SQL so the numbers can
// be checked. Materials are ordered in bulk as purchase orders. A shop's
// own products (0050, from how fast each one sells) get a Buy link that
// opens the purchase form with the product, quantity and supplier filled in.
// A manufacturer's finished goods are produced, so they get no row.
export default function ReorderSuggestions() {
  const toast = useToast();
  const { multi, myBranchName } = useBranches();
  const { data, loading, refetch } = useQuery<ReorderSuggestion[]>(
    () => reorderApi.suggestions().catch(() => []), []);
  const createMut = useMutation(reorderApi.createOrders);
  const { tenant } = useAuth();
  const suppliersQ = useQuery<Supplier[]>(() => suppliersApi.list().catch(() => []), []);
  const phoneOf = useMemo(() => new Map((suppliersQ.data ?? []).map(s => [s.id, s.phone])), [suppliersQ.data]);
  const [copied, setCopied] = useState<string | null>(null);
  const [review, setReview] = useState<{ key: string; name: string; phone: string | null; text: string } | null>(null);

  const needed = useMemo(() => (data ?? []).filter(s => s.suggested_qty > 0), [data]);
  const groups = useMemo(() => groupBySupplier(needed), [needed]);

  const copyGroup = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      toast.success('Copied. Paste it into WhatsApp.');
      window.setTimeout(() => setCopied(c => (c === key ? null : c)), 2000);
    } catch {
      toast.error('Could not copy. Use the WhatsApp button instead.');
    }
  };
  const neededMaterials = useMemo(() => needed.filter(s => s.product_kind === 'material'), [needed]);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // Everything needed starts checked, once per load of the suggestion list.
  useEffect(() => { setSelected(new Set(neededMaterials.map(s => s.product_id))); }, [neededMaterials.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id: string) => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const createOrders = async () => {
    const ids = Array.from(selected);
    if (ids.length === 0) { toast.error('Select at least one material to order.'); return; }
    const res = await createMut.mutate(ids);
    if (!res) { toast.error(createMut.error ?? 'Could not create purchase orders.'); return; }
    const orderedCount = res.created.length;
    const skippedCount = res.skipped.length;
    if (orderedCount > 0) {
      toast.success(`${orderedCount} purchase order${orderedCount !== 1 ? 's' : ''} created. Check Purchases.`);
    }
    if (skippedCount > 0) {
      toast.error(`${skippedCount} material${skippedCount !== 1 ? 's' : ''} skipped, no supplier on record yet: ${res.skipped.map(s => s.name).join(', ')}.`);
    }
    refetch();
  };

  if (loading) return <Loading label="Working out what to reorder…" />;
  if (needed.length === 0) return null;

  return (
    <div className="card" style={{ marginTop: '1.5rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
        <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <PackagePlus size={18} color="#2563eb" />
          Reorder Suggestions{multi ? `: ${myBranchName}` : ''}
        </h3>
        {neededMaterials.length > 0 && (
          <button className="btn-primary btn-sm" disabled={selected.size === 0 || createMut.pending} onClick={createOrders}>
            <ShoppingBag size={14} /> {createMut.pending ? 'Creating…' : `Create Purchase Order${selected.size !== 1 ? 's' : ''}`}
          </button>
        )}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        {needed.map(s => s.product_kind === 'finished_good' ? (
          <div key={s.product_id}
               style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start', padding: '0.6rem 0.75rem', border: '1px solid #e2e8f0', borderRadius: 8 }}>
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                <strong>{s.name}</strong>
                <span style={{ color: '#2563eb', fontWeight: 600 }}>
                  Buy {s.suggested_qty.toLocaleString()} {pluralUnit(s.unit ?? 'unit', s.suggested_qty)}
                </span>
              </div>
              <p style={{ color: '#64748b', fontSize: '0.82rem', margin: '0.25rem 0 0' }}>{s.reason}</p>
            </div>
            <Link className="btn-secondary btn-sm" style={{ flexShrink: 0 }}
                  to={`/purchases?restock=${s.product_id}&qty=${s.suggested_qty}${s.supplier_id ? `&supplier=${s.supplier_id}` : ''}`}
                  aria-label={`Buy ${s.suggested_qty} ${s.unit ?? 'units'} of ${s.name}`}>
              <ShoppingCart size={14} aria-hidden="true" /> Buy
            </Link>
          </div>
        ) : (
          <label key={s.product_id}
                 style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start', padding: '0.6rem 0.75rem', border: '1px solid #e2e8f0', borderRadius: 8, cursor: 'pointer' }}>
            <input type="checkbox" style={{ width: 'auto', marginTop: 3 }} checked={selected.has(s.product_id)} onChange={() => toggle(s.product_id)} />
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                <strong>{s.name}</strong>
                <span style={{ color: '#2563eb', fontWeight: 600 }}>
                  Order {s.suggested_qty.toLocaleString()} {pluralUnit(s.unit ?? 'unit', s.suggested_qty)}
                </span>
              </div>
              <p style={{ color: '#64748b', fontSize: '0.82rem', margin: '0.25rem 0 0' }}>{s.reason}</p>
              {!s.supplier_id && (
                <p style={{ color: '#dc2626', fontSize: '0.78rem', margin: '0.25rem 0 0' }}>
                  No supplier on record for this material yet, so it will be skipped when creating orders.
                </p>
              )}
            </div>
          </label>
        ))}
      </div>

      {groups.length > 0 && (
        <div className="reorder-send">
          <h4>Send the list to your suppliers</h4>
          <p>One message per supplier, ready for WhatsApp.</p>
          {groups.map(g => {
            const key = g.supplierId ?? 'none';
            const msg = reorderMessage(g, tenant?.name);
            const phone = g.supplierId ? phoneOf.get(g.supplierId) : null;
            return (
              <div className="reorder-send-row" key={key}>
                <div className="reorder-send-who">
                  <strong>{g.supplierName}</strong>
                  <span>{g.items.length} item{g.items.length === 1 ? '' : 's'}: {g.items.slice(0, 3).map(i => i.name).join(', ')}{g.items.length > 3 ? '…' : ''}</span>
                </div>
                <div className="reorder-send-actions">
                  <button type="button" className="btn-secondary btn-sm reorder-wa" onClick={() => setReview({ key, name: g.supplierName, phone: phone ?? null, text: msg })}
                          aria-haspopup="dialog" aria-label={`Review and send the order to ${g.supplierName}`}>
                    <MessageCircle size={14} aria-hidden="true" /> Review and send
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {review && (
        <Modal onClose={() => setReview(null)} maxWidth={520}>
          <div className="modal-header">
            <h2>Order for {review.name}</h2>
            <button className="close-btn" onClick={() => setReview(null)} aria-label="Close"><X size={18} /></button>
          </div>
          <div className="modal-body reorder-review">
            <p className="reorder-review-to">
              {review.phone ? <>Sends to <strong>{review.phone}</strong> on WhatsApp.</> : <>No phone number saved for this supplier, so WhatsApp will ask you to pick the chat.</>}
            </p>
            <label htmlFor="reorder-msg">Message <span>(you can change it before sending)</span></label>
            <textarea id="reorder-msg" rows={10} value={review.text} onChange={e => setReview(r => r && { ...r, text: e.target.value })} />
          </div>
          <div className="modal-footer">
            <button type="button" className="btn-secondary" onClick={() => copyGroup(review.key, review.text)}>
              {copied === review.key ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />} {copied === review.key ? 'Copied' : 'Copy'}
            </button>
            <a className="btn-primary" href={whatsappLink(review.phone, review.text)} target="_blank" rel="noopener noreferrer" onClick={() => setReview(null)}>
              <MessageCircle size={15} aria-hidden="true" /> Send on WhatsApp
            </a>
          </div>
        </Modal>
      )}
    </div>
  );
}
