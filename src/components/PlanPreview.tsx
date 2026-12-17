import React from 'react';

// Sample screens shown softly blurred behind a locked tool, so an owner can
// see what they would get. Made-up figures; purely decorative (aria-hidden).
export type PreviewKind = 'cash' | 'passport' | 'bank' | 'money' | 'list' | 'chat' | 'report';

const Tile = ({ label, value, tone }: { label: string; value: string; tone?: 'good' | 'bad' }) => (
  <div className="pp-tile"><span>{label}</span><strong className={tone ? `is-${tone}` : ''}>{value}</strong></div>
);

function Cash() {
  const pts = [62, 58, 64, 55, 47, 52, 41, 36, 44, 50, 57, 61, 66];
  const w = 520, h = 150, max = 80;
  const xy = pts.map((v, i) => `${(i / (pts.length - 1)) * w},${h - (v / max) * h}`);
  return (
    <>
      <div className="pp-tiles"><Tile label="Cash today" value="₦1,240,000" /><Tile label="Lowest point" value="₦318,000" /><Tile label="In 13 weeks" value="₦1,610,000" tone="good" /></div>
      <div className="pp-card">
        <div className="pp-chips"><span>+ Take a loan</span><span>+ Hire someone</span><span className="is-on">+ Buy a freezer</span></div>
        <svg viewBox={`0 0 ${w} ${h}`} className="pp-chart" preserveAspectRatio="none">
          <polygon points={`0,${h} ${xy.join(' ')} ${w},${h}`} fill="rgba(37,99,235,0.12)" />
          <polyline points={xy.join(' ')} fill="none" stroke="#2563eb" strokeWidth="3" strokeLinejoin="round" />
        </svg>
        <p className="pp-answer">Yes, you can afford it. Lowest point ₦318,000 in week 7.</p>
      </div>
    </>
  );
}

function Passport() {
  return (
    <>
      <div className="pp-card pp-row">
        <svg viewBox="0 0 80 80" className="pp-ring"><circle cx="40" cy="40" r="32" fill="none" stroke="#e2e8f0" strokeWidth="9" />
          <circle cx="40" cy="40" r="32" fill="none" stroke="#2563eb" strokeWidth="9" strokeDasharray={`${0.72 * 201} 201`} strokeLinecap="round" transform="rotate(-90 40 40)" />
          <text x="40" y="46" textAnchor="middle" fontSize="20" fontWeight="700" fill="#0f172a">72</text></svg>
        <div className="pp-grow"><b>Good record</b><span className="pp-line" /><span className="pp-line short" />
          <div className="pp-loan"><span>Safe loan size</span><strong>₦900,000</strong></div></div>
      </div>
      <div className="pp-tiles"><Tile label="Sales, 12 months" value="₦14,920,000" /><Tile label="Gross margin" value="24%" /><Tile label="Free cash a month" value="₦310,000" /></div>
      <div className="pp-card pp-bars">{[48, 52, 56, 50, 60, 63, 59, 66, 64, 68, 72, 63].map((v, i) => <i key={i} style={{ height: `${v}%` }} />)}</div>
    </>
  );
}

function Bank() {
  const rows: [string, string, string][] = [
    ['2 transfer sales not found in the bank', '₦72,500', 'bad'],
    ['Cash taken that didn’t reach the bank', '₦41,000', 'bad'],
    ['Ade Wholesale may have been paid twice', '₦48,000', 'warn'],
  ];
  return (
    <div className="pp-card pp-list">
      {rows.map(([t, a, tone]) => (
        <div key={t} className="pp-flag"><i className={`is-${tone}`} /><div className="pp-grow"><b>{t}</b><span className="pp-line short" /></div><strong>{a}</strong></div>
      ))}
    </div>
  );
}

function Money() {
  return (
    <>
      <div className="pp-tiles"><Tile label="Access Bank" value="₦1,082,400" /><Tile label="Cash drawer" value="₦96,500" /><Tile label="Moniepoint POS" value="₦214,000" /></div>
      <div className="pp-card pp-list">{['Transfer to Access Bank', 'Owner money in', 'Loan repayment', 'POS settlement'].map((t, i) => (
        <div key={t} className="pp-flag"><i className={i % 2 ? 'is-good' : 'is-blue'} /><div className="pp-grow"><b>{t}</b></div><strong>₦{(48 + i * 37).toFixed(0)},000</strong></div>
      ))}</div>
    </>
  );
}

function List() {
  return (
    <div className="pp-card pp-list">
      {['QT-0042 · Bisi Stores', 'QT-0041 · Grace Foods', 'QT-0040 · Okafor & Sons', 'QT-0039 · Halima Mart', 'QT-0038 · Sunrise Kitchen'].map((t, i) => (
        <div key={t} className="pp-flag"><i className={i < 2 ? 'is-blue' : 'is-good'} /><div className="pp-grow"><b>{t}</b><span className="pp-line short" /></div><strong>₦{(120 + i * 45).toFixed(0)},000</strong></div>
      ))}
    </div>
  );
}

function Chat() {
  return (
    <div className="pp-card pp-chat">
      <p className="me">Which products made the most profit last month?</p>
      <p>Peak Milk 400g made ₦184,000, then Mama Gold Rice 5kg with ₦152,500. Kings Oil is selling fast and has 6 days of stock left.</p>
      <p className="me">What should I reorder this week?</p>
    </div>
  );
}

function Report() {
  return (
    <>
      <div className="pp-tiles"><Tile label="Money in" value="₦3,410,000" tone="good" /><Tile label="Money out" value="₦2,870,000" /><Tile label="Net" value="₦540,000" tone="good" /></div>
      <div className="pp-card pp-bars">{[40, 55, 48, 62, 58, 70, 66, 74].map((v, i) => <i key={i} style={{ height: `${v}%` }} />)}</div>
    </>
  );
}

const KINDS: Record<PreviewKind, () => React.ReactElement> = { cash: Cash, passport: Passport, bank: Bank, money: Money, list: List, chat: Chat, report: Report };

export default function PlanPreview({ kind }: { kind: PreviewKind }) {
  const C = KINDS[kind];
  return <div className="pp"><C /></div>;
}
