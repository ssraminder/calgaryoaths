'use client';

import { useEffect, useMemo, useState } from 'react';
import { Link2, X } from 'lucide-react';
import { formatCents } from '@/lib/orders/pricing';
import { requestStatus, type PaymentRequestRow } from './types';

interface Props {
  open: boolean;
  onClose: () => void;
  onAttached: (result: { invoice_sent?: boolean; order_status?: string }) => void;
  order: { id: string; order_number: string; customer_email: string | null };
}

/** From an order: pick an unattached payment link (paid, or still awaiting payment) to apply to it. */
export default function AttachPaymentModal({ open, onClose, onAttached, order }: Props) {
  const [rows, setRows] = useState<PaymentRequestRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setQ('');
    setLoading(true);
    fetch('/api/payment-requests?unattached=1&limit=200')
      .then((r) => (r.ok ? r.json() : { requests: [] }))
      .then((d) => setRows((d.requests || []).filter((r: PaymentRequestRow) => r.status === 'paid' || r.status === 'open')))
      .finally(() => setLoading(false));
  }, [open]);

  // Same-customer payments first, then newest.
  const sorted = useMemo(() => {
    const email = order.customer_email?.toLowerCase().trim();
    const needle = q.toLowerCase().trim();
    return rows
      .filter((r) => !needle || [r.customer_email, r.customer_name, r.description].some((v) => v?.toLowerCase().includes(needle)))
      .sort((a, b) => {
        const am = email && a.customer_email.toLowerCase() === email ? 0 : 1;
        const bm = email && b.customer_email.toLowerCase() === email ? 0 : 1;
        if (am !== bm) return am - bm;
        if (a.status !== b.status) return a.status === 'paid' ? -1 : 1;
        return b.created_at.localeCompare(a.created_at);
      });
  }, [rows, q, order.customer_email]);

  if (!open) return null;

  async function attach(r: PaymentRequestRow) {
    const ok = window.confirm(
      `Attach ${r.status === 'paid' ? 'the payment' : 'the unpaid link'} of ${formatCents(r.amount_paid_cents ?? r.amount_cents)} from ${r.customer_name || r.customer_email} to order ${order.order_number}?`,
    );
    if (!ok) return;
    setBusyId(r.id);
    setError(null);
    try {
      const res = await fetch(`/api/payment-requests/${r.id}/attach`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: order.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to attach payment');
      onAttached(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to attach payment');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 md:items-center" role="dialog" aria-modal="true">
      <div className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-lg bg-white shadow-xl">
        <div className="flex items-start justify-between border-b border-gray-200 px-4 py-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-800">
              <Link2 className="h-4 w-4" /> Attach an existing payment
            </h3>
            <p className="mt-0.5 text-xs text-gray-500">Payments not yet linked to any order. Matching customer shown first.</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="border-b border-gray-100 px-4 py-2">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search name, email, description"
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
          />
        </div>
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <p className="p-6 text-center text-sm text-gray-400">Loading…</p>
          ) : sorted.length === 0 ? (
            <p className="p-6 text-center text-sm text-gray-500">No unattached payments.</p>
          ) : (
            <ul className="divide-y divide-gray-100">
              {sorted.map((r) => {
                const st = requestStatus(r);
                const sameCustomer = order.customer_email && r.customer_email.toLowerCase() === order.customer_email.toLowerCase();
                return (
                  <li key={r.id} className="flex items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-gray-900">{formatCents(r.amount_paid_cents ?? r.amount_cents)}</span>
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${st.tone}`}>{st.label}</span>
                        {sameCustomer && <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-800">Same customer</span>}
                      </div>
                      <div className="truncate text-gray-700">{r.customer_name || '—'} · <span className="text-gray-500">{r.customer_email}</span></div>
                      <div className="truncate text-xs text-gray-500">
                        {r.description} · {new Date(r.paid_at || r.created_at).toLocaleDateString('en-CA')}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => attach(r)}
                      disabled={busyId !== null}
                      className="shrink-0 rounded-md border border-navy px-3 py-1.5 text-xs font-medium text-navy hover:bg-navy hover:text-white disabled:opacity-50"
                    >
                      {busyId === r.id ? 'Attaching…' : 'Attach'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {error && <p className="border-t border-gray-100 px-4 py-2 text-sm text-red-700" role="alert">{error}</p>}
      </div>
    </div>
  );
}
