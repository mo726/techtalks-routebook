import { z } from "zod";

/** Canonical signed decimal cents for response fields that may be negative. */
export const reconciliationCentsSchema = z
  .string()
  .regex(/^-?(0|[1-9]\d*)$/, "Amount must be a decimal integer string.")
  .refine((value) => value !== "-0", "Amount must use canonical zero.");

/** Non-negative response amounts retain their decimal-string representation. */
export const reconciliationNonNegativeCentsSchema = z
  .string()
  .regex(/^(0|[1-9]\d*)$/, "Amount must be a non-negative decimal integer string.");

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
  openingBalanceCents: reconciliationNonNegativeCentsSchema,
  invoiceTotalCents: reconciliationNonNegativeCentsSchema,
  paidCents: reconciliationNonNegativeCentsSchema,
  signedBalanceCents: reconciliationCentsSchema,
  invoiceOutstandingTotalCents: reconciliationNonNegativeCentsSchema,
  excessPendingReviewTotalCents: reconciliationNonNegativeCentsSchema,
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
    expectedCashCents: reconciliationNonNegativeCentsSchema,
    countedCashCents: reconciliationNonNegativeCentsSchema.nullable(),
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
      expectedCents: reconciliationNonNegativeCentsSchema,
      countedCents: reconciliationNonNegativeCentsSchema,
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
