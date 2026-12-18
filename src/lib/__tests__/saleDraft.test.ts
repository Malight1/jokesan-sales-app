import { readDraft, writeDraft, DRAFT_HOURS } from '../saleDraft';

const line = { goodId: 'bread', name: 'Bread', qty: 2, unitPrice: 1200, manual: false, discountReason: null } as any;
const base = { customerId: '', orderDiscount: 0, lines: [line], paid: null };
beforeEach(() => localStorage.clear());

describe('the unfinished sale', () => {
  it('comes back for the same person at the same branch only', () => {
    writeDraft('t1', 'b1', 'u1', base);
    expect(readDraft('t1', 'b1', 'u1')?.lines).toHaveLength(1);
    expect(readDraft('t1', 'b2', 'u1')).toBeNull();
    expect(readDraft('t1', 'b1', 'u2')).toBeNull();
    expect(readDraft('t2', 'b1', 'u1')).toBeNull();
  });
  it('goes once the sale is finished or emptied', () => {
    writeDraft('t1', 'b1', 'u1', base);
    writeDraft('t1', 'b1', 'u1', null);
    expect(readDraft('t1', 'b1', 'u1')).toBeNull();
  });
  it('is dropped the next day, unless money is already in', () => {
    const late = Date.now() + (DRAFT_HOURS + 1) * 3600_000;
    writeDraft('t1', 'b1', 'u1', base);
    expect(readDraft('t1', 'b1', 'u1', late)).toBeNull();
    writeDraft('t1', 'b1', 'u1', { ...base, paid: { id: 'p1', amount: 2400 } as any });
    expect(readDraft('t1', 'b1', 'u1', late)?.paid?.id).toBe('p1');
  });
  it('survives a damaged save', () => {
    localStorage.setItem('pfb_sale_draft:t1:b1:u1', '{oops');
    expect(readDraft('t1', 'b1', 'u1')).toBeNull();
  });
});
