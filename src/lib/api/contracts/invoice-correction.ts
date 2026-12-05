import { z } from "zod";

const unsignedCentsSchema = z.string().regex(/^(0|[1-9]\d*)$/);
const signedCentsSchema = z.string().regex(/^(0|-?[1-9]\d*)$/);

export const invoiceCorrectionResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    correctionId: z.uuid(),
    invoiceVersion: z.number().int().positive(),
    invoiceTotalCents: unsignedCentsSchema,
    invoiceBalanceCents: signedCentsSchema,
    availableQuantity: z.number().int().min(0).max(1_000_000),
    totalPaidCents: unsignedCentsSchema,
    outstandingCents: unsignedCentsSchema,
    excessPaymentCents: unsignedCentsSchema,
    reviewRequired: z.boolean(),
  }),
});

export type InvoiceCorrectionResponse = z.infer<
  typeof invoiceCorrectionResponseSchema
>;
