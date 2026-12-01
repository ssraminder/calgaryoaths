// Stripe webhook handling for payment links (co_payment_requests).
// Called from app/api/stripe/webhook alongside the booking handlers.
import type Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase-server';
import { sendEmail } from '@/lib/email';
import { logOrderEvent } from '@/lib/orders/audit';
import { formatCents } from '@/lib/orders/pricing';
import { recomputeOrderPayments, type PaymentRequest } from './payment-requests';
import { notifyCreatorOfPayment, sendPaidInvoiceEmail, sendPaymentReceiptEmail } from './emails';

const SYSTEM_ACTOR = { id: null, fullName: 'Stripe', role: 'system' };

function paymentIntentId(pi: string | Stripe.PaymentIntent | null): string | null {
  if (!pi) return null;
  return typeof pi === 'string' ? pi : pi.id;
}

/**
 * checkout.session.completed for a payment link. Idempotent: Stripe may deliver
 * the same event more than once.
 */
export async function handlePaymentRequestCheckoutCompleted(session: Stripe.Checkout.Session): Promise<void> {
  const requestId = session.metadata?.paymentRequestId;
  if (!requestId) return;
  if (session.payment_status !== 'paid') {
    console.warn('Payment link session completed without payment', session.id, session.payment_status);
    return;
  }

  const piId = paymentIntentId(session.payment_intent);
  const paidAt = new Date().toISOString();

  // Only an open (or cancelled-at-the-last-second) request can move to paid.
  const { data: updatedRows, error } = await supabaseAdmin
    .from('co_payment_requests')
    .update({
      status: 'paid',
      stripe_checkout_session_id: session.id,
      stripe_payment_intent_id: piId,
      amount_paid_cents: session.amount_total ?? null,
      paid_at: paidAt,
    })
    .eq('id', requestId)
    .in('status', ['open', 'cancelled'])
    .select('*');
  if (error) {
    console.error('Payment request paid update failed', requestId, error);
    throw new Error('payment request update failed'); // let Stripe retry
  }

  if (!updatedRows || updatedRows.length === 0) {
    const { data: existing } = await supabaseAdmin
      .from('co_payment_requests')
      .select('id, status, stripe_payment_intent_id, description, customer_email')
      .eq('id', requestId)
      .maybeSingle();
    if (existing && existing.stripe_payment_intent_id && existing.stripe_payment_intent_id !== piId) {
      // The customer somehow paid twice (two checkout tabs). Flag it for a refund.
      await sendEmail({
        to: 'info@calgaryoaths.com',
        subject: `[Admin] Duplicate payment on a payment link - refund needed`,
        html: `<p>A second payment was received for payment link "${existing.description}" (${existing.customer_email}).</p>
               <p>Kept: <code>${existing.stripe_payment_intent_id}</code><br/>Duplicate: <code>${piId}</code></p>
               <p>Refund the duplicate in the Stripe dashboard.</p>`,
      }).catch((e) => console.error('Duplicate payment alert failed', e));
    }
    return; // already processed
  }

  const request = updatedRows[0] as PaymentRequest;

  let orderNumber: string | null = null;
  let balanceCents = 0;
  let invoiceSent = false;
  if (request.order_id) {
    const { data: order } = await supabaseAdmin.from('co_orders').select('order_number').eq('id', request.order_id).maybeSingle();
    orderNumber = order?.order_number ?? null;

    await logOrderEvent({
      orderId: request.order_id,
      actor: SYSTEM_ACTOR,
      eventType: 'payment_received',
      summary: `Online payment of ${formatCents(request.amount_paid_cents ?? request.amount_cents)} received`,
      changes: { payment_request_id: request.id, stripe_payment_intent_id: piId },
    });

    const result = await recomputeOrderPayments(request.order_id);
    balanceCents = result?.summary.balanceCents ?? 0;
    if (result?.becamePaid) {
      try {
        invoiceSent = await sendPaidInvoiceEmail(request.order_id);
      } catch (err) {
        console.error('Paid invoice email failed', err);
      }
    }
  }

  // The invoice email doubles as the receipt; otherwise send a plain receipt.
  if (!invoiceSent) {
    await sendPaymentReceiptEmail(request, { orderNumber, balanceCents }).catch((err) =>
      console.error('Payment receipt email failed', err),
    );
  }
  await notifyCreatorOfPayment(request, orderNumber).catch((err) => console.error('Creator notify failed', err));
}

/** charge.refunded for a payment link's PaymentIntent. Returns true if it matched one. */
export async function handlePaymentRequestRefund(charge: Stripe.Charge): Promise<boolean> {
  const piId = paymentIntentId(charge.payment_intent);
  if (!piId) return false;

  const { data } = await supabaseAdmin
    .from('co_payment_requests')
    .select('*')
    .eq('stripe_payment_intent_id', piId)
    .maybeSingle();
  if (!data) return false;
  const request = data as PaymentRequest;

  const fullRefund = charge.amount_refunded >= charge.amount;
  await supabaseAdmin
    .from('co_payment_requests')
    .update({
      amount_refunded_cents: charge.amount_refunded,
      status: fullRefund ? 'refunded' : 'paid',
    })
    .eq('id', request.id);

  if (request.order_id) {
    await logOrderEvent({
      orderId: request.order_id,
      actor: SYSTEM_ACTOR,
      eventType: 'payment_refunded',
      summary: `${fullRefund ? 'Full' : 'Partial'} refund of ${formatCents(charge.amount_refunded)} on an online payment`,
      changes: { payment_request_id: request.id, stripe_payment_intent_id: piId },
    });
    await recomputeOrderPayments(request.order_id, { revert: true });
  }

  await sendEmail({
    to: 'info@calgaryoaths.com',
    subject: `[Admin] ${fullRefund ? 'Full' : 'Partial'} refund on payment link - ${request.customer_name || request.customer_email}`,
    html: `<p>${formatCents(charge.amount_refunded)} of ${formatCents(charge.amount)} refunded for "${request.description}" (${request.customer_email}).</p>
           <p>Stripe PI: <code>${piId}</code></p>`,
  }).catch((e) => console.error('Refund admin email failed', e));

  return true;
}
