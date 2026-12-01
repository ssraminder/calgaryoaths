import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-server';
import { verifyStaff } from '@/lib/orders/auth';
import { paymentSchema } from '@/lib/orders/schema';
import { recomputeOrderPayments } from '@/lib/payments/payment-requests';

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
    .select('customer_name, customer_email, customer_phone, total_cents, manual_paid_cents, payment_reference')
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

  const { error } = await supabaseAdmin
    .from('co_orders')
    .update({
      payment_method: parsed.data.payment_method,
      // Each recorded payment adds to earlier ones (a partially paid order can be paid in instalments).
      payment_reference: [order.manual_paid_cents ? order.payment_reference : null, parsed.data.payment_reference]
        .filter(Boolean).join('; ') || null,
      manual_paid_cents: (order.manual_paid_cents ?? 0) + parsed.data.amount_paid_cents,
      paid_recorded_by: staff.id,
      // A $0 order (e.g. fully discounted) has nothing to cover, so recording it settles it.
      ...(order.total_cents <= 0 ? { status: 'paid', paid_at: new Date().toISOString() } : {}),
    })
    .eq('id', id);

  if (error) {
    console.error('Payment record error', error);
    return NextResponse.json({ error: 'Failed to record payment' }, { status: 500 });
  }

  // Status follows the money: paid in full → paid, less → partially paid.
  const result = await recomputeOrderPayments(id);
  if (!result) return NextResponse.json({ error: 'Failed to update payment status' }, { status: 500 });

  return NextResponse.json({
    ok: true,
    status: result.status,
    paid_cents: result.summary.paidCents,
    balance_cents: result.summary.balanceCents,
  });
}
