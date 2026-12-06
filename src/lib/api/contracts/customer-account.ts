import { z } from "zod";

const centsSchema = z.string().regex(/^(0|[1-9]\d*)$/);
const signedCentsSchema = z.string().regex(/^(0|-?[1-9]\d*)$/);
const invoiceNumberSchema = z.string().regex(/^RB-\d{6,}$/);

export const customerBalanceSchema = z.object({
  signedBalanceCents: signedCentsSchema,
  invoiceOutstandingTotalCents: centsSchema,
  excessPendingReviewTotalCents: centsSchema,
  reviewRequired: z.boolean(),
  balanceLabel: z.literal("excess pending review").nullable(),
});

const invoiceSchema = z.object({
  id: z.uuid(),
  invoiceNumber: invoiceNumberSchema,
  createdAt: z.iso.datetime(),
  totalCents: centsSchema,
  paidCents: centsSchema,
  balanceCents: signedCentsSchema,
  outstandingCents: centsSchema,
  excessPaymentCents: centsSchema,
  reviewRequired: z.boolean(),
});

const paymentSchema = z.object({
  id: z.uuid(),
  invoiceId: z.uuid(),
  invoiceNumber: invoiceNumberSchema,
  receivedAt: z.iso.datetime(),
  amountCents: centsSchema,
});

const openingBalanceProvenanceSchema = z.object({
  openingBalanceSource: z.string().nullable(),
  openingBalanceVerifiedBy: z.uuid().nullable(),
  openingBalanceVerifiedByName: z.string().nullable(),
  openingBalanceVerifiedAt: z.iso.datetime().nullable(),
});

export const customerAccountSchema = customerBalanceSchema.extend({
  customerName: z.string(),
  customerLocation: z.string(),
  openingBalanceCents: centsSchema,
  invoices: z.array(invoiceSchema),
  nextInvoiceCursor: z.string().nullable(),
  payments: z.array(paymentSchema),
  nextPaymentCursor: z.string().nullable(),
}).extend(openingBalanceProvenanceSchema.partial().shape);

export const customerBalanceResponseSchema = z.object({
  success: z.literal(true),
  data: customerBalanceSchema,
});

export const customerAccountResponseSchema = z.object({
  success: z.literal(true),
  data: customerAccountSchema,
});

export type CustomerBalance = z.infer<typeof customerBalanceSchema>;
export type CustomerAccount = z.infer<typeof customerAccountSchema>;
export type CustomerBalanceResponse = z.infer<typeof customerBalanceResponseSchema>;
export type CustomerAccountResponse = z.infer<typeof customerAccountResponseSchema>;
