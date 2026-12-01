'use client';

import { useState } from 'react';

export default function PayButton({ token }: { token: string }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pay() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/pay/${encodeURIComponent(token)}/checkout`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) {
        if (res.status === 409 || res.status === 410) {
          // State changed (paid/cancelled) — reload to show the current status.
          window.location.reload();
          return;
        }
        throw new Error(data.error || 'Could not start the payment.');
      }
      window.location.href = data.url;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start the payment.');
      setLoading(false);
    }
  }

  return (
    <div>
      <button
        type="button"
        onClick={pay}
        disabled={loading}
        className="w-full rounded-md bg-navy py-3 text-sm font-semibold text-white hover:bg-navy/90 disabled:opacity-60"
      >
        {loading ? 'Opening secure checkout…' : 'Pay now'}
      </button>
      {error && <p className="mt-2 text-center text-sm text-red-700" role="alert">{error}</p>}
    </div>
  );
}
