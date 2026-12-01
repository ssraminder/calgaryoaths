import { supabaseAdmin } from '@/lib/supabase-server';
import { buildInvoicePdf, type InvoicePayment } from './invoice-pdf';
import { netPaidCents } from '@/lib/payments/payment-requests';
import type { Order, OrderItem } from './types';
import type { TaxRateRow } from './pricing';

const METHOD_LABELS: Record<string, string> = {
  cash: 'Cash',
  e_transfer: 'E-Transfer',
  debit: 'Debit',
  credit: 'Credit',
  cheque: 'Cheque',
  other: 'Other',
  stripe: 'Card (online)',
};

/** Every payment on an order, for invoices: the manual one (if any) plus each Stripe payment. */
export async function loadOrderPayments(order: Order): Promise<InvoicePayment[]> {
  const out: InvoicePayment[] = [];
  const manual = order.manual_paid_cents ?? 0;
  if (manual > 0 && order.payment_method && order.payment_method !== 'stripe') {
    out.push({
      label: METHOD_LABELS[order.payment_method] || order.payment_method,
      reference: order.payment_reference,
      paidAt: order.paid_at,
      amountCents: manual,
    });
  }

  const { data: requests } = await supabaseAdmin
    .from('co_payment_requests')
    .select('status, amount_paid_cents, amount_refunded_cents, stripe_payment_intent_id, paid_at')
    .eq('order_id', order.id)
    .order('paid_at', { ascending: true });

  for (const r of requests || []) {
    const net = netPaidCents(r);
    if (net <= 0) continue;
    out.push({
      label: r.amount_refunded_cents > 0 ? 'Card (online, partly refunded)' : 'Card (online)',
      reference: r.stripe_payment_intent_id,
      paidAt: r.paid_at,
      amountCents: net,
    });
  }
  return out;
}

/** Build the invoice PDF for an order with its items, tax rate and payments. */
export async function buildOrderInvoicePdf(order: Order): Promise<{ bytes: Uint8Array; filename: string }> {
  const { data: items } = await supabaseAdmin
    .from('co_order_items')
    .select('*')
    .eq('order_id', order.id)
    .order('position', { ascending: true });

  let taxRate: TaxRateRow | null = null;
  if (order.tax_province_code) {
    const { data: rate } = await supabaseAdmin
      .from('co_tax_rates')
      .select('province_code, province_name, gst_rate, pst_rate, hst_rate, total_rate')
      .eq('province_code', order.tax_province_code)
      .maybeSingle();
    if (rate) taxRate = rate as TaxRateRow;
  }

  const payments = await loadOrderPayments(order);
  const bytes = await buildInvoicePdf({ order, items: (items || []) as OrderItem[], taxRate, payments });
  return { bytes, filename: `invoice-${order.invoice_number || order.order_number}.pdf` };
}
