// Staff: list and create Stripe payment links ("payment requests").
// A request can be tied to an order now, or created on its own and attached later.
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-server';
import { verifyStaff } from '@/lib/orders/auth';
import { logOrderEvent } from '@/lib/orders/audit';
import { createPaymentRequestSchema } from '@/lib/payments/schema';
import { DEFAULT_EXPIRY_DAYS, newPaymentToken, payPath, type PaymentRequest } from '@/lib/payments/payment-requests';
import { sendPaymentLinkEmail } from '@/lib/payments/emails';
import { formatCents } from '@/lib/orders/pricing';
import { siteUrl } from '@/lib/stripe';

export async function GET(req: NextRequest) {
  const staff = await verifyStaff(req, 'read');
  if (!staff) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const url = new URL(req.url);
  const status = url.searchParams.get('status');
  const orderId = url.searchParams.get('order_id');
  const unattached = url.searchParams.get('unattached') === '1';
  const q = (url.searchParams.get('q') || '').replace(/[,()*%]/g, ' ').trim();
  const limit = Math.min(parseInt(url.searchParams.get('limit') || '100', 10) || 100, 200);

  let query = supabaseAdmin
    .from('co_payment_requests')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (orderId) {
    query = query.eq('order_id', orderId);
  } else if (staff.role === 'vendor') {
    // Partners see the links they created; links on an order are visible from that order.
    query = query.eq('created_by', staff.id);
  }
  if (status) query = query.eq('status', status);
  if (unattached) query = query.is('order_id', null);
  if (q) query = query.or(`customer_email.ilike.%${q}%,customer_name.ilike.%${q}%,description.ilike.%${q}%`);

  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Attach order numbers for display.
  const rows = (data || []) as PaymentRequest[];
  const orderIds = Array.from(new Set(rows.map((r) => r.order_id).filter((v): v is string => Boolean(v))));
  let orderNumbers: Record<string, string> = {};
  if (orderIds.length > 0) {
    const { data: orders } = await supabaseAdmin.from('co_orders').select('id, order_number').in('id', orderIds);
    orderNumbers = Object.fromEntries((orders || []).map((o) => [o.id, o.order_number]));
  }

  const origin = siteUrl(url.origin);
  return NextResponse.json({
    requests: rows.map((r) => ({
      ...r,
      pay_url: `${origin}${payPath(r.token)}`,
      order_number: r.order_id ? orderNumbers[r.order_id] ?? null : null,
    })),
  });
}

export async function POST(req: NextRequest) {
  const staff = await verifyStaff(req);
  if (!staff) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json().catch(() => null);
  const parsed = createPaymentRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid payload', issues: parsed.error.issues }, { status: 400 });
  }
  const input = parsed.data;

  // When created from an order, default the customer and description from it.
  let order: { id: string; order_number: string; status: string; customer_name: string | null; customer_email: string | null; customer_phone: string | null } | null = null;
  if (input.order_id) {
    const { data } = await supabaseAdmin
      .from('co_orders')
      .select('id, order_number, status, customer_name, customer_email, customer_phone')
      .eq('id', input.order_id)
      .single();
    if (!data) return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    if (data.status === 'cancelled') return NextResponse.json({ error: 'Order is cancelled' }, { status: 400 });
    order = data;
  }

  const customer_email = input.customer_email || order?.customer_email || '';
  if (!/\S+@\S+\.\S+/.test(customer_email)) {
    return NextResponse.json({ error: 'Customer email is required to send a payment link' }, { status: 400 });
  }
  const description = input.description || (order ? `Calgary Oaths order ${order.order_number}` : '');
  if (!description) return NextResponse.json({ error: 'Add a description of what the payment is for' }, { status: 400 });

  const days = input.expires_in_days ?? DEFAULT_EXPIRY_DAYS;
  const now = new Date();

  const { data: created, error } = await supabaseAdmin
    .from('co_payment_requests')
    .insert({
      token: newPaymentToken(),
      order_id: order?.id ?? null,
      amount_cents: input.amount_cents,
      description,
      customer_name: input.customer_name || order?.customer_name || null,
      customer_email,
      customer_phone: input.customer_phone || order?.customer_phone || null,
      status: 'open',
      currency: 'cad',
      amount_refunded_cents: 0,
      send_count: 0,
      sent_at: null,
      expires_at: new Date(now.getTime() + days * 86_400_000).toISOString(),
      created_by: staff.id,
      created_by_name: staff.fullName || staff.email || null,
      attached_at: order ? now.toISOString() : null,
      attached_by: order ? staff.id : null,
    })
    .select('*')
    .single();
  if (error || !created) {
    console.error('Payment request create error', error);
    return NextResponse.json({ error: 'Failed to create payment link' }, { status: 500 });
  }
  let request = created as PaymentRequest;

  const origin = new URL(req.url).origin;
  let emailError: string | null = null;
  if (input.send !== false) {
    try {
      await sendPaymentLinkEmail(request, { origin, triggeredBy: { id: staff.id, fullName: staff.fullName, email: staff.email } });
      const { data: updated } = await supabaseAdmin
        .from('co_payment_requests')
        .update({ sent_at: new Date().toISOString(), send_count: 1 })
        .eq('id', request.id)
        .select('*')
        .single();
      if (updated) request = updated as PaymentRequest;
    } catch (err) {
      console.error('Payment link email failed', err);
      emailError = 'The link was created but the email failed to send. Copy the link and send it another way, or try Resend.';
    }
  }

  if (order) {
    await logOrderEvent({
      orderId: order.id,
      actor: { id: staff.id, email: staff.email, fullName: staff.fullName, role: staff.role },
      eventType: 'payment_link_created',
      summary: `Payment link for ${formatCents(request.amount_cents)} created${request.sent_at ? ` and sent to ${request.customer_email}` : ''}`,
      changes: { payment_request_id: request.id },
    });
  }

  return NextResponse.json({
    request: { ...request, pay_url: `${siteUrl(origin)}${payPath(request.token)}` },
    emailError,
  });
}
