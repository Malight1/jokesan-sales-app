import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, X, Pencil, Trash2, ScanLine, Wand2, Printer, SlidersHorizontal, PackagePlus, LayoutGrid } from 'lucide-react';
import StockViews, { StockQty } from '../components/StockViews';
import ItemCard from '../components/ItemCard';
import { pluralUnit } from '../lib/units';
import { finishedGoods as goodsApi, productGroups, ProductGroup, stock, customFieldDefs, alerts as alertsApi, FinishedGood, StockLevel, CustomFieldDef, SalesRate } from '../lib/api';
import { daysLeft, daysLeftText } from '../lib/stockDays';
import { useQuery, useMutation } from '../lib/hooks';
import { useToast } from '../lib/ToastContext';
import { useAuth } from '../lib/AuthContext';
import { useBranches } from '../lib/useBranches';
import { qtyByProduct, valueAtCostByProduct } from '../lib/branchStock';
import { ErrorState } from '../components/DataStates';
import DataTable, { Column, RowAction } from '../components/DataTable';
import ConfirmDialog from '../components/ConfirmDialog';
import BarcodeScanner from '../components/BarcodeScanner';
import NumberInput from '../components/NumberInput';
import AdjustStockModal from '../components/AdjustStockModal';
import ProductUnitsSection from '../components/ProductUnitsSection';
import CustomFieldsSection from '../components/CustomFieldsSection';
import { printBarcodeLabels, generateBarcode } from '../lib/barcodeLabels';
import { hasFeature, planFor } from '../lib/features';
import { PlanChip } from '../components/PlanHint';
import { isRetail, label } from '../retail';
import { useOpenFromUrl } from '../lib/useOpenFromUrl';
import Modal from '../components/Modal';
import ProductGroupsModal from '../components/ProductGroupsModal';

const fmt = (n: number) => (Number(n) < 0 ? '-' : '') + '₦' + Math.abs(n || 0).toLocaleString();
// Opening stock goes through Adjust Stock (migration 0020) so it lands at a
// branch with a cost. Stock typed straight into qty_balance had no FIFO
// batch behind it, and the till refused to sell it ("Stock/batch mismatch").
const emptyForm = {
  name: '', unit: 'pcs', selling_price: 0, min_stock_level: 10, default_markup: 1.5, barcode: '',
  openingQty: 0, openingCost: 0,
  // Batch and expiry (migration 0022)
  track_batches: false, shelf_life_days: 0, pick_rule: 'fifo' as 'fifo' | 'fefo', batch_prefix: '', nafdac_no: '',
  // E-invoicing (NRS) readiness (migration 0035, Phase 7c)
  tax_category: '', classification_code: '',
  // Product group and till button (0077)
  group_id: '', till_button: false,
  custom_fields: {} as Record<string, any>,
};

export default function FinishedGoods() {
  const toast = useToast();
  // A cashier can see products (the till needs them) but not change them —
  // materials/finished_goods writes are admin+inventory in the database
  // (migration 0017). Hide the controls rather than fail on save.
  const { profile, tenant } = useAuth();
  const retail = isRetail(tenant);
  const isAdmin = profile?.role === 'admin';
  const canEditStock = isAdmin || profile?.role === 'inventory';
  const tracking = hasFeature(tenant, 'batch_tracking');
  const { multi, active: activeBranches, myBranchId, myBranchName } = useBranches();
  // A multi-branch company that has only opened its first branch would
  // otherwise get two identical quantity columns.
  const manyBranches = multi && activeBranches.length > 1;
  const navigate = useNavigate();
  const { data: rows, loading, error, refetch } = useQuery<FinishedGood[]>(() => goodsApi.list(), []);
  const levelsQ = useQuery<StockLevel[]>(() => stock.levels(null), []);
  const { data: customFieldDefsData } = useQuery<CustomFieldDef[]>(() => customFieldDefs.forEntity('finished_good').catch(() => []), []);
  // Units sold a day over 28 days, at the branch the "here" column shows.
  const showDaysLeft = hasFeature(tenant, 'days_left');
  const rateQ = useQuery<SalesRate[]>(() => showDaysLeft ? alertsApi.salesRate(multi ? myBranchId : null).catch(() => []) : Promise.resolve([]), [multi, myBranchId, showDaysLeft]);
  const rateOf = useMemo(() => new Map((rateQ.data ?? []).map(r => [r.finished_good_id, Number(r.daily_avg)])), [rateQ.data]);
  const groupsQ = useQuery<ProductGroup[]>(() => productGroups.list(), []);
  const groups = groupsQ.data ?? [];
  const groupName = (id?: string | null) => groups.find(g => g.id === id)?.name;
  const [groupFilter, setGroupFilter] = useState('');
  const [showGroups, setShowGroups] = useState(false);
  const [newGroup, setNewGroup] = useState<string | null>(null);
  const createMut = useMutation(goodsApi.create);
  const updateMut = useMutation((id: string, g: Partial<FinishedGood>) => goodsApi.update(id, g));
  const removeMut = useMutation(goodsApi.remove);

  const [showModal, setShowModal] = useState(false);
  const [editRow, setEditRow] = useState<FinishedGood | null>(null);
  const [deleteRow, setDeleteRow] = useState<FinishedGood | null>(null);
  const [adjustRow, setAdjustRow] = useState<FinishedGood | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [showScanner, setShowScanner] = useState(false);
  const [view, setView] = useState('all');
  const [viewRow, setViewRow] = useState<FinishedGood | null>(null);

  const fgLevels = useMemo(
    () => (levelsQ.data ?? []).filter(l => l.product_kind === 'finished_good'), [levelsQ.data]);
  const here = useMemo(() => qtyByProduct(fgLevels, myBranchId), [fgLevels, myBranchId]);
  const qtyHere = (g: FinishedGood) => (multi && levelsQ.data ? here.get(g.id) ?? 0 : g.qty_balance);
  // Cash tied up at cost (migration 0048) — only real money for accounts/
  // admin; everyone else's rows come back with value_at_cost null, so
  // costAt.has() is false and the column is left out rather than shown as ₦0.
  const costAt = useMemo(() => valueAtCostByProduct(fgLevels), [fgLevels]);
  const showCost = fgLevels.length > 0 && costAt.has(fgLevels[0].product_id);
  const qtyAt = (id: string) => (branchId: string) =>
    levelsQ.data ? qtyByProduct(fgLevels, branchId).get(id) ?? 0 : 0;

  const openCreate = () => { setEditRow(null); setNewGroup(null); setForm(emptyForm); setShowModal(true); };
  useOpenFromUrl('new-product', openCreate, canEditStock);
  const openEdit = (g: FinishedGood) => {
    setEditRow(g);
    setNewGroup(null);
    setForm({
      name: g.name, unit: g.unit ?? 'pcs', selling_price: g.selling_price, min_stock_level: g.min_stock_level,
      default_markup: g.default_markup, barcode: g.barcode ?? '', openingQty: 0, openingCost: 0,
      track_batches: !!g.track_batches, shelf_life_days: g.shelf_life_days ?? 0, pick_rule: g.pick_rule ?? 'fifo',
      batch_prefix: g.batch_prefix ?? '', nafdac_no: g.nafdac_no ?? '',
      tax_category: g.tax_category ?? '', classification_code: g.classification_code ?? '',
      group_id: g.group_id ?? '', till_button: !!g.till_button,
      custom_fields: g.custom_fields ?? {},
    });
    setShowModal(true);
  };

  const reload = () => { refetch(); levelsQ.refetch(); };

  // Batch/custom-field/e-invoicing columns exist once their migrations
  // have run; until then, don't send them (Postgres would reject the save).
  const schemaHasBatches = (rows ?? []).some(r => 'track_batches' in r);
  const schemaHasCustomFields = (rows ?? []).some(r => 'custom_fields' in r);
  const schemaHasEinvoiceFields = (rows ?? []).some(r => 'tax_category' in r);

  const schemaHasGroups = !rows?.length || rows.some(r => 'till_button' in r);

  // A shop's product needs a price before the till can sell it, and its
  // opening stock needs a real cost or every sale of it reports a made-up
  // profit. Manufacturing can leave both: production runs price and cost it.
  const formBlocker =
    !form.name.trim() ? 'Enter a product name'
    : retail && !(form.selling_price > 0) ? 'Enter the selling price'
    : retail && !editRow && form.openingQty > 0 && !(form.openingCost > 0) ? 'Enter what each one cost you'
    : null;
  const margin = form.selling_price > 0 && form.openingCost > 0
    ? (form.selling_price - form.openingCost) / form.selling_price : null;

  // A USB barcode scanner types the code then presses Enter, which would
  // submit this form halfway through filling it in. Move on instead.
  const barcodeKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const fields = Array.from(e.currentTarget.form?.querySelectorAll<HTMLElement>('input:not([disabled]), select:not([disabled])') ?? []);
    fields[fields.indexOf(e.currentTarget) + 1]?.focus();
  };

  const friendlySaveError = (msg: string | null) =>
    msg && /duplicate|unique/i.test(msg) && /barcode/i.test(msg)
      ? `Another product already uses barcode ${form.barcode.trim()}. Scan or type a different one, or leave it blank.`
      : msg;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (formBlocker) { toast.error(formBlocker + '.'); return; }
    const { openingQty, openingCost, barcode, track_batches, shelf_life_days, pick_rule, batch_prefix, nafdac_no,
            tax_category, classification_code, group_id, till_button, custom_fields, name, ...rest } = form;
    const editable = { ...rest, name: name.trim() };
    const batchFields = {
      track_batches, pick_rule,
      shelf_life_days: shelf_life_days > 0 ? Math.round(shelf_life_days) : null,
      batch_prefix: batch_prefix.trim() || null,
      nafdac_no: nafdac_no.trim() || null,
    };
    const touchedBatch = track_batches || pick_rule !== 'fifo' || shelf_life_days > 0 || !!batch_prefix.trim() || !!nafdac_no.trim();
    let groupId = group_id || null;
    if (newGroup?.trim()) {
      const same = groups.find(g => g.name.trim().toLowerCase() === newGroup.trim().toLowerCase());
      try { groupId = (same ?? await productGroups.create(newGroup)).id; }
      catch (err: any) { toast.error(err?.message ?? 'That group could not be added.'); return; }
      groupsQ.refetch();
    }
    const payload = {
      ...(schemaHasGroups && (rows?.length || groupId || till_button) ? { group_id: groupId, till_button } : {}),
      ...editable, barcode: barcode.trim() || null,
      ...(schemaHasBatches || touchedBatch ? batchFields : {}),
      ...(schemaHasEinvoiceFields ? { tax_category: tax_category.trim() || null, classification_code: classification_code.trim() || null } : {}),
      ...(schemaHasCustomFields || Object.keys(custom_fields).length > 0 ? { custom_fields } : {}),
    };
    const res = editRow ? await updateMut.mutate(editRow.id, payload) : await createMut.mutate(payload);
    if (!res) {
      toast.error(friendlySaveError(editRow ? updateMut.error : createMut.error) ?? 'Something went wrong.');
      return;
    }
    if (!editRow && openingQty > 0) {
      try {
        await stock.adjust({
          branchId: myBranchId, kind: 'finished_good', productId: (res as FinishedGood).id,
          qtyDelta: openingQty, unitCost: openingCost || null, reason: 'Opening balance',
        });
      } catch (err: any) {
        toast.error(`${form.name} was added, but its opening stock wasn't: ${err?.message ?? 'unknown error'}. Use Adjust stock to add it.`);
      }
    }
    toast.success(editRow ? 'Product updated.'
      : retail && openingQty <= 0 ? `${editable.name} added. Use Restock on it when your first delivery arrives.`
      : 'Product added.');
    setShowModal(false);
    setForm(emptyForm);
    setEditRow(null);
    reload();
  };

  const handleDelete = async () => {
    if (!deleteRow) return;
    const res = await removeMut.mutate(deleteRow.id);
    if (res !== null) {
      toast.success('Product deleted.');
      setDeleteRow(null);
      reload();
    } else {
      const msg = removeMut.error ?? '';
      toast.error(msg.includes('foreign key') || msg.includes('violates')
        ? label(retail,
            `${deleteRow.name} can't be deleted because it has sales, production runs, or a recipe linked to it.`,
            `${deleteRow.name} can't be deleted because it has sales or purchases recorded against it.`)
        : msg || 'Delete failed.');
      setDeleteRow(null);
    }
  };

  // Quick views, Shopify / Zoho style: each one filters the list, and its
  // count says whether it's worth a look.
  const all = rows ?? [];
  const isOut = (g: FinishedGood) => qtyHere(g) <= 0;
  const isLow = (g: FinishedGood) => qtyHere(g) > 0 && qtyHere(g) <= g.min_stock_level;
  const noPrice = (g: FinishedGood) => !(g.selling_price > 0);
  const notSelling = (g: FinishedGood) => showDaysLeft && !!rateQ.data && qtyHere(g) > 0 && !(rateOf.get(g.id) ?? 0);
  const VIEWS = [
    { key: 'all', label: 'All products', count: all.length, test: (_: FinishedGood) => true },
    { key: 'low', label: 'Low stock', count: all.filter(isLow).length, tone: 'warn' as const, test: isLow },
    { key: 'out', label: 'Out of stock', count: all.filter(isOut).length, tone: 'danger' as const, test: isOut },
    { key: 'slow', label: 'Not selling', count: all.filter(notSelling).length, tone: 'warn' as const, test: notSelling },
    { key: 'noprice', label: 'No price', count: all.filter(noPrice).length, tone: 'danger' as const, test: noPrice },
  ].filter(v => v.key === 'all' || v.key === 'low' || v.key === 'out' || v.count > 0);
  const activeView = VIEWS.find(v => v.key === view) ?? VIEWS[0];
  const shownRows = rows ? rows.filter(g => activeView.test(g) && (!groupFilter || (groupFilter === 'none' ? !g.group_id : g.group_id === groupFilter))) : rows;

  const valueOf = (g: FinishedGood) => (showCost ? costAt.get(g.id) ?? 0 : g.selling_price * g.qty_balance);
  const totalValue = all.reduce((t, g) => t + valueOf(g), 0);

  // Fewer, plainer columns: the stock number carries its own status dot,
  // so there's no separate Unit or Status column to read across to.
  const columns: Column<FinishedGood>[] = [
    { key: 'name', header: 'Product', value: g => g.name,
      render: g => (
        <span className="item-cell">
          <strong>{g.name}</strong>
          <small>{[groupName(g.group_id), g.barcode, g.unit ? `per ${g.unit}` : ''].filter(Boolean).join(' · ')}</small>
        </span>
      ) },
    { key: 'selling_price', header: 'Price', align: 'right', value: g => g.selling_price,
      render: g => g.selling_price > 0 ? fmt(g.selling_price) : <span className="badge-warning">No price</span> },
    { key: 'here', header: manyBranches ? `At ${myBranchName}` : 'In stock', align: 'right', value: g => qtyHere(g),
      render: g => <StockQty qty={qtyHere(g)} min={g.min_stock_level} unit={pluralUnit(g.unit ?? '', qtyHere(g))} /> },
    ...(manyBranches ? [{ key: 'qty_balance', header: 'All branches', align: 'right' as const, value: (g: FinishedGood) => g.qty_balance,
        render: (g: FinishedGood) => g.qty_balance.toLocaleString() }] : []),
    ...(showDaysLeft ? [{ key: 'days_left', header: 'Days left', align: 'right' as const,
      value: (g: FinishedGood) => daysLeft(qtyHere(g), rateOf.get(g.id)).days ?? Number.MAX_SAFE_INTEGER,
      render: (g: FinishedGood) => {
        const d = daysLeft(qtyHere(g), rateOf.get(g.id));
        const rate = rateOf.get(g.id);
        return (
          <span className={`days-left is-${d.tone}`}
                title={rate ? `About ${rate < 10 ? rate.toFixed(1) : Math.round(rate)} sold a day over the last 4 weeks` : 'Nothing sold in the last 4 weeks'}>
            {daysLeftText(d)}
          </span>
        );
      } }] : []),
    // At cost for those allowed to see cost (that's the cash tied up);
    // everyone else sees it at selling price, and the header says which.
    { key: 'value', header: showCost ? 'Value at cost' : 'Value at price', align: 'right', value: valueOf, render: g => fmt(valueOf(g)) },
  ];

  const rowActions: RowAction<FinishedGood>[] = [
    // A shop restocks by buying; a factory's products come from production.
    ...(retail ? [{ icon: <PackagePlus size={15} />, label: 'Restock', onClick: (g: FinishedGood) => navigate(`/purchases?restock=${g.id}`) }] : []),
    { icon: <SlidersHorizontal size={15} />, label: 'Adjust stock', onClick: setAdjustRow },
    { icon: <Pencil size={15} />, label: 'Edit', onClick: openEdit },
    { icon: <Trash2 size={15} />, label: 'Delete', onClick: setDeleteRow, variant: 'danger' },
  ];

  const pending = createMut.pending || updateMut.pending;
  const formError = editRow ? updateMut.error : createMut.error;

  const printLabels = async () => {
    const withCodes = (rows ?? []).filter(g => g.barcode);
    if (withCodes.length === 0) { toast.error('No products have a barcode yet. Add one via Edit first.'); return; }
    try {
      await printBarcodeLabels(withCodes.map(g => ({ name: g.name, barcode: g.barcode!, priceLabel: fmt(g.selling_price) })), label(retail, 'Finished Goods Labels', 'Product Labels'));
    } catch {
      toast.error('Could not build the label sheet. Please try again.');
    }
  };

  return (
    <div>
      <div className="page-header">
        <div className="page-title">
          <h1>{label(retail, 'Finished Goods', 'Inventory')}</h1>
          <p>{rows
            ? `${rows.length.toLocaleString()} product${rows.length === 1 ? '' : 's'} · ${fmt(Math.round(totalValue))} ${showCost ? 'in stock at cost' : 'in stock at selling price'}${manyBranches ? ` · showing ${myBranchName}` : ''}`
            : ' '}</p>
        </div>
        <div className="fg-head-actions">
          {!showDaysLeft && <PlanChip feature="days_left" label="Days left" tip="See how many days each product will last at the rate it sells, so you reorder before you run out." />}
          {canEditStock && <button className="btn-primary" onClick={openCreate} data-tour="prod-add"><Plus size={16} /> Add Product</button>}
        </div>
      </div>

      <DataTable
        columns={columns}
        rows={shownRows}
        views={rows ? <StockViews views={VIEWS} value={activeView.key} onChange={setView} label="Show products" /> : null}
        onRowClick={setViewRow}
        rowLabel={g => `Open ${g.name}`}
        mobileRow={g => (
          <>
            <span className="dt-m-main">
              <strong>{g.name}</strong>
              <small>{g.selling_price > 0 ? fmt(g.selling_price) : 'No price'}{g.unit ? ` per ${g.unit}` : ''}</small>
            </span>
            <span className="dt-m-side">
              <StockQty qty={qtyHere(g)} min={g.min_stock_level} unit={pluralUnit(g.unit ?? '', qtyHere(g))} />
              {showDaysLeft && <small>{daysLeftText(daysLeft(qtyHere(g), rateOf.get(g.id)))}</small>}
            </span>
          </>
        )}
        loading={loading}
        error={error}
        onRetry={refetch}
        getRowKey={g => g.id}
        searchKeys={[g => g.name, g => g.barcode ?? '']}
        searchPlaceholder="Search by name or scan a barcode…"
        exportName="finished-goods"
        exportTitle={label(retail, 'Finished Goods', 'Inventory')}
        rowActions={canEditStock ? rowActions : undefined}
        toolbarExtra={<>
          {groups.length > 0 && (
            <select className="input-sm" value={groupFilter} onChange={e => setGroupFilter(e.target.value)} aria-label="Show one group">
              <option value="">All groups</option>
              {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
              <option value="none">Not in a group</option>
            </select>
          )}
          {canEditStock && schemaHasGroups && <button className="btn-secondary btn-sm" onClick={() => setShowGroups(true)} data-tour="prod-groups"><LayoutGrid size={14} /> Groups</button>}
          <button className="btn-secondary btn-sm" onClick={printLabels}><Printer size={14} /> Print Labels</button>
        </>}
        emptyMessage={activeView.key === 'all'
          ? 'No products yet. Add your first one, or bring them all in from a spreadsheet on Import Data.'
          : activeView.key === 'low' ? 'Nothing is running low.' : activeView.key === 'out' ? 'Nothing is out of stock.' : 'Nothing here.'}
      />

      {viewRow && (() => {
        const g = (rows ?? []).find(x => x.id === viewRow.id) ?? viewRow;
        const d = daysLeft(qtyHere(g), rateOf.get(g.id));
        const rate = rateOf.get(g.id);
        const close = () => setViewRow(null);
        const after = (fn: () => void) => () => { close(); fn(); };
        return (
          <ItemCard
            kind="finished_good" id={g.id} name={g.name}
            sub={[g.barcode, g.unit ? `Sold per ${g.unit}` : '', g.nafdac_no ? `NAFDAC ${g.nafdac_no}` : ''].filter(Boolean).join(' · ')}
            qty={qtyHere(g)} min={g.min_stock_level} unit={g.unit ?? ''}
            stats={[
              { label: 'Selling price', value: g.selling_price > 0 ? fmt(g.selling_price) : 'Not set', tone: g.selling_price > 0 ? undefined : 'danger' },
              ...(showDaysLeft ? [{ label: 'Days left', value: daysLeftText(d),
                  hint: rate ? `About ${rate < 10 ? rate.toFixed(1) : Math.round(rate)} sold a day` : 'Nothing sold in 4 weeks',
                  tone: d.tone === 'low' || d.tone === 'out' ? 'danger' as const : undefined }] : []),
              { label: showCost ? 'Value at cost' : 'Value at price', value: fmt(valueOf(g)) },
            ]}
            branches={manyBranches ? activeBranches.map(b => ({ name: b.name, qty: qtyAt(g.id)(b.id) })) : undefined}
            onClose={close}
            actions={canEditStock ? [
              { icon: <Trash2 size={15} />, label: 'Delete', danger: true, onClick: after(() => setDeleteRow(g)) },
              ...(g.barcode ? [{ icon: <Printer size={15} />, label: 'Print label', onClick: () => { printBarcodeLabels([{ name: g.name, barcode: g.barcode!, priceLabel: fmt(g.selling_price) }], g.name).catch(() => toast.error('Could not build the label.')); } }] : []),
              { icon: <Pencil size={15} />, label: 'Edit', onClick: after(() => openEdit(g)) },
              { icon: <SlidersHorizontal size={15} />, label: 'Adjust stock', onClick: after(() => setAdjustRow(g)), primary: !retail },
              ...(retail ? [{ icon: <PackagePlus size={15} />, label: 'Restock', primary: true, onClick: after(() => navigate(`/purchases?restock=${g.id}`)) }] : []),
            ] : []}
          />
        );
      })()}

      {showModal && (
        <Modal onClose={() => setShowModal(false)} page="form" maxWidth={880}>
            <div className="modal-header">
              <h2>{editRow ? 'Edit Product' : label(retail, 'Add Finished Good', 'Add Product')}</h2>
              <button className="close-btn" onClick={() => setShowModal(false)} aria-label="Close"><X size={18} /></button>
            </div>
            <form onSubmit={handleSubmit}>
              <div className="modal-body">
                {formError && <ErrorState message={formError} />}
                <div className="form-group">
                  <label htmlFor="fg-name">Product name</label>
                  <input id="fg-name" value={form.name} placeholder={label(retail, 'e.g. Liquid Soap 1L', 'e.g. Coca-Cola 50cl')}
                         onChange={e => setForm(f => ({ ...f, name: e.target.value }))} required />
                </div>
                <div className="form-group">
                  <label htmlFor="fg-barcode">Barcode (optional)</label>
                  <div className="input-with-tools">
                    <input id="fg-barcode" value={form.barcode} onChange={e => setForm(f => ({ ...f, barcode: e.target.value }))} onKeyDown={barcodeKeyDown}
                           placeholder="Scan the pack, type it, or generate one" />
                    <button type="button" className="btn-secondary btn-sm" onClick={() => setShowScanner(true)} title="Scan with camera"><ScanLine size={14} /> Scan</button>
                    <button type="button" className="btn-secondary btn-sm" onClick={() => setForm(f => ({ ...f, barcode: generateBarcode() }))} title="Make up a code for items with no barcode, then print labels for them"><Wand2 size={14} /> Generate</button>
                  </div>
                  {retail && <small className="form-hint">With a barcode, the till finds this product the moment you scan it.</small>}
                </div>
                <div className="grid-2">
                  <div className="form-group">
                    <label htmlFor="fg-unit">Sold per</label>
                    <input id="fg-unit" value={form.unit} list="fg-unit-options" placeholder="pcs" onChange={e => setForm(f => ({ ...f, unit: e.target.value }))} />
                    <datalist id="fg-unit-options">
                      {['pcs', 'bottle', 'pack', 'carton', 'crate', 'sachet', 'bag', 'kg', 'litre', 'dozen'].map(u => <option key={u} value={u} />)}
                    </datalist>
                  </div>
                  <div className="form-group">
                    <label htmlFor="fg-price">Selling price (₦){retail ? '' : ' (optional)'}</label>
                    <NumberInput id="fg-price" value={form.selling_price} placeholder="0" onChange={v => setForm(f => ({ ...f, selling_price: v }))} />
                    {!retail && <small className="form-hint">Left at 0, production sets it from cost × markup.</small>}
                  </div>
                </div>

                {schemaHasGroups && (
                  <>
                    <h3 className="form-section">At the till</h3>
                    <div className="grid-2">
                      <div className="form-group">
                        <label htmlFor="fg-group">Group (optional)</label>
                        {newGroup === null ? (
                          <select id="fg-group" value={form.group_id} onChange={e => { if (e.target.value === 'new') setNewGroup(''); else setForm(f => ({ ...f, group_id: e.target.value })); }}>
                            <option value="">No group</option>
                            {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                            <option value="new">New group…</option>
                          </select>
                        ) : (
                          <div className="input-with-tools">
                            <input id="fg-group" autoFocus value={newGroup} maxLength={40} placeholder={retail ? 'e.g. Drinks' : 'e.g. Liquid soap'} onChange={e => setNewGroup(e.target.value)} />
                            <button type="button" className="btn-secondary btn-sm" onClick={() => setNewGroup(null)}>Choose instead</button>
                          </div>
                        )}
                        <small className="form-hint">You make your own groups. At the till, staff tap one to see only those products.</small>
                      </div>
                      <label className="form-check">
                        <input type="checkbox" checked={form.till_button} onChange={e => setForm(f => ({ ...f, till_button: e.target.checked }))} />
                        <span>Give it a button at the till<small className="form-hint">For things with no barcode, like bread or sachet water.</small></span>
                      </label>
                    </div>
                  </>
                )}

                <h3 className="form-section">Stock</h3>
                {editRow ? (
                  <div className="grid-2">
                    <div className="form-group">
                      <label>In stock{manyBranches ? ` at ${myBranchName}` : ''}</label>
                      <input value={`${qtyHere(editRow).toLocaleString()} ${editRow.unit ?? ''}`} disabled />
                      <small className="form-hint">
                        {label(retail,
                          'To change it, use Adjust stock on the list. It records why and what it cost.',
                          'To add stock, use Restock on the list. To correct a count, use Adjust stock.')}
                      </small>
                    </div>
                    <div className="form-group"><label htmlFor="fg-min">Warn me when stock is at or below</label><NumberInput id="fg-min" value={form.min_stock_level} onChange={v => setForm(f => ({ ...f, min_stock_level: v }))} /></div>
                  </div>
                ) : (
                  <>
                    <div className="grid-2">
                      <div className="form-group">
                        <label htmlFor="fg-open">{retail ? 'How many you have now' : 'Opening stock'}{manyBranches ? ` at ${myBranchName}` : ''}</label>
                        <NumberInput id="fg-open" value={form.openingQty} placeholder="0" onChange={v => setForm(f => ({ ...f, openingQty: v }))} />
                      </div>
                      {(retail || form.openingQty > 0) ? (
                        <div className="form-group">
                          <label htmlFor="fg-cost">{retail ? 'What each one cost you (₦)' : 'Cost per unit of that stock (₦)'}</label>
                          <NumberInput id="fg-cost" value={form.openingCost} placeholder="0" onChange={v => setForm(f => ({ ...f, openingCost: v }))} />
                        </div>
                      ) : <div />}
                    </div>
                    {margin !== null ? (
                      <p className={`form-note is-${margin <= 0 ? 'bad' : margin < 0.1 ? 'warn' : 'good'}`}>
                        {margin <= 0
                          ? 'This costs you more than it sells for. Check the price.'
                          : `You make ${fmt(Math.round((form.selling_price - form.openingCost) * 100) / 100)} on each one (${Math.round(margin * 100)}% margin).`}
                      </p>
                    ) : (
                      <p className="form-note">
                        {retail
                          ? 'Leave both at 0 if the shelf is empty. Stock you buy later goes in through Purchases.'
                          : 'Optional. Leave the cost at 0 to estimate it from the selling price ÷ markup.'}
                      </p>
                    )}
                    <div className="grid-2">
                      <div className="form-group"><label htmlFor="fg-min">Warn me when stock is at or below</label><NumberInput id="fg-min" value={form.min_stock_level} onChange={v => setForm(f => ({ ...f, min_stock_level: v }))} /></div>
                      <div />
                    </div>
                  </>
                )}
                {!retail && (
                  <div className="form-group">
                    <label htmlFor="fg-markup">Default markup (× unit cost gives the price)</label>
                    <NumberInput id="fg-markup" value={form.default_markup} onChange={v => setForm(f => ({ ...f, default_markup: v }))} />
                  </div>
                )}

                <details className="form-more" open={form.track_batches || !!form.nafdac_no}>
                <summary>Expiry dates and NAFDAC number</summary>
                <label className={`form-check${tracking || form.track_batches ? '' : ' is-disabled'}`}>
                  <input type="checkbox" checked={form.track_batches}
                         disabled={!tracking && !form.track_batches}
                         onChange={e => setForm(f => ({ ...f, track_batches: e.target.checked }))} />
                  <span>
                    Track expiry dates for this product
                    <small className="form-hint">
                      {!tracking
                        ? `Expiry tracking is on the ${planFor('batch_tracking')} plan and above.`
                        : retail
                        ? 'Each delivery then records its expiry date, the till sells the earliest-expiring first, and expired stock can\u2019t be sold.'
                        : 'Every production run then needs an expiry date, and expired stock can\u2019t be sold.'}
                    </small>
                  </span>
                </label>
                {form.track_batches && (
                  <div className="grid-2">
                    <div className="form-group">
                      <label htmlFor="fg-shelf">Shelf life (days)</label>
                      <NumberInput id="fg-shelf" value={form.shelf_life_days} placeholder="0" onChange={v => setForm(f => ({ ...f, shelf_life_days: v }))} />
                      <small className="form-hint">
                        {retail ? 'Suggests an expiry date when you record a delivery. Leave at 0 to type it each time.' : 'Fills in the expiry date for each batch. 0 to type it each time.'}
                      </small>
                    </div>
                    <div className="form-group">
                      <label htmlFor="fg-pick">Which stock sells first</label>
                      <select id="fg-pick" value={form.pick_rule} disabled={!tracking && form.pick_rule !== 'fefo'}
                              onChange={e => setForm(f => ({ ...f, pick_rule: e.target.value as 'fifo' | 'fefo' }))}>
                        <option value="fifo">{retail ? 'Oldest delivery first' : 'Oldest made first'}</option>
                        <option value="fefo">Earliest expiry first</option>
                      </select>
                    </div>
                  </div>
                )}
                <div className="grid-2">
                  {/* Retail stock arrives with the supplier's own batch number
                     (0045); only production numbers batches from this prefix. */}
                  {!retail && <div className="form-group">
                    <label>Batch number prefix</label>
                    <input value={form.batch_prefix} maxLength={10} placeholder="e.g. LSOAP"
                           onChange={e => setForm(f => ({ ...f, batch_prefix: e.target.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase() }))} />
                    <small className="form-hint">
                      Batches are numbered {(form.batch_prefix || form.name.replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || 'PREFIX')}-YYMMDD-01
                    </small>
                  </div>}
                  <div className="form-group">
                    <label htmlFor="fg-nafdac">NAFDAC Reg. No. (optional)</label>
                    <input id="fg-nafdac" value={form.nafdac_no} maxLength={30} placeholder="e.g. A1-1234" onChange={e => setForm(f => ({ ...f, nafdac_no: e.target.value }))} />
                    <small className="form-hint">{retail ? 'For food, drinks, drugs and cosmetics.' : 'Printed on batch labels.'}</small>
                  </div>
                </div>

                </details>

                {schemaHasEinvoiceFields && (
                  <details className="form-more" open={!!form.tax_category || !!form.classification_code}>
                    <summary>E-invoicing (NRS)</summary>
                    <div className="grid-2">
                      <div className="form-group">
                        <label>Tax category</label>
                        <input value={form.tax_category} onChange={e => setForm(f => ({ ...f, tax_category: e.target.value }))} placeholder="e.g. Standard-rated" />
                      </div>
                      <div className="form-group">
                        <label>Classification code</label>
                        <input value={form.classification_code} onChange={e => setForm(f => ({ ...f, classification_code: e.target.value }))} placeholder="Product/service code" />
                      </div>
                    </div>
                  </details>
                )}

                {editRow && <ProductUnitsSection productKind="finished_good" productId={editRow.id} baseUnitLabel={form.unit} />}
                <CustomFieldsSection defs={customFieldDefsData} values={form.custom_fields}
                  onChange={cf => setForm(f => ({ ...f, custom_fields: cf }))} />
              </div>
              <div className="modal-footer">
                <button type="button" className="btn-secondary" onClick={() => setShowModal(false)}>Cancel</button>
                <button type="submit" className="btn-primary" disabled={pending || !!formBlocker}>
                  {pending ? 'Saving…' : formBlocker ?? (editRow ? 'Save Changes' : 'Add Product')}
                </button>
              </div>
            </form>
        </Modal>
      )}

      {adjustRow && (
        <AdjustStockModal
          kind="finished_good"
          productId={adjustRow.id}
          productName={adjustRow.name}
          unit={adjustRow.unit}
          qtyAt={multi ? qtyAt(adjustRow.id) : () => adjustRow.qty_balance}
          canChooseBranch={isAdmin}
          tracksBatches={!!adjustRow.track_batches}
          shelfLifeDays={adjustRow.shelf_life_days}
          onClose={() => setAdjustRow(null)}
          onDone={() => { setAdjustRow(null); reload(); }}
        />
      )}

      {showGroups && (
        <ProductGroupsModal groups={groups} goods={rows ?? []} eg={retail ? 'Drinks' : 'Liquid soap'} onClose={() => setShowGroups(false)} onChanged={() => { groupsQ.refetch(); refetch(); }} />
      )}

      {deleteRow && (
        <ConfirmDialog
          title="Delete Product"
          message={<>Delete <strong>{deleteRow.name}</strong>? This cannot be undone.</>}
          confirmLabel="Delete"
          pending={removeMut.pending}
          onConfirm={handleDelete}
          onCancel={() => setDeleteRow(null)}
        />
      )}

      {showScanner && (
        <BarcodeScanner
          onScan={code => setForm(f => ({ ...f, barcode: code }))}
          onClose={() => setShowScanner(false)}
        />
      )}
    </div>
  );
}
