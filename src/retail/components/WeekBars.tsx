import React from 'react';
import { naira, nairaShort, lastSevenDays } from '../../pages/Dashboard';

// The last seven days, with today standing out.
export default function WeekBars({ week }: { week: ReturnType<typeof lastSevenDays> }) {
  const top = Math.max(1, ...week.map(w => w.total));
  const best = week.reduce((b, w) => (w.total > b.total ? w : b), week[0]);
  return (
    <ol className="rt-week" aria-label={`Last 7 days. Best day: ${best.long}, ${naira(best.total)}.`}>
      {week.map(w => (
        <li key={w.key} className={w.today ? 'is-today' : undefined} title={`${w.long}: ${naira(w.total)}`}>
          <span>{w.total > 0 ? nairaShort(w.total) : '0'}</span>
          <i style={{ height: `${Math.max(3, (w.total / top) * 100)}%` }} />
          <b>{w.label}</b>
        </li>
      ))}
    </ol>
  );
}
