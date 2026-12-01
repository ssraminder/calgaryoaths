import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-server';
import { verifyStaff } from '@/lib/orders/auth';
import { paymentSchema } from '@/lib/orders/schema';
import { summarizeOrderPayments } from '@/lib/payments/payment-requests';

export async function POST(req: NextRequest, ctx: { params: { id: string } }) {
  const staff = await verifyStaff(req);
  if (!staff) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json().catch(() => null);
  const parsed = paymentSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid payload', issues: parsed.error.issues }, { status: 400 });
  }

  const { id } = ctx.params;

  // Customer name, email, and phone are required before an order can be paid.
  const { data: order } = await supabaseAdmin
    .from('co_orders')
    .select('customer_name, customer_email, customer_phone')
    .eq('id', id)
    .single();
  if (!order) {
    return NextResponse.json({ error: 'Order not found' }, { status: 404 });
  }
  const missing: string[] = [];
  if (!order.customer_name?.trim()) missing.push('name');
  if (!order.customer_email?.trim() || !/\S+@\S+\.\S+/.test(order.customer_email)) missing.push('email');
  if (!order.customer_phone?.trim()) missing.push('phone');
  if (missing.length > 0) {
    return NextResponse.json(
      { error: `Customer ${missing.join(', ')} required before recording payment.` },
      { status: 400 }
    );
  }

  const now = new Date().toISOString();

  // Online (Stripe) payments already attached to the order count toward what's been paid.
  const { data: stripePayments } = await supabaseAdmin
    .from('co_payment_requests')
    .select('status, amount_paid_cents, amount_refunded_cents')
    .eq('order_id', id);
  const { stripePaidCents } = summarizeOrderPayments({
    totalCents: 0,
    manualPaidCents: 0,
    requests: stripePayments || [],
  });

  const { error } = await supabaseAdmin
    .from('co_orders')
    .update({
      payment_method: parsed.data.payment_method,
      payment_reference: parsed.data.payment_reference ?? null,
      manual_paid_cents: parsed.data.amount_paid_cents,
      amount_paid_cents: parsed.data.amount_paid_cents + stripePaidCents,
      paid_at: now,
      paid_recorded_by: staff.id,
      status: 'paid',
    })
    .eq('id', id);

  if (error) {
    console.error('Payment record error', error);
    return NextResponse.json({ error: 'Failed to record payment' }, { status: 500 });
  }

  return NextResponse.json({ ok: true, paid_at: now });
}
