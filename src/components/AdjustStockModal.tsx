import React, { useMemo, useState, useCallback } from 'react';
import { X, Plus, Minus } from 'lucide-react';
import Modal from './Modal';
import NumberInput from './NumberInput';
import { stock } from '../lib/api';
import { useMutation } from '../lib/hooks';
import { useToast } from '../lib/ToastContext';
import { useBranches } from '../lib/useBranches';
import { addDays } from '../lib/batches';
import { pluralUnit } from '../lib/units';

interface Props {
  kind: 'material' | 'finished_good';
  productId: string;
  productName: string;
  unit?: string | null;
  /** Current quantity per branch id, so the dialog can preview the result. */
  qtyAt: (branchId: string) => number;
  /** Admins in a multi-branch company may adjust any branch. */
  canChooseBranch?: boolean;
  /** The item tracks batches: ask for batch number and dates when adding. */
  tracksBatches?: boolean;
  /** Product shelf life, to fill the expiry from the manufacture date. */
  shelfLifeDays?: number | null;
  onClose: () => void;
  onDone: () => void;
}

const ADD_REASONS = ['Opening balance', 'Found in stock count', 'Returned by customer', 'Other'];
const REMOVE_REASONS = ['Damaged', 'Expired', 'Missing in stock count', 'Used internally', 'Other'];

// Stock only moves through the engine now (migration 0020), so this is the
// one door for everything that isn't a purchase, production run, sale or
// transfer: opening balances, and whatever a physical count turns up.
export default function AdjustStockModal({
  kind, productId, productName, unit, qtyAt, canChooseBranch, tracksBatches, shelfLifeDays, onClose, onDone,
}: Props) {
  const toast = useToast();
  const { multi, active, myBranchId, nameOf } = useBranches();
  const adjustMut = useMutation(stock.adjust);

  const [branchId, setBranchId] = useState<string>(myBranchId ?? '');
  const [direction, setDirection] = useState<'add' | 'remove'>('add');
  const [qty, setQty] = useState(0);
  const [unitCost, setUnitCost] = useState<number | ''>('');
  const [reason, setReason] = useState(ADD_REASONS[0]);
  const [note, setNote] = useState('');
  const [batchNo, setBatchNo] = useState('');
  const [mfg, setMfg] = useState('');
  const [expiry, setExpiry] = useState('');

  const effectiveBranch = branchId || myBranchId || '';
  const now = effectiveBranch ? qtyAt(effectiveBranch) : 0;
  const after = direction === 'add' ? now + qty : now - qty;
  const reasons = direction === 'add' ? ADD_REASONS : REMOVE_REASONS;
  const u = useCallback((n: number) => (unit ? ` ${pluralUnit(unit, n)}` : ''), [unit]);
  const askBatch = tracksBatches && direction === 'add';

  const problem = useMemo(() => {
    if (!qty || qty <= 0) return 'Enter a quantity above zero.';
    if (direction === 'remove' && qty > now) return `Only ${now.toLocaleString()}${u(now)} here to remove.`;
    if (reason === 'Other' && !note.trim()) return 'Say briefly what happened.';
    if (askBatch && mfg && expiry && expiry <= mfg) return 'The expiry date must be after the manufacture date.';
    return null;
  }, [qty, direction, now, u, reason, note, askBatch, mfg, expiry]);

  const switchDirection = (d: 'add' | 'remove') => {
    setDirection(d);
    setReason((d === 'add' ? ADD_REASONS : REMOVE_REASONS)[0]);
  };

  const onMfg = (v: string) => {
    setMfg(v);
    if (v && shelfLifeDays && !expiry) setExpiry(addDays(v, shelfLifeDays));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (problem) { toast.error(problem); return; }
    const res = await adjustMut.mutate({
      branchId: effectiveBranch,
      kind,
      productId,
      qtyDelta: direction === 'add' ? qty : -qty,
      unitCost: direction === 'add' && unitCost !== '' ? Number(unitCost) : null,
      reason: note.trim() ? `${reason} — ${note.trim()}` : reason,
      ...(askBatch ? {
        batchNo: batchNo.trim() || null,
        mfg: kind === 'finished_good' ? mfg || null : null,
        expiry: expiry || null,
      } : {}),
    });
    if (res !== null) {
      toast.success(`${productName}: ${direction === 'add' ? 'added' : 'removed'} ${qty.toLocaleString()}${u(qty)}${multi ? ` at ${nameOf(effectiveBranch)}` : ''}.`);
      onDone();
    } else {
      toast.error(adjustMut.error ?? 'Could not adjust stock.');
    }
  };

  return (
    <Modal onClose={onClose} maxWidth={440}>
      <div className="modal-header">
        <h2>Adjust stock<small className="modal-sub">{productName}</small></h2>
        <button className="close-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
      </div>
      <form onSubmit={submit}>
        <div className="modal-body">
          {multi && canChooseBranch && (
            <div className="form-group">
              <label htmlFor="adj-branch">Branch</label>
              <select id="adj-branch" value={effectiveBranch} onChange={e => setBranchId(e.target.value)}>
                {active.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
          )}

          <div className="form-group">
            <span className="form-label" id="adj-dir">What happened?</span>
            <div className="seg" role="radiogroup" aria-labelledby="adj-dir">
              <button type="button" role="radio" aria-checked={direction === 'add'}
                      className={direction === 'add' ? 'is-on' : ''} onClick={() => switchDirection('add')}>
                <Plus size={15} aria-hidden="true" /> Add stock
              </button>
              <button type="button" role="radio" aria-checked={direction === 'remove'}
                      className={direction === 'remove' ? 'is-on is-remove' : ''} onClick={() => switchDirection('remove')}>
                <Minus size={15} aria-hidden="true" /> Remove stock
              </button>
            </div>
          </div>

          <div className="grid-2">
            <div className="form-group">
              <label htmlFor="adj-qty">How many{unit ? ` (${unit})` : ''}</label>
              <NumberInput id="adj-qty" value={qty} onChange={setQty} />
            </div>
            <div className="form-group">
              <label htmlFor="adj-reason">Reason</label>
              <select id="adj-reason" value={reason} onChange={e => setReason(e.target.value)}>
                {reasons.map(r => <option key={r}>{r}</option>)}
              </select>
            </div>
          </div>

          {direction === 'add' && (
            <div className="form-group">
              <label htmlFor="adj-cost">What each one cost you (₦)</label>
              <NumberInput id="adj-cost" value={unitCost === '' ? 0 : unitCost} onChange={v => setUnitCost(v)} />
              <small className="form-hint">
                Profit on these is worked out from this. Leave at 0 to use the last cost you paid.
              </small>
            </div>
          )}

          {askBatch && (
            <>
              <div className="form-group">
                <label>{kind === 'material' ? "Supplier's batch number" : 'Batch number'} (as printed on the pack)</label>
                <input value={batchNo} onChange={e => setBatchNo(e.target.value)} placeholder="Optional" maxLength={40} />
              </div>
              <div className="grid-2">
                {kind === 'finished_good' && (
                  <div className="form-group">
                    <label>Made on</label>
                    <input type="date" value={mfg} onChange={e => onMfg(e.target.value)} />
                  </div>
                )}
                <div className="form-group">
                  <label>Expires on</label>
                  <input type="date" value={expiry} onChange={e => setExpiry(e.target.value)} />
                </div>
              </div>
            </>
          )}

          {direction === 'remove' && tracksBatches && (
            <small className="form-hint adj-batch-note">
              This takes stock from the oldest batches first. To write off one particular batch, use Batches.
            </small>
          )}

          <div className="form-group">
            <label htmlFor="adj-note">Note {reason === 'Other' ? '' : '(optional)'}</label>
            <input id="adj-note" value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. counted on Friday" />
          </div>

          <div className="adj-preview" aria-live="polite">
            <div><span>Now{multi ? ` at ${nameOf(effectiveBranch)}` : ''}</span><strong>{now.toLocaleString()}{u(now)}</strong></div>
            <span className="adj-arrow" aria-hidden="true">→</span>
            <div className={after < now ? 'is-down' : after > now ? 'is-up' : ''}><span>After this</span><strong>{Math.max(after, 0).toLocaleString()}{u(Math.max(after, 0))}</strong></div>
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className={direction === 'remove' ? 'btn-danger' : 'btn-primary'}
                  disabled={adjustMut.pending || !!problem}>
            {adjustMut.pending ? 'Saving…' : direction === 'add' ? 'Add stock' : 'Remove stock'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
