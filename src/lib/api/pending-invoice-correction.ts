import { z } from "zod";
import { correctInvoiceInputSchema } from "@/lib/money/schemas";

const STORAGE_PREFIX = "routebook:pending-invoice-correction:v1";

// sessionStorage survives same-tab navigation and reloads, but is tab-scoped
// and may be cleared when the tab closes; another tab has its own operation state.

export const pendingInvoiceCorrectionSchema = z.strictObject({
  version: z.literal(1),
  supervisorId: z.uuid(),
  invoiceId: z.uuid(),
  requestKey: z.uuid(),
  input: correctInvoiceInputSchema,
  oldQuantity: z.number().int().positive(),
  productName: z.string().min(1).max(300),
  state: z.literal("unresolved"),
});

export type PendingInvoiceCorrection = z.infer<
  typeof pendingInvoiceCorrectionSchema
>;

export type PendingCorrectionRead =
  | { status: "empty" }
  | { status: "pending"; operation: PendingInvoiceCorrection }
  | { status: "blocked"; reason: "unavailable" | "corrupt" };

function keyFor(supervisorId: string, invoiceId: string): string {
  return `${STORAGE_PREFIX}:${supervisorId.toLowerCase()}:${invoiceId.toLowerCase()}`;
}

function getSessionStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function isMatchingOperation(
  value: unknown,
  supervisorId: string,
  invoiceId: string,
): value is PendingInvoiceCorrection {
  const parsed = pendingInvoiceCorrectionSchema.safeParse(value);
  return parsed.success &&
    parsed.data.supervisorId.toLowerCase() === supervisorId.toLowerCase() &&
    parsed.data.invoiceId.toLowerCase() === invoiceId.toLowerCase();
}

export function readPendingInvoiceCorrection(
  supervisorId: string,
  invoiceId: string,
  storage: Storage | null = getSessionStorage(),
): PendingCorrectionRead {
  if (!z.uuid().safeParse(supervisorId).success ||
      !z.uuid().safeParse(invoiceId).success ||
      !storage) {
    return { status: "blocked", reason: "unavailable" };
  }

  let raw: string | null;
  try {
    raw = storage.getItem(keyFor(supervisorId, invoiceId));
  } catch {
    return { status: "blocked", reason: "unavailable" };
  }
  if (raw === null) return { status: "empty" };

  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return { status: "blocked", reason: "corrupt" };
  }
  if (!isMatchingOperation(decoded, supervisorId, invoiceId)) {
    return { status: "blocked", reason: "corrupt" };
  }

  return { status: "pending", operation: decoded };
}

export function persistPendingInvoiceCorrection(
  operation: PendingInvoiceCorrection,
  storage: Storage | null = getSessionStorage(),
): boolean {
  const parsed = pendingInvoiceCorrectionSchema.safeParse(operation);
  if (!parsed.success || !storage) return false;

  try {
    const key = keyFor(parsed.data.supervisorId, parsed.data.invoiceId);
    const serialized = JSON.stringify(parsed.data);
    storage.setItem(key, serialized);
    return storage.getItem(key) === serialized;
  } catch {
    return false;
  }
}

export function clearPendingInvoiceCorrection(
  operation: PendingInvoiceCorrection,
  storage: Storage | null = getSessionStorage(),
): boolean {
  if (!isMatchingOperation(operation, operation.supervisorId, operation.invoiceId) || !storage) {
    return false;
  }

  try {
    const key = keyFor(operation.supervisorId, operation.invoiceId);
    const existing = storage.getItem(key);
    if (existing === null) return true;

    const decoded: unknown = JSON.parse(existing);
    if (!isMatchingOperation(decoded, operation.supervisorId, operation.invoiceId) ||
        decoded.requestKey !== operation.requestKey) {
      return false;
    }

    storage.removeItem(key);
    return storage.getItem(key) === null;
  } catch {
    return false;
  }
}
