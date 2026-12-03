import { z } from "zod";

const centsSchema = z.string().regex(/^\d+$/);

export const invoiceDetailsResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    invoice: z.object({
      id: z.string().uuid(),
      number: z.string().regex(/^\d+$/),
      version: z.number().int().positive(),
      createdAt: z.string(),
    }),
    vanDay: z.object({
      id: z.string().uuid(),
      vanCode: z.string(),
      businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      state: z.enum(["OPEN", "CLOSED", "PREPARING"]),
    }),
    visit: z.object({
      id: z.string().uuid(),
      customerName: z.string(),
    }),
    lines: z.array(z.object({
      id: z.string().uuid(),
      productName: z.string(),
      unit: z.string(),
      quantity: z.number().int().positive(),
      unitPriceCents: centsSchema,
      lineTotalCents: centsSchema,
    })),
    payments: z.array(z.object({
      id: z.string().uuid(),
      amountCents: centsSchema,
      receivedAt: z.string(),
      receivedBy: z.string(),
    })),
    corrections: z.array(z.object({
      id: z.string().uuid(),
      productName: z.string(),
      oldQuantity: z.number().int().positive(),
      newQuantity: z.number().int().positive(),
      reason: z.string(),
      correctedAt: z.string(),
      correctedBy: z.string(),
    })),
    totals: z.object({
      totalCents: centsSchema,
      paidCents: centsSchema,
      outstandingCents: centsSchema,
      excessPaymentCents: centsSchema,
      reviewRequired: z.boolean(),
    }),
  }),
});

export type InvoiceDetailsResponse = z.infer<
  typeof invoiceDetailsResponseSchema
>;
