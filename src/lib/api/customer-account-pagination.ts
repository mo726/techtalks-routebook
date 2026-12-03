import { z } from "zod";

import { decodeCursor, InvalidListQueryError } from "@/lib/api/pagination";

const limitSchema = z.string().regex(/^\d{1,3}$/).transform(Number)
  .pipe(z.number().int().min(1).max(100)).optional();
const cursorSchema = z.string().min(1).max(512).optional();
const accountQuerySchema = z.strictObject({
  invoiceCursor: cursorSchema,
  invoiceLimit: limitSchema,
  paymentCursor: cursorSchema,
  paymentLimit: limitSchema,
});

const historyCursorSchema = z.strictObject({
  customerId: z.uuid(),
  kind: z.enum(["invoice", "payment"]),
  id: z.uuid(),
  timestamp: z.iso.datetime({ precision: 6 }).refine((value) => !value.startsWith("0000-")),
});

export type HistoryCursor = z.infer<typeof historyCursorSchema>;
export type HistoryPageOptions = { cursor: HistoryCursor | null; limit: number };
export type AccountPageOptions = { invoices: HistoryPageOptions; payments: HistoryPageOptions };

function readCursor(
  value: string | undefined,
  customerId: string,
  kind: HistoryCursor["kind"],
): HistoryCursor | null {
  if (!value) return null;
  const cursor = decodeCursor(value, historyCursorSchema);
  if (cursor.customerId !== customerId || cursor.kind !== kind) {
    throw new InvalidListQueryError("Cursor does not match this customer and history list.");
  }
  return cursor;
}

export function parseAccountPageOptions(
  query: URLSearchParams,
  customerId: string,
): AccountPageOptions {
  const parsed = accountQuerySchema.safeParse(Object.fromEntries(query));
  if (!parsed.success || [...query.keys()].some((key) => query.getAll(key).length !== 1)) {
    throw new InvalidListQueryError();
  }
  return {
    invoices: {
      limit: parsed.data.invoiceLimit ?? 25,
      cursor: readCursor(parsed.data.invoiceCursor, customerId, "invoice"),
    },
    payments: {
      limit: parsed.data.paymentLimit ?? 25,
      cursor: readCursor(parsed.data.paymentCursor, customerId, "payment"),
    },
  };
}
