'use client';

import { useEffect, useState } from 'react';
import { FileText, X } from 'lucide-react';
import { formatCents } from '@/lib/orders/pricing';
import type { PaymentRequestRow } from './types';

type OrderRow = {
  id: string;
  order_number: string;
  order_type: 'apostille' | 'notarization';
  status: string;
  customer_name: string | null;
  customer_email: string | null;
  total_cents: number;
  created_at: string;
};

interface Props {
  open: boolean;
  onClose: () => void;
  onAttached: (result: { invoice_sent?: boolean; order_status?: string; order_number: string }) => void;
  request: PaymentRequestRow | null;
  /** Where "create a new order" goes, e.g. /admin/orders/new */
  newOrderHref: string;
}

/** From the Payments page: pick the order a payment belongs to. */
export default function AttachToOrderModal({ open, onClose, onAttached, request, newOrderHref }: Props) {
  const [q, setQ] = useState('');
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Start by searching for the payer's email.
  useEffect(() => {
    if (open && request) {
      setQ(request.customer_email);
      setError(null);
    }
  }, [open, request]);

  useEffect(() => {
    if (!open) return;
    const handle = setTimeout(() => {
      setLoading(true);
      const params = new URLSearchParams({ limit: '30' });
      if (q.trim()) params.set('q', q.trim());
      fetch(`/api/orders?${params.toString()}`)
        .then((r) => (r.ok ? r.json() : { orders: [] }))
        .then((d) => setOrders((d.orders || []).filter((o: OrderRow) => o.status !== 'cancelled')))
        .finally(() => setLoading(false));
    }, 250);
    return () => clearTimeout(handle);
  }, [q, open]);

  if (!open || !request) return null;

  async function attach(o: OrderRow) {
    if (!request) return;
    setBusyId(o.id);
    setError(null);
    try {
      const res = await fetch(`/api/payment-requests/${request.id}/attach`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: o.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to attach payment');
      onAttached({ ...data, order_number: o.order_number });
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
              <FileText className="h-4 w-4" /> Attach to an order
            </h3>
            <p className="mt-0.5 text-xs text-gray-500">
              {formatCents(request.amount_paid_cents ?? request.amount_cents)} from {request.customer_name || request.customer_email}
            </p>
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
            placeholder="Search order #, customer name, email"
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
          />
        </div>
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <p className="p-6 text-center text-sm text-gray-400">Searching…</p>
          ) : orders.length === 0 ? (
            <div className="p-6 text-center text-sm text-gray-500">
              <p>No matching orders.</p>
              <a href={newOrderHref} className="mt-2 inline-block text-navy underline">Create the order first</a>, then attach this payment from it.
            </div>
          ) : (
            <ul className="divide-y divide-gray-100">
              {orders.map((o) => (
                <li key={o.id} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 text-sm">
                    <div className="font-semibold text-gray-900">
                      {o.order_number}{' '}
                      <span className="text-xs font-normal text-gray-500">
                        {o.order_type === 'apostille' ? 'Apostille' : 'Notary'} · {o.status.replace(/_/g, ' ')} · {formatCents(o.total_cents)}
                      </span>
                    </div>
                    <div className="truncate text-gray-600">{o.customer_name || '—'} {o.customer_email && <span className="text-gray-500">· {o.customer_email}</span>}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => attach(o)}
                    disabled={busyId !== null}
                    className="shrink-0 rounded-md border border-navy px-3 py-1.5 text-xs font-medium text-navy hover:bg-navy hover:text-white disabled:opacity-50"
                  >
                    {busyId === o.id ? 'Attaching…' : 'Attach'}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {error && <p className="border-t border-gray-100 px-4 py-2 text-sm text-red-700" role="alert">{error}</p>}
      </div>
    </div>
  );
}
