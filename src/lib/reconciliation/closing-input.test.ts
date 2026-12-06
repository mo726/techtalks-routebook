import { describe, expect, it } from "vitest";

import { MAX_CENTS, MAX_QUANTITY } from "@/lib/money";
import {
  validateClosingCounts,
  validateCountedCash,
} from "./closing-input";

const waterId = "a4fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const juiceId = "b4fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const unexpectedId = "c4fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const loadedProducts = [
  { productId: waterId, expectedQuantity: 85 },
  { productId: juiceId, expectedQuantity: 0 },
];

describe("validateClosingCounts", () => {
  it("requires an explicit count for every loaded product and accepts zero stock counts", () => {
    const result = validateClosingCounts(
      loadedProducts,
      [
        { productId: waterId, countedQuantity: "0" },
        { productId: juiceId, countedQuantity: "0007" },
      ],
    );

    expect(result).toEqual({
      valid: true,
      counts: [
        { productId: waterId, countedQuantity: 0 },
        { productId: juiceId, countedQuantity: 7 },
      ],
    });
  });

  it("identifies missing products even when their expected stock may be zero", () => {
    expect(validateClosingCounts(loadedProducts, [
      { productId: waterId, countedQuantity: "2" },
    ])).toMatchObject({
      valid: false,
      issues: { missingProductIds: [juiceId] },
    });
  });

  it.each([
    ["blank", ""],
    ["negative", "-1"],
    ["fractional", "1.5"],
    ["nonnumeric", "many"],
    ["exponent notation", "1e3"],
    ["over the limit", String(MAX_QUANTITY + 1)],
  ])("rejects a %s quantity", (_label, countedQuantity) => {
    expect(validateClosingCounts([{ productId: waterId }], [{ productId: waterId, countedQuantity }]))
      .toMatchObject({ valid: false, issues: { quantityErrors: { [waterId]: expect.any(String) } } });
  });

  it("accepts the maximum supported quantity", () => {
    expect(validateClosingCounts([{ productId: waterId }], [{
      productId: waterId,
      countedQuantity: String(MAX_QUANTITY),
    }])).toEqual({
      valid: true,
      counts: [{ productId: waterId, countedQuantity: MAX_QUANTITY }],
    });
  });

  it("rejects duplicate and unexpected product IDs", () => {
    expect(validateClosingCounts([{ productId: waterId }], [
      { productId: waterId, countedQuantity: "1" },
      { productId: waterId.toUpperCase(), countedQuantity: "2" },
      { productId: unexpectedId, countedQuantity: "0" },
    ])).toMatchObject({
      valid: false,
      issues: {
        duplicateProductIds: [waterId],
        unexpectedProductIds: [unexpectedId],
      },
    });
  });

  it("rejects malformed product identities", () => {
    expect(validateClosingCounts([{ productId: waterId }], [
      { productId: "not-a-uuid", countedQuantity: "1" },
    ])).toMatchObject({
      valid: false,
      issues: {
        missingProductIds: [waterId],
        invalidProductIds: ["not-a-uuid"],
      },
    });
  });
});

describe("validateCountedCash", () => {
  it.each([
    ["0", "0"],
    ["0.00", "0"],
    ["$15", "1500"],
    ["1,234.56", "123456"],
    ["50,000,000,000,000.00", MAX_CENTS.toString()],
  ])("converts %s to exact cents", (input, cents) => {
    expect(validateCountedCash(input)).toEqual({ valid: true, cents });
  });

  it("requires explicit cash input", () => {
    expect(validateCountedCash("  ")).toEqual({ valid: false, reason: "required" });
  });

  it.each(["-1", "1.001", "abc", "1e3", "12,50"])("rejects invalid cash %s", (input) => {
    expect(validateCountedCash(input)).toEqual({ valid: false, reason: "invalid_format" });
  });

  it("rejects cash above the server's monetary limit", () => {
    expect(validateCountedCash("50,000,000,000,000.01"))
      .toEqual({ valid: false, reason: "out_of_range" });
  });
});
