// "Days of stock left": what is on the shelf divided by how many sell a
// day (the last 28 days, from product_sales_rate in 0068).
export type DaysLeft = { days: number | null; tone: 'none' | 'out' | 'low' | 'ok' };

export const LOW_DAYS = 7;

export function daysLeft(qty: number, dailyAvg: number | undefined | null): DaysLeft {
  if (qty <= 0) return { days: 0, tone: 'out' };
  if (!dailyAvg || dailyAvg <= 0) return { days: null, tone: 'none' };
  const days = Math.floor(qty / dailyAvg);
  return { days, tone: days <= LOW_DAYS ? 'low' : 'ok' };
}

export function daysLeftText(d: DaysLeft): string {
  if (d.tone === 'out') return 'None left';
  if (d.days === null) return 'No sales yet';
  if (d.days > 365) return 'Over a year';
  return d.days === 1 ? '1 day' : `${d.days} days`;
}
