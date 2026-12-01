'use client';

import { useState } from 'react';
import { formatCents } from '@/lib/orders/pricing';
import { DecimalInput } from './NumericInput';
import type { ManualPaymentMethod, PaymentMethod } from '@/lib/orders/types';

interface Props {
  totalCents: number;
  /** Already received online (Stripe); the amount to record defaults to what's left. */
  paidOnlineCents?: number;
  initialMethod?: PaymentMethod | null;
  initialReference?: string | null;
  initialAmountCents?: number | null;
  onRecord: (data: { payment_method: ManualPaymentMethod; payment_reference: string | null; amount_paid_cents: number }) => Promise<void>;
  disabled?: boolean;
}

const METHODS: Array<{ value: ManualPaymentMethod; label: string }> = [
  { value: 'cash', label: 'Cash' },
  { value: 'e_transfer', label: 'E-Transfer' },
  { value: 'debit', label: 'Debit' },
  { value: 'credit', label: 'Credit' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'other', label: 'Other' },
];

export default function PaymentSection({
  totalCents,
  paidOnlineCents = 0,
  initialMethod,
  initialReference,
  initialAmountCents,
  onRecord,
  disabled,
}: Props) {
  const isManual = initialMethod && initialMethod !== 'stripe';
  const balanceCents = Math.max(0, totalCents - paidOnlineCents);
  const [method, setMethod] = useState<ManualPaymentMethod>(isManual ? (initialMethod as ManualPaymentMethod) : 'cash');
  const [reference, setReference] = useState(isManual ? initialReference || '' : '');
  const [amountCents, setAmountCents] = useState<number>((isManual ? initialAmountCents : null) ?? balanceCents);
  const [saving, setSaving] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await onRecord({
        payment_method: method,
        payment_reference: reference || null,
        amount_paid_cents: amountCents,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="rounded-md bg-gray-50 px-4 py-3 flex items-center justify-between">
        <span className="text-sm text-gray-600">{paidOnlineCents > 0 ? 'Balance due' : 'Total due'}</span>
        <span className="text-lg font-semibold text-gray-900">{formatCents(balanceCents)}</span>
      </div>
      {paidOnlineCents > 0 && (
        <p className="text-xs text-gray-500">
          {formatCents(paidOnlineCents)} of {formatCents(totalCents)} already paid online. Record what the customer pays now.
        </p>
      )}
      <div>
        <label className="mb-1 block text-xs font-medium text-gray-700">Payment method</label>
        <div className="grid grid-cols-3 gap-2">
          {METHODS.map((m) => (
            <button
              key={m.value}
              type="button"
              onClick={() => setMethod(m.value)}
              className={`rounded-md border px-3 py-2 text-sm transition-colors ${
                method === m.value
                  ? 'border-navy bg-navy text-white'
                  : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <label className="mb-1 block text-xs font-medium text-gray-700">Reference (optional)</label>
          <input
            type="text"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="Receipt #, e-transfer code, last 4 of card"
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-gray-700">Amount paid</label>
          <DecimalInput cents={amountCents} onChange={setAmountCents} />
        </div>
      </div>
      <button
        type="submit"
        disabled={disabled || saving}
        className="w-full rounded-md bg-navy py-2.5 text-sm font-medium text-white hover:bg-navy/90 disabled:opacity-50"
      >
        {saving ? 'Recording…' : 'Record payment'}
      </button>
    </form>
  );
}
