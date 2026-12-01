// Staff: attach a payment link (paid, or still open) to an order. Used when the
// customer paid before the order existed — e.g. apostille fees collected up front.
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-server';
import { loadRequestForStaff } from '@/lib/payments/staff-access';
import { attachPaymentRequestSchema } from '@/lib/payments/schema';
import { recomputeOrderPayments } from '@/lib/payments/payment-requests';
import { sendPaidInvoiceEmail } from '@/lib/payments/emails';
import { logOrderEvent } from '@/lib/orders/audit';
import { formatCents } from '@/lib/orders/pricing';

export async function POST(req: NextRequest, ctx: { params: { id: string } }) {
  const loaded = await loadRequestForStaff(req, ctx.params.id);
  if ('response' in loaded) return loaded.response;
  const { staff, request } = loaded;

  const parsed = attachPaymentRequestSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Choose an order' }, { status: 400 });
  const { order_id } = parsed.data;

  if (request.order_id) {
    return NextResponse.json({ error: 'This payment is already attached to an order' }, { status: 400 });
  }
  if (request.status !== 'paid' && request.status !== 'open') {
    return NextResponse.json({ error: `A ${request.status} payment link can't be attached` }, { status: 400 });
  }

  const { data: order } = await supabaseAdmin
    .from('co_orders')
    .select('id, order_number, status, customer_name, customer_email, customer_phone')
    .eq('id', order_id)
    .single();
  if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 });
  if (order.status === 'cancelled') return NextResponse.json({ error: 'Order is cancelled' }, { status: 400 });

  // Conditional on still being unattached, so two staff can't attach it twice.
  const { data: updated } = await supabaseAdmin
    .from('co_payment_requests')
    .update({ order_id, attached_at: new Date().toISOString(), attached_by: staff.id })
    .eq('id', request.id)
    .is('order_id', null)
    .select('id');
  if (!updated || updated.length === 0) {
    return NextResponse.json({ error: 'This payment was just attached elsewhere. Refresh and check.' }, { status: 409 });
  }

  // Fill in customer contact on the order if it's still blank.
  const fill: Record<string, string> = {};
  if (!order.customer_name && request.customer_name) fill.customer_name = request.customer_name;
  if (!order.customer_email && request.customer_email) fill.customer_email = request.customer_email;
  if (!order.customer_phone && request.customer_phone) fill.customer_phone = request.customer_phone;
  if (Object.keys(fill).length > 0) await supabaseAdmin.from('co_orders').update(fill).eq('id', order_id);

  const actor = { id: staff.id, email: staff.email, fullName: staff.fullName, role: staff.role };
  await logOrderEvent({
    orderId: order_id,
    actor,
    eventType: 'payment_attached',
    summary: request.status === 'paid'
      ? `Online payment of ${formatCents(request.amount_paid_cents ?? request.amount_cents)} attached`
      : `Unpaid payment link for ${formatCents(request.amount_cents)} attached`,
    changes: { payment_request_id: request.id },
  });

  const result = await recomputeOrderPayments(order_id);
  let invoiceSent = false;
  if (result?.becamePaid) {
    try {
      invoiceSent = await sendPaidInvoiceEmail(order_id, { triggeredBy: { id: staff.id, fullName: staff.fullName, email: staff.email } });
    } catch (err) {
      console.error('Paid invoice email failed after attach', err);
    }
  }

  return NextResponse.json({
    ok: true,
    order_status: result?.status ?? order.status,
    paid_cents: result?.summary.paidCents ?? null,
    balance_cents: result?.summary.balanceCents ?? null,
    invoice_sent: invoiceSent,
  });
}
