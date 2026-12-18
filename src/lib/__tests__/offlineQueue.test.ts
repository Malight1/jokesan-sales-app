import { offline, sales } from '../api';
import { enqueuePayment, enqueueSale, flushQueue, getQueue, setQueueOwner, waitingOnDevice } from '../offlineQueue';
import * as queue from '../offlineQueue';

jest.mock('../api', () => ({
  ...jest.requireActual('../api'),
  sales: { create: jest.fn(), addPayment: jest.fn() },
  offline: { pass: jest.fn(), receive: jest.fn() },
}));

const ada = { userId: 'ada', tenantId: 'shop', name: 'Ada' };
const bola = { userId: 'bola', tenantId: 'shop', name: 'Bola' };
const stranger = { userId: 'zed', tenantId: 'other', name: 'Zed' };
const uuid = /^[0-9a-f-]{36}$/;

const api = { ...(offline as unknown as { pass: jest.Mock; receive: jest.Mock }), ...(sales as unknown as { create: jest.Mock; addPayment: jest.Mock }) };
const salePayload = {
  customerId: null, date: '2026-09-12', paymentTypeId: null, amountPaid: 600,
  items: [{ finished_good_id: 'soap', quantity: 10, unit_price: 60 }], branchId: 'lagos',
};
const settle = () => new Promise(r => setTimeout(r, 0));
const signInAs = async (who: typeof ada | null) => { setQueueOwner(who); await settle(); };
const received = () => api.receive.mock.calls.map(([pass, e]) => ({ pass, ...e }));

beforeEach(async () => {
  localStorage.clear();
  setQueueOwner(null);
  api.pass.mockReset().mockImplementation(async () => 'pass-1');
  api.receive.mockReset().mockImplementation(async (_p: string, e: any) => ({ status: 'posted', seller: 'Ada', amount: e.amount, made_at: e.made_at, doc_no: 'INV-1', kind: e.kind }));
  api.create.mockReset().mockResolvedValue('sale-id');
  api.addPayment.mockReset().mockResolvedValue(undefined);
  await signInAs(ada);
});

describe('offline queue', () => {
  it('hands a sale in with who made it, when, how much and its number', async () => {
    enqueueSale(salePayload, '10 soap', 600);
    const made = getQueue()[0].createdAt;
    expect(await flushQueue()).toEqual([expect.objectContaining({ status: 'posted', seller: 'Ada', amount: 600, tenantId: 'shop' })]);
    expect(received()).toEqual([expect.objectContaining({
      pass: 'pass-1', kind: 'sale', amount: 600, label: '10 soap', seq: 1, ref: expect.stringMatching(uuid), made_at: new Date(made).toISOString(),
      args: expect.objectContaining({ p_branch: 'lagos', p_amount_paid: 600, p_items: salePayload.items }),
    })]);
    expect(waitingOnDevice()).toBe(0);
  });

  it('sends a sale for the person who made it, whoever is signed in now', async () => {
    enqueueSale(salePayload, 'Ada’s sale', 600);
    api.pass.mockImplementation(async () => 'pass-bola');
    await signInAs(bola);
    expect(getQueue()).toHaveLength(1); // same shop: shown too
    expect(await flushQueue()).toHaveLength(1);
    expect(received()[0].pass).toBe('pass-1');
  });

  it('sends with nobody signed in, and for another business without showing it', async () => {
    enqueueSale(salePayload, 'one', 600);
    await signInAs(null);
    expect(await flushQueue()).toHaveLength(1);
    await signInAs(ada);
    enqueueSale(salePayload, 'two', 600);
    await signInAs(stranger);
    expect(getQueue()).toHaveLength(0);
    expect((await flushQueue())[0].tenantId).toBe('shop');
  });

  it('gives nobody a way to drop or hold one back', () => {
    expect(Object.keys(queue).filter(k => /remove|delete|discard|drop|retry|clear|hold/i.test(k))).toEqual([]);
  });

  it('numbers them, and a sale that could not be saved does not use a number up', () => {
    enqueueSale(salePayload, 'one', 600);
    const spy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
    expect(() => enqueueSale(salePayload, 'lost', 600)).toThrow();
    spy.mockRestore();
    enqueuePayment({ saleId: 's1', amount: 50, paymentTypeId: 'cash' }, 'two');
    expect(getQueue().map(q => q.seq)).toEqual([1, 2]);
  });

  it('hands a payment in as a payment, with its reference', async () => {
    enqueuePayment({ saleId: 's2', amount: 1200, paymentTypeId: 'tr', reference: 'FT2612' }, 'Payment');
    await flushQueue();
    expect(received()[0]).toMatchObject({ kind: 'payment', amount: 1200, args: { p_sale: 's2', p_amount: 1200, p_payment_type: 'tr', p_reference: 'FT2612' } });
  });

  it('leaves the device once the owner has it to check', async () => {
    api.receive.mockImplementationOnce(async (_p: string, e: any) => ({ status: 'review', seller: 'Ada', amount: e.amount, made_at: e.made_at, doc_no: null, kind: 'sale' }));
    enqueueSale(salePayload, 'too many', 600);
    expect((await flushQueue())[0].status).toBe('review');
    expect(waitingOnDevice()).toBe(0);
  });

  it('keeps everything, in order, when the network is still bad', async () => {
    api.receive.mockRejectedValue(new Error('TypeError: Failed to fetch'));
    enqueueSale(salePayload, 'first', 600); enqueueSale(salePayload, 'second', 600);
    expect(await flushQueue()).toEqual([]);
    expect(api.receive).toHaveBeenCalledTimes(1);
    expect(getQueue().map(q => q.label)).toEqual(['first', 'second']);
  });

  it('keeps one the server could not read, and still sends the rest', async () => {
    api.receive.mockRejectedValueOnce(new Error('This offline entry can’t be read.'));
    enqueueSale(salePayload, 'odd', 600); enqueueSale(salePayload, 'fine', 600);
    expect(await flushQueue()).toHaveLength(1);
    expect(getQueue().map(q => q.label)).toEqual(['odd']);
  });

  it('uses the same reference every time, so it is recorded once', async () => {
    enqueueSale({ ...salePayload, ref: '11111111-1111-4111-8111-111111111111' }, 'sale', 600);
    api.receive.mockRejectedValueOnce(new Error('Failed to fetch'));
    await flushQueue(); await flushQueue();
    expect(received().map(e => e.ref)).toEqual(Array(2).fill('11111111-1111-4111-8111-111111111111'));
  });

  it('asks for a new pass when the old one has ended', async () => {
    enqueueSale(salePayload, 'sale', 600);
    api.receive.mockRejectedValueOnce(new Error("This device's offline pass has ended."));
    api.pass.mockImplementation(async () => 'pass-2');
    expect(await flushQueue()).toEqual([]);
    expect(await flushQueue()).toHaveLength(1);
    expect(received()[1].pass).toBe('pass-2');
  });

  it('sends what the previous version left behind, refused ones included', async () => {
    localStorage.setItem('sf_offline_queue', JSON.stringify([
      { id: 'q_old', type: 'sale', createdAt: 1, payload: salePayload, status: 'failed', failReason: 'Only 4 left', label: 'old', owner: ada },
    ]));
    expect(await flushQueue()).toHaveLength(1);
    expect(received()[0]).toMatchObject({ pass: 'pass-1', amount: 600, seq: null });
  });

  it('works as before until the database has the new part, for the signed-in person only', async () => {
    api.pass.mockRejectedValue(new Error('Could not find the function public.offline_pass(p_device) in the schema cache'));
    localStorage.clear();
    await signInAs(bola);
    enqueueSale(salePayload, 'Bola’s sale', 600);
    await signInAs(null);
    expect(await flushQueue()).toEqual([]);
    expect(api.create).not.toHaveBeenCalled();
    await signInAs(bola);
    expect(await flushQueue()).toHaveLength(1);
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ ...salePayload, ref: expect.stringMatching(uuid) }));
  });

  it('drops saved lists, not the sale, when the device is full', () => {
    localStorage.setItem('sf_cache_goods', 'x'.repeat(50));
    const real = Storage.prototype.setItem;
    const spy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (k === 'sf_offline_queue' && localStorage.getItem('sf_cache_goods')) throw new Error('QuotaExceededError');
      real.call(this, k, v);
    });
    enqueueSale(salePayload, 'sale', 600);
    spy.mockRestore();
    expect(getQueue()).toHaveLength(1);
    expect(localStorage.getItem('sf_cache_goods')).toBeNull();
  });
});
