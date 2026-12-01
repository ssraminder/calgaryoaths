import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CheckCircle2, Clock, Lock, XCircle } from 'lucide-react';
import { supabaseAdmin } from '@/lib/supabase-server';
import { formatCents } from '@/lib/orders/pricing';
import { isExpired, type PaymentRequest } from '@/lib/payments/payment-requests';
import PayButton from './PayButton';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Payment | Calgary Oaths',
  robots: { index: false, follow: false },
};

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-md px-4 py-12 md:py-20">
      <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm md:p-8">{children}</div>
    </div>
  );
}

function Status({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <Card>
      <div className="flex flex-col items-center text-center">
        {icon}
        <h1 className="mt-3 text-xl font-semibold text-gray-900">{title}</h1>
        <div className="mt-2 text-sm text-gray-600">{children}</div>
        <p className="mt-6 text-xs text-gray-500">
          Questions? Call <a href="tel:+15876000746" className="underline">(587) 600-0746</a> or email{' '}
          <a href="mailto:info@calgaryoaths.com" className="underline">info@calgaryoaths.com</a>.
        </p>
      </div>
    </Card>
  );
}

export default async function PayPage({
  params,
  searchParams,
}: {
  params: { token: string };
  searchParams: { paid?: string };
}) {
  const { data } = await supabaseAdmin
    .from('co_payment_requests')
    .select('*')
    .eq('token', params.token)
    .maybeSingle();
  const req = data as PaymentRequest | null;
  if (!req) notFound();

  const amount = formatCents(req.amount_paid_cents ?? req.amount_cents);

  if (req.status === 'paid' || req.status === 'refunded') {
    return (
      <Status icon={<CheckCircle2 className="h-12 w-12 text-green-600" />} title="Payment received">
        <p>Thank you{req.customer_name ? `, ${req.customer_name}` : ''}. We received your payment of <strong>{amount}</strong>.</p>
        <p className="mt-2">A receipt has been emailed to {req.customer_email}.</p>
      </Status>
    );
  }

  // Back from Stripe before the webhook has landed: payment is processing.
  if (searchParams.paid === '1' && req.status === 'open') {
    return (
      <Status icon={<Clock className="h-12 w-12 text-amber-500" />} title="Payment processing">
        <p>Thanks — your payment of <strong>{formatCents(req.amount_cents)}</strong> is being confirmed.</p>
        <p className="mt-2">You&apos;ll get an email receipt shortly. You can safely close this page.</p>
      </Status>
    );
  }

  if (req.status === 'cancelled' || isExpired(req)) {
    return (
      <Status icon={<XCircle className="h-12 w-12 text-gray-400" />} title="This payment link is no longer active">
        <p>Please contact Calgary Oaths for a new payment link.</p>
      </Status>
    );
  }

  return (
    <Card>
      <p className="text-xs font-semibold uppercase tracking-wider text-gold">Calgary Oaths</p>
      <h1 className="mt-1 text-xl font-semibold text-gray-900">Payment request</h1>
      {req.customer_name && <p className="mt-1 text-sm text-gray-600">For {req.customer_name}</p>}

      <dl className="mt-6 space-y-3 text-sm">
        <div>
          <dt className="text-gray-500">Description</dt>
          <dd className="font-medium text-gray-900">{req.description}</dd>
        </div>
        <div className="flex items-baseline justify-between border-t border-gray-100 pt-3">
          <dt className="text-gray-500">Amount due</dt>
          <dd className="text-2xl font-semibold text-gray-900">
            {formatCents(req.amount_cents)} <span className="text-sm font-normal text-gray-500">CAD</span>
          </dd>
        </div>
      </dl>

      <div className="mt-6">
        <PayButton token={req.token} />
      </div>

      <p className="mt-4 flex items-center justify-center gap-1.5 text-xs text-gray-500">
        <Lock className="h-3.5 w-3.5" /> Secure card payment by Stripe
      </p>
    </Card>
  );
}
