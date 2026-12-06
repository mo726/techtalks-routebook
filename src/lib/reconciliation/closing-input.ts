import { z } from "zod";

import {
  MAX_QUANTITY,
  countedCashCentsSchema,
  countedQuantitySchema,
} from "@/lib/money";
import { parseDollarsToCents } from "@/lib/money/dollars";

export type ClosingCountDraft = {
  productId: string;
  countedQuantity: string;
};

export type ClosingCountIssues = {
  missingProductIds: string[];
  duplicateProductIds: string[];
  unexpectedProductIds: string[];
  invalidProductIds: string[];
  quantityErrors: Record<string, string>;
};

export type ClosingCountsResult =
  | { valid: true; counts: Array<{ productId: string; countedQuantity: number }> }
  | { valid: false; issues: ClosingCountIssues };

export type CountedCashResult =
  | { valid: true; cents: string }
  | { valid: false; reason: "required" | "invalid_format" | "out_of_range" };

const wholeNumberPattern = /^\d+$/;

/** Validate counts against the full preview product set, including zero-stock rows. */
export function validateClosingCounts(
  loadedProducts: readonly { productId: string }[],
  entries: readonly ClosingCountDraft[],
): ClosingCountsResult {
  const issues: ClosingCountIssues = {
    missingProductIds: [],
    duplicateProductIds: [],
    unexpectedProductIds: [],
    invalidProductIds: [],
    quantityErrors: {},
  };
  const expectedIds = new Set<string>();
  const entryIds = new Set<string>();
  const values = new Map<string, number>();

  for (const { productId } of loadedProducts) {
    const parsedId = z.uuid().safeParse(productId);
    if (!parsedId.success) {
      issues.invalidProductIds.push(productId);
      continue;
    }
    const normalizedId = parsedId.data.toLowerCase();
    if (expectedIds.has(normalizedId)) issues.duplicateProductIds.push(normalizedId);
    expectedIds.add(normalizedId);
  }

  for (const entry of entries) {
    const parsedId = z.uuid().safeParse(entry.productId);
    if (!parsedId.success) {
      issues.invalidProductIds.push(entry.productId);
      continue;
    }

    const productId = parsedId.data.toLowerCase();
    if (entryIds.has(productId)) issues.duplicateProductIds.push(productId);
    entryIds.add(productId);
    if (!expectedIds.has(productId)) issues.unexpectedProductIds.push(productId);

    const rawQuantity = entry.countedQuantity.trim();
    if (!wholeNumberPattern.test(rawQuantity)) {
      issues.quantityErrors[productId] = "Enter a whole number from 0 to 1,000,000.";
      continue;
    }

    const normalizedQuantity = rawQuantity.replace(/^0+(?=\d)/, "");
    if (
      normalizedQuantity.length > String(MAX_QUANTITY).length ||
      (normalizedQuantity.length === String(MAX_QUANTITY).length &&
        normalizedQuantity > String(MAX_QUANTITY))
    ) {
      issues.quantityErrors[productId] = "Counted quantity must not exceed 1,000,000.";
      continue;
    }

    const quantity = Number(normalizedQuantity);
    const parsedQuantity = countedQuantitySchema.safeParse(quantity);
    if (!parsedQuantity.success) {
      issues.quantityErrors[productId] = parsedQuantity.error.issues[0]?.message ??
        "Enter a whole number from 0 to 1,000,000.";
      continue;
    }
    if (expectedIds.has(productId)) values.set(productId, parsedQuantity.data);
  }

  issues.missingProductIds = [...expectedIds].filter((productId) => !entryIds.has(productId));
  issues.duplicateProductIds = [...new Set(issues.duplicateProductIds)];
  issues.unexpectedProductIds = [...new Set(issues.unexpectedProductIds)];
  issues.invalidProductIds = [...new Set(issues.invalidProductIds)];

  const hasIssues = Object.values(issues).some((issue) =>
    Array.isArray(issue) ? issue.length > 0 : Object.keys(issue).length > 0,
  );
  if (hasIssues) return { valid: false, issues };

  return {
    valid: true,
    counts: [...expectedIds].map((productId) => ({
      productId,
      countedQuantity: values.get(productId)!,
    })),
  };
}

/** Convert a required dollar input to bounded, canonical cents without floats. */
export function validateCountedCash(input: string): CountedCashResult {
  if (input.trim() === "") return { valid: false, reason: "required" };

  const cents = parseDollarsToCents(input);
  if (cents === null) return { valid: false, reason: "invalid_format" };

  const parsed = countedCashCentsSchema.safeParse(cents);
  if (!parsed.success) return { valid: false, reason: "out_of_range" };

  return { valid: true, cents: parsed.data.toString() };
}
