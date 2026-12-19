import { CALGARY_TZ } from '@/lib/calgary-time';
import { supabaseAdmin } from '@/lib/supabase-server';
import { sendEmail } from '@/lib/email';
import { formatCents } from '@/lib/orders/pricing';
import { recordOrderEmail, normalizeMessageId } from '@/lib/orders/email-log';
import { buildOrderInvoicePdf } from '@/lib/orders/invoice-data';
import { siteUrl } from '@/lib/stripe';
import { payPath, type PaymentRequest } from './payment-requests';
import type { Order } from '@/lib/orders/types';

const FOOTER = `<p>- Calgary Oaths<br/>(587) 600-0746 . info@calgaryoaths.com</p>`;
const REPLY_TO = 'info@calgaryoaths.com';

export function escapeHtml(s: string | null | undefined): string {
  return (s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

type Triggerer = { id: string; fullName?: string | null; email?: string | null } | null;

/** Email the customer their /pay link. Returns the Brevo message id when available. */
export async function sendPaymentLinkEmail(req: PaymentRequest, opts: { origin?: string; triggeredBy?: Triggerer } = {}) {
  const url = `${siteUrl(opts.origin)}${payPath(req.token)}`;
  const amount = formatCents(req.amount_cents);
  const subject = `Payment request from Calgary Oaths - ${amount}`;
  const expiry = req.expires_at
    ? `<p style="color:#6b7280;font-size:13px;">This link is valid until ${new Date(req.expires_at).toLocaleDateString('en-CA', { timeZone: CALGARY_TZ, dateStyle: 'long' })}.</p>`
    : '';

  const resp = await sendEmail({
    to: req.customer_email,
    replyTo: REPLY_TO,
    subject,
    html: `
      <p>Hi ${escapeHtml(req.customer_name) || 'there'},</p>
      <p>Calgary Oaths has sent you a request for payment.</p>
      <table style="border-collapse:collapse;font-size:14px;margin:12px 0;">
        <tr><td style="padding:4px 12px 4px 0;color:#6b7280;">For</td><td style="padding:4px 0;"><strong>${escapeHtml(req.description)}</strong></td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#6b7280;">Amount</td><td style="padding:4px 0;"><strong>${amount} CAD</strong></td></tr>
      </table>
      <p><a href="${url}" style="display:inline-block;background:#1e2a4a;color:#fff;padding:12px 22px;border-radius:6px;text-decoration:none;font-weight:600;">Pay securely</a></p>
      <p style="font-size:13px;color:#6b7280;">Or copy this link: <a href="${url}">${url}</a></p>
      <p style="font-size:13px;color:#6b7280;">Payments are processed securely by Stripe. We never see your card number.</p>
      ${expiry}
      <p>If you have any questions, just reply to this email.</p>
      ${FOOTER}
    `,
  });

  if (req.order_id) {
    await recordOrderEmail({
      orderId: req.order_id,
      messageId: normalizeMessageId(resp?.messageId as string | undefined),
      recipient: req.customer_email,
      subject,
      kind: 'payment_link',
      triggeredBy: opts.triggeredBy ?? null,
    });
  }
  return resp;
}

/** Customer receipt for a Stripe payment that did not (yet) settle an order. */
export async function sendPaymentReceiptEmail(req: PaymentRequest, opts: { orderNumber?: string | null; balanceCents?: number } = {}) {
  const amount = formatCents(req.amount_paid_cents ?? req.amount_cents);
  const subject = `Payment received - ${amount} - Calgary Oaths`;
  const balance = opts.balanceCents && opts.balanceCents > 0
    ? `<p>Remaining balance on order ${escapeHtml(opts.orderNumber)}: <strong>${formatCents(opts.balanceCents)}</strong>. We'll be in touch about the rest.</p>`
    : '';
  const invoiceNote = req.order_id
    ? ''
    : `<p>We'll email you an invoice once your order is set up.</p>`;

  const resp = await sendEmail({
    to: req.customer_email,
    replyTo: REPLY_TO,
    subject,
    html: `
      <p>Hi ${escapeHtml(req.customer_name) || 'there'},</p>
      <p>Thank you - we've received your payment.</p>
      <table style="border-collapse:collapse;font-size:14px;margin:12px 0;">
        <tr><td style="padding:4px 12px 4px 0;color:#6b7280;">For</td><td style="padding:4px 0;">${escapeHtml(req.description)}</td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#6b7280;">Amount</td><td style="padding:4px 0;"><strong>${amount} CAD</strong></td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#6b7280;">Date</td><td style="padding:4px 0;">${new Date(req.paid_at || Date.now()).toLocaleString('en-CA', { timeZone: CALGARY_TZ, dateStyle: 'medium', timeStyle: 'short' })}</td></tr>
        ${req.stripe_payment_intent_id ? `<tr><td style="padding:4px 12px 4px 0;color:#6b7280;">Reference</td><td style="padding:4px 0;"><code>${escapeHtml(req.stripe_payment_intent_id)}</code></td></tr>` : ''}
      </table>
      ${balance}
      ${invoiceNote}
      ${FOOTER}
    `,
  });

  if (req.order_id) {
    await recordOrderEmail({
      orderId: req.order_id,
      messageId: normalizeMessageId(resp?.messageId as string | undefined),
      recipient: req.customer_email,
      subject,
      kind: 'payment_receipt',
    });
  }
  return resp;
}

/** Email the customer the invoice (marked paid) for an order that just became paid. */
export async function sendPaidInvoiceEmail(orderId: string, opts: { triggeredBy?: Triggerer } = {}): Promise<boolean> {
  const { data: order } = await supabaseAdmin.from('co_orders').select('*').eq('id', orderId).single();
  if (!order?.customer_email) return false;

  const { bytes, filename } = await buildOrderInvoicePdf(order as Order);
  const invoiceNo = order.invoice_number || order.order_number;
  const subject = `Your Calgary Oaths invoice ${invoiceNo} - paid`;

  await supabaseAdmin.storage
    .from('orders')
    .upload(`invoices/${order.id}/${Date.now()}.pdf`, Buffer.from(bytes), { contentType: 'application/pdf', upsert: false })
    .catch((err: unknown) => console.error('Invoice storage upload failed', err));

  const resp = await sendEmail({
    to: order.customer_email,
    replyTo: REPLY_TO,
    subject,
    html: `
      <p>Hi ${escapeHtml(order.customer_name) || 'there'},</p>
      <p>Thank you for your payment. Your order is paid in full and your invoice is attached for your records.</p>
      <p>Order #: <strong>${escapeHtml(order.order_number)}</strong><br/>Invoice #: <strong>${escapeHtml(invoiceNo)}</strong><br/>Amount paid: <strong>${formatCents(order.amount_paid_cents ?? order.total_cents)}</strong></p>
      <p>If you have any questions, just reply to this email.</p>
      ${FOOTER}
    `,
    attachments: [{ name: filename, content: Buffer.from(bytes) }],
  });

  await recordOrderEmail({
    orderId,
    messageId: normalizeMessageId(resp?.messageId as string | undefined),
    recipient: order.customer_email,
    subject,
    kind: 'invoice_terms',
    attachmentNames: [filename],
    triggeredBy: opts.triggeredBy ?? null,
  });
  return true;
}

/** Short heads-up to the staff member who created the link. Best-effort. */
export async function notifyCreatorOfPayment(req: PaymentRequest, orderNumber?: string | null) {
  if (!req.created_by) return;
  const { data: profile } = await supabaseAdmin.from('co_profiles').select('email').eq('id', req.created_by).maybeSingle();
  if (!profile?.email) return;
  const amount = formatCents(req.amount_paid_cents ?? req.amount_cents);
  await sendEmail({
    to: profile.email,
    subject: `Payment received: ${amount} from ${req.customer_name || req.customer_email}`,
    html: `
      <p>${escapeHtml(req.customer_name || req.customer_email)} paid <strong>${amount}</strong> for "${escapeHtml(req.description)}".</p>
      <p>${orderNumber
        ? `It has been applied to order <strong>${escapeHtml(orderNumber)}</strong>.`
        : `It isn't attached to an order yet. Attach it from <strong>Payments</strong> in the portal, or from the order once you create it.`}</p>
    `,
  });
}
