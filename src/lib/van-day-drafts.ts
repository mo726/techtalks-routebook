import type { VanDayRecord } from "@/lib/api/supervisor-van-days";

export type DraftRow = { key: string; productId: string; quantity: string };
export type DayDraft = {
  rows: DraftRow[];
  baseRevision: number;
  dirty: boolean;
  staleBlocked: boolean;
};

export function draftFromDay(day: VanDayRecord, createKey = () => globalThis.crypto.randomUUID()): DayDraft {
  return {
    rows: day.load.map((item) => ({
      key: createKey(),
      productId: item.productId,
      quantity: String(item.quantity),
    })),
    baseRevision: day.revision,
    dirty: false,
    staleBlocked: false,
  };
}

function normalizeDraftRows(rows: DraftRow[]) {
  return rows.map(({ productId, quantity }) => [productId, quantity.trim()] as const);
}

export function draftRowsEqual(left: DraftRow[], right: DraftRow[]) {
  return JSON.stringify(normalizeDraftRows(left)) === JSON.stringify(normalizeDraftRows(right));
}

export function buildReplacementItems(rows: DraftRow[]):
  | { items: Array<{ productId: string; quantity: number }>; error?: undefined }
  | { items?: undefined; error: string; rowKey?: string; field?: "quantity" | "productId" } {
  const included: Array<{ productId: string; quantity: number }> = [];
  const seen = new Set<string>();

  for (const row of rows) {
    const raw = row.quantity.trim();
    if (!raw) return { error: "Enter a quantity for each load row, or remove the row.", rowKey: row.key, field: "quantity" };
    if (!/^\d+$/.test(raw)) return { error: "Quantities must be whole numbers.", rowKey: row.key, field: "quantity" };
    const quantity = Number(raw);
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > 1_000_000) {
      return { error: "Quantities must be between 0 and 1,000,000.", rowKey: row.key, field: "quantity" };
    }
    if (quantity === 0) continue;
    if (!row.productId) return { error: "Choose a product for every positive quantity.", rowKey: row.key, field: "productId" };
    if (seen.has(row.productId)) return { error: "Each product can appear only once in the opening load.", rowKey: row.key, field: "productId" };
    seen.add(row.productId);
    included.push({ productId: row.productId, quantity });
  }

  if (included.length > 100) return { error: "An opening load can contain at most 100 products." };
  return { items: included };
}
