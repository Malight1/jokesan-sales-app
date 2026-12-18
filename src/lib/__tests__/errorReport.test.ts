import { isStaleRelease, pageOf, reportError, reportServerError, scrub } from '../errorReport';

const mockRpc = jest.fn();
const mockInvoke = jest.fn();
jest.mock('../supabase', () => ({ supabase: {
  rpc: (...a: unknown[]) => mockRpc(...a),
  functions: { invoke: (...a: unknown[]) => mockInvoke(...a) },
} }));
const settle = () => new Promise(r => setTimeout(r, 0));

beforeEach(() => {
  mockRpc.mockReset().mockResolvedValue({ data: true, error: null });
  mockInvoke.mockReset().mockResolvedValue({});
});

it('takes customer details out', () => {
  expect(scrub('bad row for ada@shop.ng, 0803 555 1234, id 7f9c24e8-3b12-4fef-91e0-5c1a2b3d4e5f'))
    .toBe('bad row for [email], [number], id [id]');
});

it('keeps the route, not the ids or the share link', () => {
  expect(pageOf('/passport/' + 'a'.repeat(64) + '?x=1')).toBe('/passport/:id');
  expect(pageOf('/money/statements/7f9c24e8-3b12')).toBe('/money/statements/:id');
  expect(pageOf('/stock-alerts')).toBe('/stock-alerts');
});

it('reports a fault once per visit and asks for the email', async () => {
  reportError('crash', new TypeError('x is undefined'));
  reportError('crash', new TypeError('x is undefined'));
  await settle();
  expect(mockRpc).toHaveBeenCalledTimes(1);
  expect(mockRpc.mock.calls[0][1]).toMatchObject({ p_kind: 'crash', p_message: 'x is undefined' });
  expect(mockInvoke).toHaveBeenCalledWith('error-notify', { body: {} });
});

it('says nothing about a bad network, or the engine refusing a sale', async () => {
  reportError('script', new TypeError('Failed to fetch'));
  reportServerError({ code: 'P0001', message: 'Only 4 left.' });
  reportServerError({ code: '23505', message: 'duplicate key' });
  await settle();
  expect(mockRpc).not.toHaveBeenCalled();
  reportServerError({ code: '42883', message: 'function does not exist' });
  await settle();
  expect(mockRpc).toHaveBeenCalledTimes(1);
});

it('knows an old tab after a new release', () => {
  const e = new Error('Loading chunk 12 failed.'); e.name = 'ChunkLoadError';
  expect(isStaleRelease(e)).toBe(true);
  expect(isStaleRelease(new Error('x is undefined'))).toBe(false);
});
