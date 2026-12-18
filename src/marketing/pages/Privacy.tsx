import React from 'react';
import { Link } from 'react-router-dom';
import useMeta from '../useMeta';

// DRAFT, see the same notice in Terms.tsx and LANDING_PAGE_PLAN.md section 6.
// Not reviewed by a lawyer yet; a reasonable starting point only.
export default function Privacy() {
  useMeta('Privacy Policy, ProfixBook', 'What ProfixBook collects, why, and how it\'s protected.');
  return (
    <div className="mkt-legal">
      <section className="mkt-section mkt-section--intro">
        <span className="mkt-eyebrow">Legal</span>
        <h1>Privacy Policy</h1>
        <p>Last updated 8 December 2026.</p>
      </section>

      <section className="mkt-section mkt-legal__body">
        <div className="mkt-legal__notice">
          <strong>This is a draft.</strong> It has not yet been reviewed by a lawyer. It's published so there's
          something real behind the link while that review happens. Treat it as a starting point, not a
          finished legal document.
        </div>

        <h2>1. What we collect</h2>
        <p>When you create an account: your name, email, phone number if you provide one, and your company name. When you use ProfixBook: whatever you record about your own business, products, customers, suppliers, sales, purchases, stock movements and similar. We don't collect more than what running the software needs.</p>

        <h2>2. How we use it</h2>
        <p>To run the service you signed up for. That means showing you your own dashboard, processing your own sales, sending the WhatsApp messages and reminders you ask it to send, and answering questions you ask the Ask ProfixBook assistant using your own business's data. We don't sell your data, and we don't share it with other ProfixBook customers.</p>

        <h2>3. Who else sees it</h2>
        <p>A short, genuine list. We don't use more third parties than this:</p>
        <ul>
          <li><strong>Supabase</strong> hosts our database, authentication and file storage.</li>
          <li><strong>Paystack</strong> processes payments, both your subscription and, if you connect your own account, your customers' payments to you. ProfixBook never sees your card details.</li>
          <li><strong>Groq</strong> powers the Ask ProfixBook assistant and the plain-words explanations in the bank check. It only sees the specific question or problem and the figures needed to explain it, never your whole database. For the bank check we send dates, amounts and bank descriptions with people's names, account numbers, phone numbers and emails removed first. Groq's servers are outside Nigeria.</li>
          <li><strong>Lenders you choose</strong>. If you sign a Financial Passport, the lender you send it to sees the figures on it (see below). Nobody else does.</li>
        </ul>

        <h2>4. Financial Passport</h2>
        <p>The Financial Passport is a signed summary of your business you can give a lender. It is only made when the business owner ticks a box agreeing to share it, and that agreement is recorded with the date.</p>
        <ul>
          <li>It contains your business name, RC number and address, monthly sales, margin, money owed to you, bank match results, an evidence score and a suggested loan size. It does not contain your customers' or staff names, or your bank account numbers.</li>
          <li>Anyone with the PDF or check link can confirm it is genuine, so only send it to the lender you chose. Lenders are told to use it only to assess your loan.</li>
          <li>Each Passport stops working after 14, 30 or 60 days, whichever you pick. You can stop it sooner at any time. We record how many times it was checked so you can see if the lender opened it.</li>
          <li>We delete a Passport and its figures 90 days after it ends or is stopped.</li>
        </ul>

        <h2>5. Security</h2>
        <p>Your data is scoped to your own business by the database itself, not just by the app's screens. Even a direct request for another business's data is refused at the database level. Sensitive secrets, like a payment provider key you connect, are stored in a vault your own account can't read back, not as plain text.</p>

        <h2>6. What happens if you stop paying</h2>
        <p>Your account moves to the Free plan. Nothing is deleted. You can export your data at any time, and choose a paid plan whenever you need more.</p>

        <h2>7. Your rights</h2>
        <p>Under Nigeria's Data Protection Act, you can ask what personal data we hold about you, ask us to correct it, or ask us to delete your account and its data entirely. Contact us to make any of these requests.</p>

        <h2>8. Cookies and local storage</h2>
        <p>ProfixBook keeps you signed in using your browser's local storage, not tracking cookies. If you use the offline point-of-sale mode, sales you ring up while offline are also kept in your browser until they are sent.</p>
        <p>If something in the app breaks, we record what went wrong, the page it happened on, the business signed in and the type of device, so we can fix it. We take out email addresses and long numbers such as phone numbers first.</p>

        <h2>9. Changes to this policy</h2>
        <p>We may update this policy as ProfixBook changes. We'll post the new version here with an updated date.</p>

        <h2>10. Contact</h2>
        <p>Questions about your data? Reach us on WhatsApp from the <Link to="/">footer</Link>.</p>
      </section>
    </div>
  );
}
