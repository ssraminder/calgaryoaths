// Public: start a Stripe Checkout for a payment link. Each click makes a fresh
// session (sessions expire after 24h, the emailed link must keep working).
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-server';
import { getStripe, siteUrl } from '@/lib/stripe';
import { isExpired, payPath, type PaymentRequest } from '@/lib/payments/payment-requests';

export async function POST(req: NextRequest, ctx: { params: { token: string } }) {
  const { data } = await supabaseAdmin
    .from('co_payment_requests')
    .select('*')
    .eq('token', ctx.params.token)
    .maybeSingle();
  const request = data as PaymentRequest | null;
  if (!request) return NextResponse.json({ error: 'Payment link not found' }, { status: 404 });
  if (request.status === 'paid' || request.status === 'refunded') {
    return NextResponse.json({ error: 'This payment has already been made.' }, { status: 409 });
  }
  if (request.status === 'cancelled' || isExpired(request)) {
    return NextResponse.json({ error: 'This payment link is no longer active.' }, { status: 410 });
  }

  const stripe = getStripe();

  // Only one checkout page should be payable at a time: close the previous one.
  if (request.stripe_checkout_session_id) {
    try {
      const prev = await stripe.checkout.sessions.retrieve(request.stripe_checkout_session_id);
      if (prev.status === 'complete') {
        return NextResponse.json({ error: 'This payment is being processed. Refresh in a moment.' }, { status: 409 });
      }
      if (prev.status === 'open') await stripe.checkout.sessions.expire(prev.id);
    } catch (err) {
      console.error('Previous checkout session check failed', err);
    }
  }

  const base = siteUrl(new URL(req.url).origin);
  const backUrl = `${base}${payPath(request.token)}`;

  let session;
  try {
    session = await stripe.checkout.sessions.create({
      mode: 'payment',
      customer_email: request.customer_email,
      client_reference_id: request.id,
      line_items: [
        {
          price_data: {
            currency: request.currency || 'cad',
            unit_amount: request.amount_cents,
            product_data: { name: request.description.slice(0, 250) },
          },
          quantity: 1,
        },
      ],
      metadata: { paymentRequestId: request.id },
      payment_intent_data: {
        description: `Calgary Oaths - ${request.description}`.slice(0, 350),
        metadata: { paymentRequestId: request.id, ...(request.order_id ? { orderId: request.order_id } : {}) },
      },
      success_url: `${backUrl}?paid=1`,
      cancel_url: backUrl,
    });
  } catch (err) {
    console.error('Payment link checkout create failed', err);
    return NextResponse.json({ error: 'Could not start the payment. Please try again.' }, { status: 502 });
  }

  await supabaseAdmin
    .from('co_payment_requests')
    .update({ stripe_checkout_session_id: session.id })
    .eq('id', request.id);

  return NextResponse.json({ url: session.url });
}
