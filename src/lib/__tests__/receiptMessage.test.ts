import { receiptMessage } from '../whatsapp';
import { receiptHtml } from '../receipt';

const items = [
  { name: 'Peak Milk Tin 400g', qty: 2, unitPrice: 2800, amount: 5600 },
  { name: 'Dettol Soap 100g', qty: 3, unitPrice: 600, amount: 1800 },
];

describe('WhatsApp receipt', () => {
  it('lists every item, VAT, paid and change for a paid sale', () => {
    const m = receiptMessage({ businessName: 'Kesington Stores', docNo: 'KSG-INV-000131', date: '2026-11-29', customerName: 'Chioma Okafor',
      items, subtotal: 7400, vatRate: 7.5, vatAmount: 555, total: 7955, paid: 8000, change: 45, balance: 0 });
    expect(m).toContain('Hello Chioma, here is your receipt.');
    expect(m).toContain('*Kesington Stores*');
    expect(m).toContain('Receipt KSG-INV-000131 · 29 Nov 2026');
    expect(m).toContain('2 × Peak Milk Tin 400g  ₦5,600');
    expect(m).toContain('VAT (7.5%): ₦555');
    expect(m).toContain('*Total: ₦7,955*');
    expect(m).toContain('Change: ₦45');
    expect(m).toContain('Paid in full ✅');
    expect(m).not.toContain('Pay by bank transfer');
  });

  it('shows the balance and where to pay when money is owed, and skips walk-in names', () => {
    const m = receiptMessage({ businessName: 'Kesington Stores', customerName: 'Walk-in customer', items, total: 7400, paid: 4000, balance: 3400,
      bank: { bank_name: 'Access Bank', account_number: '0123456789', account_name: 'Kesington Stores Ltd' } });
    expect(m.startsWith('Here is your receipt.')).toBe(true);
    expect(m).toContain('*Balance due: ₦3,400*');
    expect(m).toContain('0123456789');
  });

  it('lists each method for a split payment', () => {
    const m = receiptMessage({ businessName: 'Shop', items, total: 4000, paid: 4000, balance: 0,
      payments: [{ name: 'Cash', amount: 2000 }, { name: 'Bank Transfer', amount: 2000 }] });
    expect(m).toContain('Paid by Cash: ₦2,000');
    expect(m).toContain('Paid by Bank Transfer: ₦2,000');
    expect(m).not.toContain('Paid: ');
    expect(m).toContain('Paid in full ✅');
  });

  it('keeps long sales readable', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ name: `Item ${i + 1}`, qty: 1, unitPrice: 100, amount: 100 }));
    const m = receiptMessage({ businessName: 'Shop', items: many, total: 2000, paid: 2000, balance: 0 });
    expect(m).toContain('Item 15');
    expect(m).not.toContain('Item 16  ');
    expect(m).toContain('…and 5 more items');
  });
});

describe('till receipt logo', () => {
  const base = { companyName: 'Kesington Stores', invoiceNo: 'KSG-INV-1', date: new Date('2026-11-29T10:00:00'), items, total: 7400, paid: 7400, balance: 0 };
  it('prints the logo when there is one', () => {
    expect(receiptHtml({ ...base, logoUrl: 'data:image/png;base64,AAAA' }, 80)).toContain('<img class="logo"');
  });
  it('prints one line per method for a split payment', () => {
    const html = receiptHtml({ ...base, payments: [{ name: 'Cash', amount: 3400 }, { name: 'POS <Card>', amount: 4000 }] }, 80);
    expect(html).toContain('Paid by Cash');
    expect(html).toContain('Paid by POS &lt;Card&gt;');
  });
  it('never prints a logo from a web address', () => {
    expect(receiptHtml({ ...base, logoUrl: 'https://evil.example/x.png' }, 80)).not.toContain('<img');
    expect(receiptHtml(base, 58)).not.toContain('<img');
  });
});
