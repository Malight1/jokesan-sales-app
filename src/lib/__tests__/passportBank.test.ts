import { passportTips } from '../passportTips';
import { linkState } from '../../pages/Passport';
import { fallbackExplanation, splitExplanation } from '../bankFlags';

jest.mock('../supabase', () => ({ supabase: {} }));

const snap = (pts: Record<string, [number, number]>) => ({
  parts: Object.entries(pts).map(([key, [points, max]]) => ({ key, label: key, points, max, detail: '' })),
} as any);

describe('passportTips', () => {
  it('picks the parts with the biggest gap, at most 3', () => {
    const t = passportTips(snap({ history: [20, 20], bank: [0, 25], records: [5, 15], steady: [10, 15], margin: [2, 10] }));
    expect(t).toHaveLength(3);
    expect(t[0]).toMatch(/bank statements/);
    expect(t.join(' ')).not.toMatch(/Each extra month/);
  });
  it('gives nothing when every part is near full', () => {
    expect(passportTips(snap({ history: [19, 20], bank: [24, 25] }))).toEqual([]);
  });
});

describe('linkState', () => {
  const base = { revoked_at: null, expires_at: '2030-01-01T00:00:00Z' } as any;
  it('is live before expiry', () => expect(linkState(base, Date.parse('2029-01-01'))).toBe('live'));
  it('is expired after expiry', () => expect(linkState(base, Date.parse('2031-01-01'))).toBe('expired'));
  it('revoked wins', () => expect(linkState({ ...base, revoked_at: '2029-01-01' }, Date.parse('2029-02-01'))).toBe('revoked'));
});

describe('bank flag words', () => {
  it('never blames staff and always says what to check', () => {
    const kinds = ['transfer_missing', 'cash_not_banked', 'paid_twice', 'personal_spend'] as const;
    for (const kind of kinds) {
      const text = fallbackExplanation({ kind, amount: 45000, title: '3 transfer sales not seen in the bank', summary: { takings: 100000, spent: 5000, deposited: 50000 } } as any);
      expect(text).toMatch(/What to check:/);
      expect(text).not.toMatch(/stole|theft|fraud|staff/i);
      expect(text).toContain('45,000');
    }
  });
  it('splits the check line out', () => {
    expect(splitExplanation('It may be late. What to check: your bank app.')).toEqual({ body: 'It may be late.', check: 'your bank app.' });
    expect(splitExplanation('Just words.')).toEqual({ body: 'Just words.', check: null });
  });
});
