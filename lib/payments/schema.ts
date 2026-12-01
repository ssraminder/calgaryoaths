import { z } from 'zod';
import { MAX_AMOUNT_CENTS, MIN_AMOUNT_CENTS } from './payment-requests';

export const createPaymentRequestSchema = z.object({
  amount_cents: z.number().int().min(MIN_AMOUNT_CENTS, 'Minimum amount is $0.50').max(MAX_AMOUNT_CENTS, 'Amount is too large'),
  description: z.string().trim().max(200).optional(),
  customer_name: z.string().trim().max(200).optional().nullable(),
  customer_email: z.string().trim().email('Enter a valid email').optional(),
  customer_phone: z.string().trim().max(40).optional().nullable(),
  order_id: z.string().uuid().optional().nullable(),
  /** Days until the link stops working. */
  expires_in_days: z.number().int().min(1).max(90).optional(),
  /** Email the link to the customer right away (default true). */
  send: z.boolean().optional(),
});

export const attachPaymentRequestSchema = z.object({
  order_id: z.string().uuid(),
});

export type CreatePaymentRequestInput = z.infer<typeof createPaymentRequestSchema>;
