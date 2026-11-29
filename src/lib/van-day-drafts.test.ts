import { describe, expect, it } from "vitest";
import { buildReplacementItems, draftRowsEqual, type DraftRow } from "./van-day-drafts";

const productA = "a4fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const productB = "b4fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const row = (key: string, productId: string, quantity: string): DraftRow => ({ key, productId, quantity });

describe("opening load drafts", () => {
  it("prefers product and quantity values from saved load and compares semantic row values", () => {
    expect(draftRowsEqual([row("local", productA, "12")], [row("saved", productA, "12 ")])).toBe(true);
  });

  it("sends a full replacement and omits zero quantities", () => {
    expect(buildReplacementItems([row("a", productA, "8"), row("b", productB, "0")])).toEqual({
      items: [{ productId: productA, quantity: 8 }],
    });
  });

  it("allows an empty replacement to clear a saved load", () => {
    expect(buildReplacementItems([])).toEqual({ items: [] });
  });

  it.each(["", " ", "-1", "1.5", "abc", "1000001", "9007199254740992"])("rejects invalid quantity %j", (quantity) => {
    expect(buildReplacementItems([row("a", productA, quantity)])).toHaveProperty("error");
  });

  it("rejects a positive row without a product and prevents duplicate products", () => {
    expect(buildReplacementItems([row("a", "", "1")])).toHaveProperty("error", "Choose a product for every positive quantity.");
    expect(buildReplacementItems([row("a", productA, "1"), row("b", productA, "2")])).toHaveProperty("error", "Each product can appear only once in the opening load.");
  });

  it("accepts at most 100 included products", () => {
    const hundred = Array.from({ length: 100 }, (_, index) => row(String(index), `${index.toString(16).padStart(8, "0")}-5936-4ec5-9cc9-8d7906359b3d`, "1"));
    expect(buildReplacementItems(hundred).items).toHaveLength(100);
    hundred.push(row("extra", "ffffffff-5936-4ec5-9cc9-8d7906359b3d", "1"));
    expect(buildReplacementItems(hundred)).toHaveProperty("error", "An opening load can contain at most 100 products.");
  });
});
