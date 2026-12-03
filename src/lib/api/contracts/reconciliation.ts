import { z } from "zod";

/** Signed decimal cents string; used for expected/counted/difference values. */
export const reconciliationCentsSchema = z
  .string()
  .regex(/^-?(0|[1-9]\d*)$/, "Amount must be a decimal integer string.");

const vanDaySchema = z.object({
  id: z.uuid(),
  vanCode: z.string(),
  businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  state: z.enum(["PREPARING", "OPEN", "CLOSED"]),
  revision: z.number().int().positive(),
});

export const reconciliationCustomerSchema = z.object({
  customerId: z.uuid(),
  displayName: z.string(),
  openingBalanceCents: reconciliationCentsSchema,
  invoiceTotalCents: reconciliationCentsSchema,
  paidCents: reconciliationCentsSchema,
  signedBalanceCents: reconciliationCentsSchema,
  invoiceOutstandingTotalCents: reconciliationCentsSchema,
  excessPendingReviewTotalCents: reconciliationCentsSchema,
  reviewRequired: z.boolean(),
});

export const reconciliationProductSchema = z.object({
  productId: z.uuid(),
  name: z.string(),
  unit: z.string(),
  openingQuantity: z.number().int().nonnegative(),
  soldQuantity: z.number().int().nonnegative(),
  expectedQuantity: z.number().int().nonnegative(),
  countedQuantity: z.number().int().nonnegative().nullable(),
  differenceQuantity: z.number().int().nullable(),
});

export const reconciliationPreviewResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    vanDay: vanDaySchema,
    status: z.enum(["PREVIEW", "SAVED"]),
    expectedCashCents: reconciliationCentsSchema,
    countedCashCents: reconciliationCentsSchema.nullable(),
    cashDifferenceCents: reconciliationCentsSchema.nullable(),
    products: z.array(reconciliationProductSchema),
    customers: z.array(reconciliationCustomerSchema),
    reviewRequired: z.boolean(),
  }),
});

export const closeDayResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    vanDay: vanDaySchema.extend({ state: z.literal("CLOSED") }),
    cash: z.object({
      expectedCents: reconciliationCentsSchema,
      countedCents: reconciliationCentsSchema,
      differenceCents: reconciliationCentsSchema,
    }),
    products: z.array(
      z.object({
        productId: z.uuid(),
        countedQuantity: z.number().int().nonnegative(),
        expectedQuantity: z.number().int().nonnegative(),
        differenceQuantity: z.number().int(),
      }),
    ),
  }),
});

export type ReconciliationPreviewResponse = z.infer<
  typeof reconciliationPreviewResponseSchema
>;
export type CloseDayResponse = z.infer<typeof closeDayResponseSchema>;
