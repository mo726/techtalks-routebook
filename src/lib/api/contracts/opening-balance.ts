import { z } from "zod";

import { isPostgresTextWithinLimit } from "@/lib/api/contracts/customer-product";
import { formatCents, openingBalanceCentsSchema } from "@/lib/money";

const amountCentsSchema = openingBalanceCentsSchema.transform(formatCents);
const sourceReferenceSchema = z.string().trim().refine(
  (value) => isPostgresTextWithinLimit(value, 500) && Array.from(value).length >= 5,
  { message: "Source reference must contain 5 to 500 valid Unicode characters." },
);

export const verifyOpeningBalanceSchema = z.strictObject({
  amountCents: amountCentsSchema,
  sourceReference: sourceReferenceSchema,
  verified: z.literal(true),
});

export const openingBalanceResponseSchema = z.strictObject({
  success: z.literal(true),
  data: z.strictObject({
    amountCents: amountCentsSchema,
    sourceReference: sourceReferenceSchema,
    verifiedBy: z.uuid(),
    verifiedAt: z.iso.datetime(),
  }),
});
