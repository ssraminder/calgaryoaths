import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { buildInvoicePdf } from '@/lib/orders/invoice-pdf';
import type { Order } from '@/lib/orders/types';

const order = {
  id: 'o1', order_number: 'APO-2026-0042', order_type: 'apostille', status: 'awaiting_payment',
  order_date: '2026-12-01', expedited: false, subtotal_cents: 9524, tax_cents: 476, total_cents: 10000,
  discount_cents: 0, tax_province_code: 'AB', payment_method: 'stripe', payment_reference: 'pi_123',
  amount_paid_cents: 6000, paid_at: null, customer_name: 'Pat', customer_email: 'pat@example.com',
} as unknown as Order;

describe('invoice PDF payments', () => {
  it('renders a partly paid invoice with several payments', async () => {
    const bytes = await buildInvoicePdf({
      order, items: [], taxRate: null,
      payments: [
        { label: 'Card (online)', reference: 'pi_3PxExampleLongPaymentIntentId', paidAt: '2026-11-30T18:00:00Z', amountCents: 4000 },
        { label: 'Cash', reference: null, paidAt: '2026-12-01T18:00:00Z', amountCents: 2000 },
      ],
    });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThanOrEqual(1);
  });

  it('still renders the old single-payment form when no list is given', async () => {
    const bytes = await buildInvoicePdf({ order: { ...order, status: 'paid' } as Order, items: [], taxRate: null });
    expect(bytes.length).toBeGreaterThan(500);
  });
});
