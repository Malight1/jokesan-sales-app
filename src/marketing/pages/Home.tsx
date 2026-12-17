import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight, CheckCircle2, Store, Factory, WifiOff, FileText, CreditCard,
  ShieldCheck, Building2, UserPlus, PackagePlus, TrendingUp, Check,
  CalendarCheck, HandCoins, PackageSearch, Wallet, Search, Bell, Command,
} from 'lucide-react';
import ScreenshotFrame, { PhoneFrame } from '../ScreenshotFrame';
import PlanCards from '../PlanCards';
import PlanGuide from '../PlanGuide';
import Reveal from '../Reveal';
import useMeta from '../useMeta';

// Short, checkable claims only. Every one of these is a shipped feature.
const PROOF = [
  { icon: WifiOff, label: 'Sells with no network' },
  { icon: FileText, label: 'PDF invoices, receipts and statements' },
  { icon: CreditCard, label: 'Paystack pay links' },
  { icon: ShieldCheck, label: 'NAFDAC batch and expiry tracking' },
  { icon: Building2, label: 'Multiple branches' },
];

// The three kinds of action the Monday brief picks from (src/lib/brief.ts).
const BRIEF_POINTS = [
  { icon: HandCoins, title: 'Who to chase', body: 'Customers who are late paying, how much, and how long it has been.' },
  { icon: PackageSearch, title: 'What to restock', body: 'Products about to run out, worked out from how fast they really sell.' },
  { icon: Wallet, title: 'Who to pay', body: 'Supplier bills due this week, so you keep your credit with them.' },
];

type Audience = 'shop' | 'maker';

const AUDIENCES: Record<Audience, {
  tab: string; icon: typeof Store; who: string; title: string; points: string[];
  shot: { src: string; alt: string; w: number; h: number }; signup: string;
}> = {
  shop: {
    tab: 'I run a shop',
    icon: Store,
    who: 'Supermarkets, pharmacies, provision stores, boutiques, phone and spare-parts shops',
    title: 'Run the whole shop from the till.',
    points: [
      'Ring up a sale in seconds: tap, scan a barcode, or search. Cash, transfer or credit.',
      'Buy stock from a supplier and see your margin on every item before you save.',
      'Know what is running out, what has not sold in 30 days, and how much cash is sitting on your shelves.',
      'Sell on credit, then send a polite payment reminder in one tap.',
      'Expiry dates for drugs and food, and the option to sell the earliest-expiring stock first.',
    ],
    shot: { src: '/screenshots/retail-dashboard.webp', alt: 'ProfixBook shop dashboard: the Monday brief, then today’s takings and the last 7 days', w: 1800, h: 1125 },
    signup: '/login?signup=1&type=retail',
  },
  maker: {
    tab: 'I make products',
    icon: Factory,
    who: 'Soap, cosmetics, food and drinks, bakeries, water, plastics, chemicals',
    title: 'From raw material to real profit.',
    points: [
      'Recipes turn raw materials into finished goods, costed layer by layer, so every sale shows its true margin.',
      'Batch numbers, expiry dates and NAFDAC-ready labels, with a full recall trace.',
      'Reorder suggestions for raw materials, worked out from how fast you actually use them.',
      'Separate stock per branch or depot, with transfers that keep the original cost.',
      'A storekeeper view that shows what to buy, what to produce and what is about to expire.',
    ],
    shot: { src: '/screenshots/storekeeper.webp', alt: 'ProfixBook storekeeper view: stock health, items to buy or produce, and batches expiring soon', w: 1800, h: 1125 },
    signup: '/login?signup=1&type=manufacturing',
  },
};

const PROBLEMS: { problem: string; solution: React.ReactNode }[] = [
  { problem: "I sell for what feels right. I don't actually know my margin.",
    solution: <>Every sale is costed from the exact stock it came from, so <b>profit is real</b>, not a guess.</> },
  { problem: 'Most inventory apps assume I make things. I just buy and sell.',
    solution: <>Pick <b>shop</b> when you sign up and you get a till-first dashboard. No raw materials, no production screens.</> },
  { problem: 'Someone sent a fake bank alert and I only found out at closing.',
    solution: <><b>Paystack pay links</b> confirm themselves the moment the money actually lands.</> },
  { problem: 'Customers owe me money and I am too shy to keep chasing them.',
    solution: <>See <b>who owes what and for how long</b>, then send a polite, ready-made reminder.</> },
  { problem: 'Network goes and my sales stop.',
    solution: <>The till <b>keeps selling offline</b> and syncs everything when the network is back.</> },
  { problem: 'One branch runs out while another has too much.',
    solution: <><b>Stock per branch</b>, transfers between them, and alerts before anything runs out.</> },
];

const STEPS = [
  { icon: UserPlus, title: 'Sign up in two minutes', body: 'Tell us your business name and whether you run a shop or make products. No card needed.' },
  { icon: PackagePlus, title: 'Add your products', body: 'Type them in, scan their barcodes, or bring them all in from an Excel sheet at once.' },
  { icon: TrendingUp, title: 'Sell and see your profit', body: 'Start ringing up sales. Your dashboard shows takings, profit and who owes you from day one.' },
];

const MINI_FAQ = [
  { q: 'Does it work on my phone?', a: 'Yes. ProfixBook runs in the browser on any phone, tablet or laptop, and you can add it to your home screen like an app. Nothing to install.' },
  { q: 'Can my staff use it without seeing my profit?', a: 'Yes. Cashiers, storekeepers and accountants each get their own login and only see what their role needs. Costs and profit stay with you.' },
  { q: 'What happens after the 14-day trial?', a: 'Choose a plan to keep going. If you don’t, you move to the Free plan: the owner keeps selling, with up to 50 products and 100 sales a month. Nothing is deleted.' },
];

function AudienceSwitcher() {
  const [active, setActive] = useState<Audience>('shop');
  const tabs = useRef<Record<Audience, HTMLButtonElement | null>>({ shop: null, maker: null });
  const order: Audience[] = ['shop', 'maker'];

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const next = order[(order.indexOf(active) + 1) % order.length];
    setActive(next);
    tabs.current[next]?.focus();
  };

  return (
    <section id="who-its-for" className="mkt-section mkt-audience">
      <Reveal className="mkt-section__head">
        <span className="mkt-eyebrow">Who it's for</span>
        <h2>Built for how your business actually works.</h2>
        <p>A shop and a factory don't need the same screens. Tell us which you are and ProfixBook shapes itself around it.</p>
      </Reveal>

      <div className="mkt-audience__tabs" role="tablist" aria-label="Type of business" onKeyDown={onKey}>
        {order.map(id => {
          const a = AUDIENCES[id];
          return (
            <button
              key={id}
              ref={el => { tabs.current[id] = el; }}
              role="tab"
              id={`aud-tab-${id}`}
              aria-selected={active === id}
              aria-controls={`aud-panel-${id}`}
              tabIndex={active === id ? 0 : -1}
              className={active === id ? 'is-on' : ''}
              onClick={() => setActive(id)}
            >
              <a.icon size={18} aria-hidden="true" /> {a.tab}
            </button>
          );
        })}
      </div>

      {order.map(id => {
        const a = AUDIENCES[id];
        return (
          <div
            key={id}
            role="tabpanel"
            id={`aud-panel-${id}`}
            aria-labelledby={`aud-tab-${id}`}
            hidden={active !== id}
            className="mkt-audience__panel"
          >
            <div className="mkt-audience__copy">
              <p className="mkt-audience__who">{a.who}</p>
              <h3>{a.title}</h3>
              <ul>
                {a.points.map(p => <li key={p}><Check size={16} aria-hidden="true" /> <span>{p}</span></li>)}
              </ul>
              <Link to={a.signup} className="btn-primary btn-lg">Start free as {id === 'shop' ? 'a shop' : 'a manufacturer'} <ArrowRight size={16} /></Link>
            </div>
            <ScreenshotFrame src={a.shot.src} alt={a.shot.alt} width={a.shot.w} height={a.shot.h} className="mkt-audience__shot" />
          </div>
        );
      })}
    </section>
  );
}

export default function Home() {
  useMeta(
    'ProfixBook, Inventory & Sales for Nigerian Businesses',
    'Point of sale, stock, purchases and debtors in one place. Know your real profit. Built for Nigerian shops, supermarkets, pharmacies and manufacturers, and it keeps selling when the network drops.'
  );
  return (
    <>
      <section className="mkt-hero">
        <div className="mkt-hero__copy">
          <h1>Know your real profit, whether you make it or resell it.</h1>
          <p>For shops, supermarkets, pharmacies and manufacturers. Sales, stock, purchases and debtors in one place, a till that keeps selling when the network drops, and a dashboard that shows what you actually made.</p>
          <div className="mkt-hero__cta">
            <Link to="/login?signup=1" className="btn-primary btn-lg">Start free trial <ArrowRight size={16} /></Link>
            <a href="#who-its-for" className="mkt-hero__more">See it for your business</a>
          </div>
          <p className="mkt-hero__trust">14-day free trial. No card needed. Works on a phone, tablet or laptop.</p>
        </div>
        <div className="mkt-hero__visual">
          <ScreenshotFrame src="/screenshots/pos.webp" alt="ProfixBook point of sale with a customer's basket" width={1800} height={1125} eager className="mkt-hero__shot" />
          <PhoneFrame src="/screenshots/pos-mobile.webp" alt="The same till on a phone" width={780} height={1400} eager className="mkt-hero__phone" />
        </div>
      </section>

      <section className="mkt-proof" aria-label="What's included">
        <ul>
          {PROOF.map(p => <li key={p.label}><p.icon size={17} aria-hidden="true" /> {p.label}</li>)}
        </ul>
      </section>

      <AudienceSwitcher />

      <section id="how-it-helps" className="mkt-section mkt-section--alt">
        <Reveal className="mkt-section__head">
          <span className="mkt-eyebrow">Sound familiar?</span>
          <h2>Where Nigerian businesses quietly lose money.</h2>
          <p>And what ProfixBook does about each one.</p>
        </Reveal>
        <div className="mkt-pgrid">
          {PROBLEMS.map((p, i) => (
            <Reveal delay={Math.min(i, 5) * 60} key={i} className="mkt-pcard">
              <p className="mkt-pcard__problem">&ldquo;{p.problem}&rdquo;</p>
              <p className="mkt-pcard__solution"><CheckCircle2 size={16} aria-hidden="true" /> <span>{p.solution}</span></p>
            </Reveal>
          ))}
        </div>
      </section>

      <section className="mkt-section">
        <Reveal className="mkt-section__head">
          <span className="mkt-eyebrow">Getting started</span>
          <h2>Selling today, not next month.</h2>
        </Reveal>
        <div className="mkt-steps">
          {STEPS.map((s, i) => (
            <Reveal key={s.title} className="mkt-step">
              <span className="mkt-step__num" aria-hidden="true">{i + 1}</span>
              <s.icon size={22} aria-hidden="true" className="mkt-step__icon" />
              <h3>{s.title}</h3>
              <p>{s.body}</p>
            </Reveal>
          ))}
        </div>
      </section>

      <section className="mkt-section mkt-section--alt">
        <Reveal className="mkt-owner">
          <div className="mkt-owner__copy">
            <span className="mkt-eyebrow">For the owner</span>
            <h2>See the money, not just the sales.</h2>
            <ul>
              <li><Check size={16} aria-hidden="true" /> <span>Today’s takings across every branch, against yesterday and the last 7 days.</span></li>
              <li><Check size={16} aria-hidden="true" /> <span>Cash tied up in stock, valued at what you paid, not what you’ll sell it for.</span></li>
              <li><Check size={16} aria-hidden="true" /> <span>Who owes you and how late they are, with a payment reminder one tap away.</span></li>
              <li><Check size={16} aria-hidden="true" /> <span>What’s running out, what’s sitting on the shelf, and your best sellers.</span></li>
              <li><Check size={16} aria-hidden="true" /> <span>Till watch: returns, voids and credit your cashiers gave this week.</span></li>
            </ul>
            <Link to="/product" className="mkt-link">See everything ProfixBook does <ArrowRight size={14} /></Link>
          </div>
          <ScreenshotFrame src="/screenshots/owner-view.webp" alt="Owner dashboard: today’s takings for all branches, cash tied up in stock, and customers who owe with a Remind button" width={1480} height={715} className="mkt-owner__shot" />
        </Reveal>
      </section>

      <section id="monday-brief" className="mkt-section">
        <div className="mkt-feature mkt-feature--flip">
          <Reveal className="mkt-feature__copy">
            <span className="mkt-eyebrow"><CalendarCheck size={14} aria-hidden="true" /> Your Monday brief</span>
            <h2>Three things to do this week, waiting on your dashboard.</h2>
            <p>Every Monday ProfixBook reads last week’s numbers and picks the three jobs that matter most. Tick them off as you go, or print it and save it as a PDF.</p>
            <ul className="mkt-feature__points">
              {BRIEF_POINTS.map(p => (
                <li key={p.title}>
                  <p.icon size={18} aria-hidden="true" />
                  <div><h3>{p.title}</h3><p>{p.body}</p></div>
                </li>
              ))}
            </ul>
            <span className="mkt-plantag">On Growth and Business plans, and in the free trial</span>
          </Reveal>
          <Reveal className="mkt-duo">
            <ScreenshotFrame src="/screenshots/retail-dashboard.webp" alt="The owner’s dashboard on a laptop, with the Monday brief at the top: chase late payers, restock, pay suppliers" width={1800} height={1125} className="mkt-duo__shot" />
            <PhoneFrame src="/screenshots/dashboard-mobile.webp" alt="The same Monday brief on a phone" width={780} height={1400} className="mkt-duo__phone" />
          </Reveal>
        </div>
      </section>

      <section className="mkt-section mkt-section--alt">
        <div className="mkt-feature">
          <Reveal className="mkt-feature__copy">
            <span className="mkt-eyebrow">Quicker every day</span>
            <h2>Find anything in two keystrokes.</h2>
            <ul className="mkt-feature__points mkt-feature__points--plain">
              <li><Command size={18} aria-hidden="true" /> <div><p>Press <kbd>Ctrl</kbd> <kbd>K</kbd> and type: a product, a customer, a page, or a job like “check a bank statement”.</p></div></li>
              <li><Bell size={18} aria-hidden="true" /> <div><p>One bell for everything that needs you: late payers, bills due, stock expiring, bank lines to check.</p></div></li>
              <li><Search size={18} aria-hidden="true" /> <div><p>On a phone, tap the search button at the top of any screen.</p></div></li>
            </ul>
          </Reveal>
          <Reveal className="mkt-duo">
            <ScreenshotFrame src="/screenshots/quick-search.webp" alt="ProfixBook on a laptop with search open: typing cash shows Cash ahead, Check a bank statement, and Bank and Cash" width={1800} height={1125} className="mkt-duo__shot" />
            <PhoneFrame src="/screenshots/search-mobile.webp" alt="The same search on a phone" width={780} height={1400} className="mkt-duo__phone" />
          </Reveal>
        </div>
      </section>

      <section className="mkt-section">
        <Reveal className="mkt-section__head">
          <span className="mkt-eyebrow">Pricing</span>
          <h2>Simple plans. Start free, upgrade when you grow.</h2>
        </Reveal>
        <PlanCards />
        <div className="mkt-home-fit"><PlanGuide compact /></div>
        <p className="mkt-pricing__note">Every plan starts with a 14-day free trial. Pay monthly or yearly. <Link to="/pricing">Compare plans <ArrowRight size={14} /></Link></p>
      </section>

      <section className="mkt-section mkt-section--alt">
        <Reveal className="mkt-section__head">
          <span className="mkt-eyebrow">Questions</span>
          <h2>What people ask before they start.</h2>
        </Reveal>
        <div className="mkt-faq-list">
          {MINI_FAQ.map(f => (
            <details key={f.q} className="mkt-faq-item">
              <summary>{f.q}</summary>
              <p>{f.a}</p>
            </details>
          ))}
        </div>
        <p className="mkt-pricing__note"><Link to="/faq">More answers <ArrowRight size={14} /></Link></p>
      </section>

      <section className="mkt-final-cta">
        <Reveal>
          <h2>Stop guessing your profit.</h2>
          <p>Free for 14 days. Set up in minutes. No card required.</p>
          <div className="mkt-final-cta__actions">
            <Link to="/login?signup=1&type=retail" className="btn-primary btn-lg"><Store size={18} aria-hidden="true" /> Start as a shop</Link>
            <Link to="/login?signup=1&type=manufacturing" className="btn-secondary btn-lg mkt-final-cta__alt"><Factory size={18} aria-hidden="true" /> Start as a manufacturer</Link>
          </div>
        </Reveal>
      </section>
    </>
  );
}
