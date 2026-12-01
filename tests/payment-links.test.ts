/**
 * Stripe payment links: creating/sending links, partner scoping, checkout,
 * webhook settlement (order-linked and standalone), attaching prepaid payments
 * to orders, settling prepaid orders, refunds, and manual + online totals.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type Stripe from 'stripe';
import { FakeSupabase } from './helpers/fake-supabase';

type Staff = { id: string; email: string; fullName: string; role: string };

const h = vi.hoisted(() => ({
  db: null as unknown as import('./helpers/fake-supabase').FakeSupabase,
  emails: [] as { to: string | string[]; subject: string; html: string; attachments?: { name: string }[] }[],
  staff: null as null | { id: string; email: string; fullName: string; role: string },
  stripeCalls: { created: [] as any[], expired: [] as string[] },
  prevSessionStatus: 'open' as string,
}));

vi.mock('@/lib/supabase-server', () => ({
  supabaseAdmin: {
    from: (t: string) => h.db.from(t),
    storage: { from: () => ({ upload: async () => ({ data: null, error: null }) }) },
  },
}));
vi.mock('@/lib/email', () => ({
  sendEmail: async (opts: any) => { h.emails.push(opts); return { messageId: `<m${h.emails.length}@test>` }; },
}));
vi.mock('@/lib/orders/auth', () => ({ verifyStaff: async () => h.staff }));
vi.mock('@/lib/orders/invoice-data', () => ({
  buildOrderInvoicePdf: async (order: any) => ({ bytes: new Uint8Array([1, 2, 3]), filename: `invoice-${order.invoice_number || order.order_number}.pdf` }),
}));
vi.mock('@/lib/stripe', () => ({
  siteUrl: () => 'https://calgaryoaths.test',
  getStripe: () => ({
    checkout: {
      sessions: {
        create: async (params: any) => {
          h.stripeCalls.created.push(params);
          const id = `cs_test_${h.stripeCalls.created.length}`;
          return { id, url: `https://checkout.stripe.test/${id}` };
        },
        retrieve: async (id: string) => ({ id, status: h.prevSessionStatus }),
        expire: async (id: string) => { h.stripeCalls.expired.push(id); return { id }; },
      },
    },
  }),
}));

import {
  summarizeOrderPayments,
  nextOrderStatus,
  netPaidCents,
} from '@/lib/payments/payment-requests';
import { handlePaymentRequestCheckoutCompleted, handlePaymentRequestRefund } from '@/lib/payments/webhook';
import { GET as listGET, POST as createPOST } from '@/app/api/payment-requests/route';
import { POST as sendPOST } from '@/app/api/payment-requests/[id]/send/route';
import { POST as cancelPOST } from '@/app/api/payment-requests/[id]/cancel/route';
import { POST as attachPOST } from '@/app/api/payment-requests/[id]/attach/route';
import { POST as handoffPOST } from '@/app/api/orders/[id]/handoff/route';
import { POST as checkoutPOST } from '@/app/api/pay/[token]/checkout/route';
import { POST as manualPaymentPOST } from '@/app/api/orders/[id]/payment/route';

const ADMIN: Staff = { id: 'admin-1', email: 'admin@co.test', fullName: 'Ada Admin', role: 'admin' };
const PARTNER_A: Staff = { id: 'vendor-a', email: 'a@partner.test', fullName: 'Partner A', role: 'vendor' };
const PARTNER_B: Staff = { id: 'vendor-b', email: 'b@partner.test', fullName: 'Partner B', role: 'vendor' };

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const ORDER2_ID = '22222222-2222-4222-8222-222222222222';

function req(url: string, body?: unknown) {
  return new NextRequest(`https://calgaryoaths.test${url}`, {
    method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  });
}
function post(url: string, body: unknown = {}) { return req(url, body); }

function order(overrides: Record<string, unknown> = {}) {
  return {
    id: ORDER_ID,
    order_number: 'APO-2026-0042',
    order_type: 'apostille',
    status: 'awaiting_payment',
    total_cents: 10000,
    manual_paid_cents: 0,
    amount_paid_cents: null,
    payment_method: null,
    payment_reference: null,
    paid_at: null,
    invoice_number: null,
    invoice_generated_at: null,
    customer_name: 'Pat Customer',
    customer_email: 'pat@example.com',
    customer_phone: '403-555-0100',
    ...overrides,
  };
}

function paymentRequest(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pr-1',
    token: 'tok-1',
    order_id: null,
    amount_cents: 10000,
    currency: 'cad',
    description: 'Apostille fees',
    customer_name: 'Pat Customer',
    customer_email: 'pat@example.com',
    customer_phone: null,
    status: 'open',
    expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    stripe_checkout_session_id: null,
    stripe_payment_intent_id: null,
    paid_at: null,
    amount_paid_cents: null,
    amount_refunded_cents: 0,
    created_by: ADMIN.id,
    created_by_name: ADMIN.fullName,
    sent_at: null,
    send_count: 0,
    attached_at: null,
    attached_by: null,
    cancelled_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

function session(requestId: string, amount: number, pi = 'pi_1'): Stripe.Checkout.Session {
  return {
    id: 'cs_paid',
    metadata: { paymentRequestId: requestId },
    payment_status: 'paid',
    payment_intent: pi,
    amount_total: amount,
  } as unknown as Stripe.Checkout.Session;
}

const orderRow = (id = ORDER_ID) => h.db.tables.co_orders.find((o) => o.id === id)!;
const prRow = (id = 'pr-1') => h.db.tables.co_payment_requests.find((r) => r.id === id)!;
const subjects = () => h.emails.map((e) => e.subject);

beforeEach(() => {
  h.db = new FakeSupabase();
  h.db.tables.co_orders = [];
  h.db.tables.co_payment_requests = [];
  h.db.tables.co_profiles = [
    { id: ADMIN.id, email: ADMIN.email },
    { id: PARTNER_A.id, email: PARTNER_A.email },
  ];
  h.emails = [];
  h.staff = ADMIN;
  h.stripeCalls = { created: [], expired: [] };
  h.prevSessionStatus = 'open';
});

describe('payment math', () => {
  it('counts only paid money, net of refunds', () => {
    expect(netPaidCents({ status: 'open', amount_paid_cents: null, amount_refunded_cents: 0 })).toBe(0);
    expect(netPaidCents({ status: 'paid', amount_paid_cents: 5000, amount_refunded_cents: 1000 })).toBe(4000);
    expect(netPaidCents({ status: 'refunded', amount_paid_cents: 5000, amount_refunded_cents: 5000 })).toBe(0);
    expect(netPaidCents({ status: 'cancelled', amount_paid_cents: null, amount_refunded_cents: 0 })).toBe(0);
  });

  it('adds manual and online payments and never reports a negative balance', () => {
    const s = summarizeOrderPayments({
      totalCents: 10000,
      manualPaidCents: 3000,
      requests: [
        { status: 'paid', amount_paid_cents: 5000, amount_refunded_cents: 0 },
        { status: 'paid', amount_paid_cents: 4000, amount_refunded_cents: 0 },
      ],
    });
    expect(s).toEqual({ manualPaidCents: 3000, stripePaidCents: 9000, paidCents: 12000, balanceCents: 0 });
  });

  it('status follows the money at any stage', () => {
    // Fully paid → paid, whatever stage the order is at
    for (const status of ['draft', 'awaiting_customer', 'customer_completed', 'awaiting_payment', 'partially_paid'] as const) {
      expect(nextOrderStatus({ status, totalCents: 100, paidCents: 100 })).toBe('paid');
      expect(nextOrderStatus({ status, totalCents: 100, paidCents: 40 })).toBe('partially_paid');
    }
    expect(nextOrderStatus({ status: 'awaiting_payment', totalCents: 100, paidCents: 150 })).toBe('paid');
    // Total went up after being paid → partially paid
    expect(nextOrderStatus({ status: 'paid', totalCents: 150, paidCents: 100 })).toBe('partially_paid');
    // Nothing paid: workflow statuses are left alone; payment statuses fall back to awaiting payment
    expect(nextOrderStatus({ status: 'draft', totalCents: 100, paidCents: 0 })).toBe('draft');
    expect(nextOrderStatus({ status: 'customer_completed', totalCents: 100, paidCents: 0 })).toBe('customer_completed');
    expect(nextOrderStatus({ status: 'paid', totalCents: 100, paidCents: 0 })).toBe('awaiting_payment');
    expect(nextOrderStatus({ status: 'partially_paid', totalCents: 100, paidCents: 0 })).toBe('awaiting_payment');
    // No items yet (total 0): can't judge, leave it
    expect(nextOrderStatus({ status: 'draft', totalCents: 0, paidCents: 100 })).toBe('draft');
    // Completed and cancelled orders are never changed
    expect(nextOrderStatus({ status: 'completed', totalCents: 100, paidCents: 0 })).toBe('completed');
    expect(nextOrderStatus({ status: 'cancelled', totalCents: 100, paidCents: 100 })).toBe('cancelled');
  });
});

describe('creating and managing links', () => {
  it('creates a link from an order, defaulting customer and description, and emails it', async () => {
    h.db.tables.co_orders.push(order());
    const res = await createPOST(post('/api/payment-requests', { amount_cents: 10000, order_id: ORDER_ID }));
    expect(res.status).toBe(200);
    const { request, emailError } = await res.json();

    expect(emailError).toBeNull();
    expect(request).toMatchObject({
      order_id: ORDER_ID,
      amount_cents: 10000,
      customer_email: 'pat@example.com',
      customer_name: 'Pat Customer',
      description: 'Calgary Oaths order APO-2026-0042',
      status: 'open',
      send_count: 1,
      created_by: ADMIN.id,
    });
    expect(request.pay_url).toBe(`https://calgaryoaths.test/pay/${request.token}`);
    expect(request.token.length).toBeGreaterThanOrEqual(32);

    expect(h.emails).toHaveLength(1);
    expect(h.emails[0].to).toBe('pat@example.com');
    expect(h.emails[0].html).toContain(`/pay/${request.token}`);
    expect(h.db.tables.co_order_emails[0]).toMatchObject({ order_id: ORDER_ID, kind: 'payment_link' });
    expect(h.db.tables.co_order_events[0]).toMatchObject({ order_id: ORDER_ID, event_type: 'payment_link_created' });
  });

  it('creates a standalone link without emailing when asked', async () => {
    const res = await createPOST(post('/api/payment-requests', {
      amount_cents: 25000, description: 'Apostille - 2 documents', customer_email: 'new@example.com', send: false,
    }));
    expect(res.status).toBe(200);
    const { request } = await res.json();
    expect(request).toMatchObject({ order_id: null, sent_at: null, send_count: 0 });
    expect(h.emails).toHaveLength(0);
  });

  it('rejects bad input', async () => {
    expect((await createPOST(post('/api/payment-requests', { amount_cents: 10, description: 'x', customer_email: 'a@b.co' }))).status).toBe(400);
    expect((await createPOST(post('/api/payment-requests', { amount_cents: 1000, customer_email: 'a@b.co' }))).status).toBe(400); // no description
    expect((await createPOST(post('/api/payment-requests', { amount_cents: 1000, description: 'x' }))).status).toBe(400); // no email
    h.db.tables.co_orders.push(order({ status: 'cancelled' }));
    expect((await createPOST(post('/api/payment-requests', { amount_cents: 1000, order_id: ORDER_ID }))).status).toBe(400);
    h.staff = null;
    expect((await createPOST(post('/api/payment-requests', { amount_cents: 1000, description: 'x', customer_email: 'a@b.co' }))).status).toBe(401);
  });

  it('partners see only their own links on the Payments list; admins see all', async () => {
    h.db.tables.co_payment_requests.push(
      paymentRequest({ id: 'pr-a', token: 't-a', created_by: PARTNER_A.id }),
      paymentRequest({ id: 'pr-b', token: 't-b', created_by: PARTNER_B.id }),
    );
    h.staff = PARTNER_A;
    let rows = (await (await listGET(req('/api/payment-requests'))).json()).requests;
    expect(rows.map((r: any) => r.id)).toEqual(['pr-a']);

    h.staff = ADMIN;
    rows = (await (await listGET(req('/api/payment-requests'))).json()).requests;
    expect(rows.map((r: any) => r.id).sort()).toEqual(['pr-a', 'pr-b']);

    // A partner can't act on another partner's standalone link.
    h.staff = PARTNER_A;
    expect((await sendPOST(post('/api/payment-requests/pr-b/send'), { params: { id: 'pr-b' } })).status).toBe(404);
  });

  it('resends open links but not paid or expired ones', async () => {
    h.db.tables.co_payment_requests.push(
      paymentRequest({ id: 'pr-1', send_count: 1 }),
      paymentRequest({ id: 'pr-2', token: 't2', status: 'paid' }),
      paymentRequest({ id: 'pr-3', token: 't3', expires_at: new Date(Date.now() - 1000).toISOString() }),
    );
    expect((await sendPOST(post('/api/payment-requests/pr-1/send'), { params: { id: 'pr-1' } })).status).toBe(200);
    expect(prRow('pr-1').send_count).toBe(2);
    expect((await sendPOST(post('/api/payment-requests/pr-2/send'), { params: { id: 'pr-2' } })).status).toBe(400);
    expect((await sendPOST(post('/api/payment-requests/pr-3/send'), { params: { id: 'pr-3' } })).status).toBe(400);
  });

  it('cancels an open link and closes its Stripe checkout', async () => {
    h.db.tables.co_payment_requests.push(paymentRequest({ stripe_checkout_session_id: 'cs_open' }));
    const res = await cancelPOST(post('/api/payment-requests/pr-1/cancel'), { params: { id: 'pr-1' } });
    expect(res.status).toBe(200);
    expect(prRow().status).toBe('cancelled');
    expect(h.stripeCalls.expired).toEqual(['cs_open']);
    // Can't cancel twice.
    expect((await cancelPOST(post('/api/payment-requests/pr-1/cancel'), { params: { id: 'pr-1' } })).status).toBe(400);
  });
});

describe('customer checkout', () => {
  it('creates a fresh Stripe session for the exact amount and closes the previous one', async () => {
    h.db.tables.co_payment_requests.push(paymentRequest({ stripe_checkout_session_id: 'cs_old' }));
    const res = await checkoutPOST(post('/api/pay/tok-1/checkout'), { params: { token: 'tok-1' } });
    expect(res.status).toBe(200);
    expect((await res.json()).url).toContain('checkout.stripe.test');

    expect(h.stripeCalls.expired).toEqual(['cs_old']);
    const params = h.stripeCalls.created[0];
    expect(params.mode).toBe('payment');
    expect(params.customer_email).toBe('pat@example.com');
    expect(params.line_items[0].price_data).toMatchObject({ currency: 'cad', unit_amount: 10000 });
    expect(params.metadata).toEqual({ paymentRequestId: 'pr-1' });
    expect(params.payment_intent_data.metadata.paymentRequestId).toBe('pr-1');
    expect(params.success_url).toBe('https://calgaryoaths.test/pay/tok-1?paid=1');
    expect(prRow().stripe_checkout_session_id).toBe('cs_test_1');
  });

  it('refuses paid, cancelled, expired and unknown links', async () => {
    h.db.tables.co_payment_requests.push(
      paymentRequest({ id: 'p', token: 'paid', status: 'paid' }),
      paymentRequest({ id: 'c', token: 'cancelled', status: 'cancelled' }),
      paymentRequest({ id: 'e', token: 'expired', expires_at: new Date(Date.now() - 1000).toISOString() }),
    );
    expect((await checkoutPOST(post('/api/pay/paid/checkout'), { params: { token: 'paid' } })).status).toBe(409);
    expect((await checkoutPOST(post('/api/pay/cancelled/checkout'), { params: { token: 'cancelled' } })).status).toBe(410);
    expect((await checkoutPOST(post('/api/pay/expired/checkout'), { params: { token: 'expired' } })).status).toBe(410);
    expect((await checkoutPOST(post('/api/pay/nope/checkout'), { params: { token: 'nope' } })).status).toBe(404);
    expect(h.stripeCalls.created).toHaveLength(0);
  });

  it('does not start a second checkout while a completed one is being confirmed', async () => {
    h.prevSessionStatus = 'complete';
    h.db.tables.co_payment_requests.push(paymentRequest({ stripe_checkout_session_id: 'cs_done' }));
    expect((await checkoutPOST(post('/api/pay/tok-1/checkout'), { params: { token: 'tok-1' } })).status).toBe(409);
    expect(h.stripeCalls.created).toHaveLength(0);
  });
});

describe('webhook: paid links', () => {
  it('pays an order in full: marks it paid, issues the invoice and emails it (once)', async () => {
    h.db.tables.co_orders.push(order());
    h.db.tables.co_payment_requests.push(paymentRequest({ order_id: ORDER_ID }));

    await handlePaymentRequestCheckoutCompleted(session('pr-1', 10000, 'pi_full'));

    expect(prRow()).toMatchObject({ status: 'paid', amount_paid_cents: 10000, stripe_payment_intent_id: 'pi_full' });
    expect(orderRow()).toMatchObject({
      status: 'paid',
      amount_paid_cents: 10000,
      payment_method: 'stripe',
      payment_reference: 'pi_full',
      invoice_number: 'APO-2026-0042',
    });
    expect(orderRow().paid_at).toBeTruthy();
    expect(orderRow().invoice_generated_at).toBeTruthy();

    const toCustomer = h.emails.filter((e) => e.to === 'pat@example.com');
    expect(toCustomer).toHaveLength(1); // the invoice doubles as the receipt
    expect(toCustomer[0].subject).toContain('invoice APO-2026-0042 - paid');
    expect(toCustomer[0].attachments?.[0].name).toBe('invoice-APO-2026-0042.pdf');
    expect(h.emails.some((e) => e.to === ADMIN.email)).toBe(true); // creator heads-up
    expect(h.db.tables.co_order_events.some((e) => e.event_type === 'payment_received' && e.actor_id === null)).toBe(true);

    // Stripe redelivers the event: nothing changes, no more emails.
    const sent = h.emails.length;
    await handlePaymentRequestCheckoutCompleted(session('pr-1', 10000, 'pi_full'));
    expect(h.emails).toHaveLength(sent);
  });

  it('a partial payment makes the order partially paid and sends a receipt with the balance', async () => {
    h.db.tables.co_orders.push(order({ total_cents: 20000 }));
    h.db.tables.co_payment_requests.push(paymentRequest({ order_id: ORDER_ID, amount_cents: 5000 }));

    await handlePaymentRequestCheckoutCompleted(session('pr-1', 5000));

    expect(orderRow()).toMatchObject({ status: 'partially_paid', amount_paid_cents: 5000, invoice_number: null });
    const receipt = h.emails.find((e) => e.to === 'pat@example.com')!;
    expect(receipt.subject).toContain('Payment received');
    expect(receipt.html).toContain('$150.00'); // remaining balance
  });

  it('ignores sessions that are not paid yet', async () => {
    h.db.tables.co_payment_requests.push(paymentRequest());
    await handlePaymentRequestCheckoutCompleted({ ...session('pr-1', 10000), payment_status: 'unpaid' } as any);
    expect(prRow().status).toBe('open');
    expect(h.emails).toHaveLength(0);
  });

  it('records a payment that lands just after the link was cancelled', async () => {
    h.db.tables.co_payment_requests.push(paymentRequest({ status: 'cancelled' }));
    await handlePaymentRequestCheckoutCompleted(session('pr-1', 10000));
    expect(prRow().status).toBe('paid');
  });

  it('flags a duplicate payment for refund', async () => {
    h.db.tables.co_payment_requests.push(paymentRequest({ status: 'paid', stripe_payment_intent_id: 'pi_first', amount_paid_cents: 10000 }));
    await handlePaymentRequestCheckoutCompleted(session('pr-1', 10000, 'pi_second'));
    expect(prRow().stripe_payment_intent_id).toBe('pi_first');
    expect(subjects().some((s) => s.includes('Duplicate payment'))).toBe(true);
  });
});

describe('paying before the order exists', () => {
  it('standalone payment gets a receipt, then attaching it pays the order and emails the invoice', async () => {
    h.db.tables.co_payment_requests.push(paymentRequest());
    await handlePaymentRequestCheckoutCompleted(session('pr-1', 10000, 'pi_pre'));

    const receipt = h.emails.find((e) => e.to === 'pat@example.com')!;
    expect(receipt.subject).toContain('Payment received');
    expect(receipt.html).toContain('invoice once your order is set up');
    expect(h.emails.find((e) => e.to === ADMIN.email)!.html).toContain("isn't attached to an order yet");

    h.db.tables.co_orders.push(order({ status: 'customer_completed', customer_name: null, customer_email: null, customer_phone: null }));
    h.emails = [];
    const res = await attachPOST(post('/api/payment-requests/pr-1/attach', { order_id: ORDER_ID }), { params: { id: 'pr-1' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ order_status: 'paid', balance_cents: 0, invoice_sent: true });

    expect(prRow()).toMatchObject({ order_id: ORDER_ID, attached_by: ADMIN.id });
    // Blank contact details on the order were filled from the payment.
    expect(orderRow()).toMatchObject({ status: 'paid', customer_email: 'pat@example.com', customer_name: 'Pat Customer', payment_method: 'stripe' });
    expect(h.emails.map((e) => e.subject)).toEqual(['Your Calgary Oaths invoice APO-2026-0042 - paid']);

    // Can't attach it again, to this or another order.
    h.db.tables.co_orders.push(order({ id: ORDER2_ID, order_number: 'APO-2026-0043' }));
    expect((await attachPOST(post('/api/payment-requests/pr-1/attach', { order_id: ORDER2_ID }), { params: { id: 'pr-1' } })).status).toBe(400);
  });

  it('attaching a full payment to a draft marks it paid right away and emails the invoice', async () => {
    h.db.tables.co_payment_requests.push(paymentRequest({ status: 'paid', amount_paid_cents: 10000, stripe_payment_intent_id: 'pi_pre', paid_at: '2026-11-30T18:00:00Z' }));
    h.db.tables.co_orders.push(order({ status: 'draft' }));

    const res = await attachPOST(post('/api/payment-requests/pr-1/attach', { order_id: ORDER_ID }), { params: { id: 'pr-1' } });
    expect(await res.json()).toMatchObject({ order_status: 'paid', balance_cents: 0, invoice_sent: true });
    expect(orderRow()).toMatchObject({ status: 'paid', amount_paid_cents: 10000, paid_at: '2026-11-30T18:00:00Z', invoice_number: 'APO-2026-0042' });
    expect(h.emails[0].subject).toContain('- paid');
  });

  it('attaching part of the total makes the order partially paid (no invoice yet)', async () => {
    h.db.tables.co_payment_requests.push(paymentRequest({ status: 'paid', amount_paid_cents: 4000 }));
    h.db.tables.co_orders.push(order({ status: 'draft' }));

    const res = await attachPOST(post('/api/payment-requests/pr-1/attach', { order_id: ORDER_ID }), { params: { id: 'pr-1' } });
    expect(await res.json()).toMatchObject({ order_status: 'partially_paid', balance_cents: 6000, invoice_sent: false });
    expect(orderRow()).toMatchObject({ status: 'partially_paid', amount_paid_cents: 4000, paid_at: null, invoice_number: null });
    expect(h.emails).toHaveLength(0);
  });

  it('a prepaid order with no items yet waits, then becomes paid when items are added', async () => {
    h.db.tables.co_payment_requests.push(paymentRequest({ status: 'paid', amount_paid_cents: 10000, order_id: ORDER_ID, stripe_payment_intent_id: 'pi_pre' }));
    h.db.tables.co_orders.push(order({ status: 'draft', total_cents: 0, subtotal_cents: 0, tax_cents: 0, discount_cents: 0, travel_fee_cents: null }));
    h.db.tables.co_order_items = [];

    // Simulate the order edit route's recompute after items bring the total to $100.
    orderRow().total_cents = 10000;
    const { recomputeOrderPayments } = await import('@/lib/payments/payment-requests');
    const result = await recomputeOrderPayments(ORDER_ID);
    expect(result).toMatchObject({ status: 'paid', becamePaid: true });
    expect(result?.summary.stripePaidCents).toBe(10000);
  });

  it('handing a prepaid order to the customer keeps it paid', async () => {
    h.db.tables.co_payment_requests.push(paymentRequest({ status: 'paid', amount_paid_cents: 10000, order_id: ORDER_ID }));
    h.db.tables.co_orders.push(order({ status: 'paid', amount_paid_cents: 10000, payment_method: 'stripe' }));
    const res = await handoffPOST(post(`/api/orders/${ORDER_ID}/handoff`), { params: { id: ORDER_ID } });
    expect(res.status).toBe(200);
    expect(orderRow().handoff_token).toBeTruthy();
    expect(orderRow().status).toBe('paid');
  });

  it('an unpaid link can be attached too; paying it later settles the order', async () => {
    h.db.tables.co_payment_requests.push(paymentRequest());
    h.db.tables.co_orders.push(order());
    await attachPOST(post('/api/payment-requests/pr-1/attach', { order_id: ORDER_ID }), { params: { id: 'pr-1' } });
    expect(orderRow().status).toBe('awaiting_payment');

    await handlePaymentRequestCheckoutCompleted(session('pr-1', 10000));
    expect(orderRow().status).toBe('paid');
  });
});

describe('refunds and manual payments', () => {
  it('a full refund reopens a paid order', async () => {
    h.db.tables.co_orders.push(order());
    h.db.tables.co_payment_requests.push(paymentRequest({ order_id: ORDER_ID }));
    await handlePaymentRequestCheckoutCompleted(session('pr-1', 10000, 'pi_r'));
    expect(orderRow().status).toBe('paid');

    const matched = await handlePaymentRequestRefund({ payment_intent: 'pi_r', amount: 10000, amount_refunded: 10000 } as Stripe.Charge);
    expect(matched).toBe(true);
    expect(prRow()).toMatchObject({ status: 'refunded', amount_refunded_cents: 10000 });
    expect(orderRow()).toMatchObject({ status: 'awaiting_payment', amount_paid_cents: 0, payment_method: null, paid_at: null });
  });

  it('a partial refund makes a paid order partially paid', async () => {
    h.db.tables.co_orders.push(order());
    h.db.tables.co_payment_requests.push(paymentRequest({ order_id: ORDER_ID }));
    await handlePaymentRequestCheckoutCompleted(session('pr-1', 10000, 'pi_pr'));
    await handlePaymentRequestRefund({ payment_intent: 'pi_pr', amount: 10000, amount_refunded: 2500 } as Stripe.Charge);
    expect(prRow()).toMatchObject({ status: 'paid', amount_refunded_cents: 2500 });
    expect(orderRow()).toMatchObject({ status: 'partially_paid', amount_paid_cents: 7500, paid_at: null });
  });

  it('refunds for other payments (bookings) are left to the booking handler', async () => {
    expect(await handlePaymentRequestRefund({ payment_intent: 'pi_booking', amount: 4000, amount_refunded: 4000 } as Stripe.Charge)).toBe(false);
  });

  it('recording a manual payment adds to what was paid online', async () => {
    h.db.tables.co_orders.push(order({ amount_paid_cents: 4000, payment_method: 'stripe' }));
    h.db.tables.co_payment_requests.push(paymentRequest({ order_id: ORDER_ID, status: 'paid', amount_paid_cents: 4000 }));
    const res = await manualPaymentPOST(
      post(`/api/orders/${ORDER_ID}/payment`, { payment_method: 'cash', payment_reference: null, amount_paid_cents: 6000 }),
      { params: { id: ORDER_ID } },
    );
    expect(res.status).toBe(200);
    expect(orderRow()).toMatchObject({ status: 'paid', manual_paid_cents: 6000, amount_paid_cents: 10000, payment_method: 'cash' });
  });

  it('manual payments in instalments: partially paid, then paid', async () => {
    h.db.tables.co_orders.push(order({ status: 'customer_completed' }));
    const pay = (amount: number, ref: string) => manualPaymentPOST(
      post(`/api/orders/${ORDER_ID}/payment`, { payment_method: 'e_transfer', payment_reference: ref, amount_paid_cents: amount }),
      { params: { id: ORDER_ID } },
    );

    let res = await pay(3000, 'ET-1');
    expect(await res.json()).toMatchObject({ status: 'partially_paid', paid_cents: 3000, balance_cents: 7000 });
    expect(orderRow()).toMatchObject({ status: 'partially_paid', manual_paid_cents: 3000, paid_at: null, invoice_number: null });

    res = await pay(7000, 'ET-2');
    expect(await res.json()).toMatchObject({ status: 'paid', paid_cents: 10000, balance_cents: 0 });
    expect(orderRow()).toMatchObject({ status: 'paid', manual_paid_cents: 10000, payment_reference: 'ET-1; ET-2', invoice_number: 'APO-2026-0042' });
    expect(orderRow().paid_at).toBeTruthy();
    expect(h.emails).toHaveLength(0); // in-person payments: staff email the invoice themselves
  });

  it('recording a payment on a $0 order marks it paid', async () => {
    h.db.tables.co_orders.push(order({ status: 'customer_completed', total_cents: 0 }));
    const res = await manualPaymentPOST(
      post(`/api/orders/${ORDER_ID}/payment`, { payment_method: 'other', payment_reference: 'Waived', amount_paid_cents: 0 }),
      { params: { id: ORDER_ID } },
    );
    expect(res.status).toBe(200);
    expect(orderRow().status).toBe('paid');
  });
});
