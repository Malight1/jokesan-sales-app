import React, { useMemo, useState } from 'react';
import { ArrowLeft, Pencil, Plus, Trash2, X } from 'lucide-react';
import { productGroups, FinishedGood, ProductGroup } from '../lib/api';
import { useMutation } from '../lib/hooks';
import { useToast } from '../lib/ToastContext';
import Modal from './Modal';
import SearchSelect from './SearchSelect';
import { ErrorState } from './DataStates';
import './ProductGroupsModal.scss';

// The till's groups (Drinks, Soap, Noodles): add one, name it, pick what
// belongs in it. A product sits in one group.
export default function ProductGroupsModal({ groups, goods, eg, onClose, onChanged }: {
  groups: ProductGroup[]; goods: FinishedGood[]; eg: string; onClose: () => void; onChanged: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const [filling, setFilling] = useState<ProductGroup | null>(null);
  const addMut = useMutation(productGroups.create);
  const renameMut = useMutation(productGroups.rename);
  const removeMut = useMutation(productGroups.remove);
  const nice = (m: string | null) => (m && /duplicate|unique/i.test(m) ? 'You already have a group with that name.' : m);
  const error = nice(addMut.error ?? renameMut.error ?? removeMut.error);
  const inGroup = useMemo(() => {
    const m = new Map<string, number>();
    goods.forEach(g => { if (g.group_id) m.set(g.group_id, (m.get(g.group_id) ?? 0) + 1); });
    return m;
  }, [goods]);

  if (filling) return <FillGroup group={filling} goods={goods} groups={groups} onBack={() => setFilling(null)} onSaved={() => { setFilling(null); onChanged(); }} />;

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const g = await addMut.mutate(name);
    if (g) { setName(''); onChanged(); setFilling(g); }
  };
  const rename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing?.name.trim()) return;
    if ((await renameMut.mutate(editing.id, editing.name)) !== null) { setEditing(null); onChanged(); }
  };
  const remove = async (g: ProductGroup) => {
    if (armed !== g.id) { setArmed(g.id); return; }
    if ((await removeMut.mutate(g.id)) !== null) { setArmed(null); toast.success(`${g.name} removed. Its products are still here.`); onChanged(); }
  };

  return (
    <Modal onClose={onClose} maxWidth={520}>
      <div className="modal-header"><h2>Product groups</h2><button className="close-btn" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
      <div className="modal-body">
        {error && <ErrorState message={error} />}
        <p className="pg-intro">Make your own groups, with any names you like. They show as buttons at the till, so staff tap one instead of searching. You can leave this out if you don't need it.</p>
        <form className="pg-add" onSubmit={add}>
          <input value={name} maxLength={40} onChange={e => setName(e.target.value)} placeholder={`New group, e.g. ${eg}`} aria-label="New group name" />
          <button type="submit" className="btn-primary" disabled={!name.trim() || addMut.pending}><Plus size={16} /> Add</button>
        </form>
        {groups.length > 0 && (
          <ul className="pg-list">
            {groups.map(g => (
              <li key={g.id}>
                {editing?.id === g.id ? (
                  <form className="pg-add" onSubmit={rename}>
                    <input autoFocus value={editing.name} maxLength={40} aria-label={`New name for ${g.name}`} onChange={e => setEditing({ id: g.id, name: e.target.value })} />
                    <button type="submit" className="btn-primary btn-sm" disabled={renameMut.pending}>Save</button>
                  </form>
                ) : (
                  <>
                    <span><strong>{g.name}</strong><small>{inGroup.get(g.id) ?? 0} product{inGroup.get(g.id) === 1 ? '' : 's'}</small></span>
                    <button type="button" className="btn-secondary btn-sm" onClick={() => setFilling(g)}>Choose products</button>
                    <button type="button" className="icon-btn" onClick={() => setEditing({ id: g.id, name: g.name })} aria-label={`Rename ${g.name}`}><Pencil size={16} /></button>
                    <button type="button" className={`icon-btn${armed === g.id ? ' is-armed' : ''}`} onClick={() => remove(g)} aria-label={armed === g.id ? `Tap again to remove ${g.name}` : `Remove ${g.name}`}>
                      {armed === g.id ? 'Remove?' : <Trash2 size={16} />}
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="modal-footer"><button type="button" className="btn-secondary" onClick={onClose}>Done</button></div>
    </Modal>
  );
}

function FillGroup({ group, goods, groups, onBack, onSaved }: {
  group: ProductGroup; goods: FinishedGood[]; groups: ProductGroup[]; onBack: () => void; onSaved: () => void;
}) {
  const toast = useToast();
  const was = useMemo(() => new Set(goods.filter(g => g.group_id === group.id).map(g => g.id)), [goods, group.id]);
  // Newest first, so what was just picked shows right under the search box.
  const [on, setOn] = useState<string[]>(() => goods.filter(g => was.has(g.id)).sort((a, b) => a.name.localeCompare(b.name)).map(g => g.id));
  const [leaving, setLeaving] = useState(false);
  const byId = useMemo(() => new Map(goods.map(g => [g.id, g])), [goods]);
  const nameOf = useMemo(() => new Map(groups.map(g => [g.id, g.name])), [groups]);
  const picked = useMemo(() => new Set(on), [on]);
  const options = useMemo(() => goods.filter(g => !picked.has(g.id))
    .map(g => ({ value: g.id, label: g.name, hint: g.group_id && g.group_id !== group.id ? `Now in ${nameOf.get(g.group_id) ?? 'another group'}` : null })), [goods, picked, nameOf, group.id]);
  const added = on.filter(id => !was.has(id)), dropped = Array.from(was).filter(id => !picked.has(id));
  const changed = added.length + dropped.length > 0;
  const saveMut = useMutation(async () => {
    if (added.length) await productGroups.assign(added, group.id);
    if (dropped.length) await productGroups.assign(dropped, null);
    return true;
  });
  const count = `${on.length} product${on.length === 1 ? '' : 's'}`;
  const save = async () => { if (await saveMut.mutate()) { toast.success(`${group.name} has ${count}.`); onSaved(); } };
  const leave = () => { if (changed && !leaving) setLeaving(true); else onBack(); };
  return (
    <Modal onClose={leave} maxWidth={520}>
      <div className="modal-header"><h2>What is in {group.name}?</h2><button className="close-btn" onClick={leave} aria-label="Close"><X size={18} /></button></div>
      <div className="modal-body">
        {saveMut.error && <ErrorState message={saveMut.error} />}
        <div className="form-group">
          <label htmlFor="pg-find">Add a product</label>
          <SearchSelect id="pg-find" value="" noun="product" placeholder="Search your products" searchPlaceholder="Type a product name" options={options}
            onChange={id => { if (id) { setOn(o => [id, ...o]); setLeaving(false); } }} />
        </div>
        <h3 className="pg-count" aria-live="polite">{on.length ? `${count} in ${group.name}` : `Nothing in ${group.name} yet`}</h3>
        {on.length > 0 && (
          <ul className="pg-pick">
            {on.map(id => {
              const g = byId.get(id), from = g?.group_id && g.group_id !== group.id ? nameOf.get(g.group_id) : null;
              return (
                <li key={id}>
                  <span>{g?.name}{!was.has(id) && <small>{from ? `Moves here from ${from}` : 'Just added'}</small>}</span>
                  <button type="button" className="icon-btn" onClick={() => { setOn(o => o.filter(x => x !== id)); setLeaving(false); }} aria-label={`Take ${g?.name} out`}><X size={17} /></button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {leaving ? (
        <div className="modal-footer">
          <p className="pg-leave" role="alert">You have not saved your changes.</p>
          <button type="button" className="btn-secondary" onClick={onBack}>Leave anyway</button>
          <button type="button" className="btn-primary" onClick={save} disabled={saveMut.pending}>{saveMut.pending ? 'Saving…' : 'Save'}</button>
        </div>
      ) : (
        <div className="modal-footer">
          <button type="button" className="btn-secondary" onClick={leave}><ArrowLeft size={14} /> Back</button>
          <button type="button" className="btn-primary" onClick={save} disabled={saveMut.pending || !changed}>{saveMut.pending ? 'Saving…' : `Save ${group.name}`}</button>
        </div>
      )}
    </Modal>
  );
}
