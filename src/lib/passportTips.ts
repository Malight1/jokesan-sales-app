import type { PassportSnapshot } from './api';

// Plain next steps for the parts of the score with the most room to grow.
const TIP: Record<string, string> = {
  history: 'Keep recording every sale. Each extra month of records adds to your score.',
  records: 'Pick how each sale was paid (cash, transfer, POS) so the records show where money came from.',
  bank: 'Upload your bank statements every month and match the lines in Money.',
  steady: 'Steadier monthly sales score higher. Keep recording sales in quiet months too.',
  margin: 'Check your selling prices against cost. A healthier margin raises your score.',
  debts: 'Chase customers who owe you. Money collected faster scores higher.',
  clean: 'Clear the problems found in the bank check on your statements.',
};

export function passportTips(s: PassportSnapshot, max = 3): string[] {
  return s.parts
    .map(p => ({ key: p.key, gap: p.max - Number(p.points), share: p.max ? Number(p.points) / p.max : 1 }))
    .filter(p => p.share < 0.8 && TIP[p.key])
    .sort((a, b) => b.gap - a.gap)
    .slice(0, max)
    .map(p => TIP[p.key]);
}
