import { redactNarration, factsFor } from '../../../supabase/functions/bank-explain/prompt';

describe('redactNarration (no personal data to the AI)', () => {
  it('removes names after transfer words', () => {
    const r = redactNarration('NIP TRF FROM ADEBAYO JOHN OKAFOR');
    expect(r).not.toMatch(/ADEBAYO|JOHN|OKAFOR/);
    expect(r).toContain('[name]');
  });
  it('removes account and phone numbers and emails', () => {
    const r = redactNarration('TRANSFER 0123456789 08031234567 bisi@mail.com');
    expect(r).not.toMatch(/0123456789|08031234567|bisi@/);
    expect(r).toContain('[account no]');
    expect(r).toContain('[phone]');
    expect(r).toContain('[email]');
  });
  it('keeps spending words that make a flag make sense', () => {
    expect(redactNarration('POS PURCHASE BET9JA')).toBe('POS PURCHASE BET9JA');
    expect(redactNarration('AIRTIME 08031234567')).toBe('AIRTIME [phone]');
    expect(redactNarration('TRF TO SCHOOL FEES')).toBe('TRF TO SCHOOL FEES');
  });
  it('is applied to evidence sent in the prompt', () => {
    const facts = factsFor({ key: 'k', kind: 'personal_spend', title: 'Looks like betting', amount: 5000, date: '2026-12-01',
      evidence: [{ date: '2026-12-01', amount: 5000, what: 'TRF FROM CHIOMA EZE 2212345678' }] });
    expect(facts).not.toMatch(/CHIOMA|EZE|2212345678/);
  });
});
