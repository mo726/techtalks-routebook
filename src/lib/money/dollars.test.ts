import { describe, expect, it } from "vitest";
import { formatCentsAsDollars, parseDollarsToCents } from "./dollars";

describe("parseDollarsToCents", () => {
  it.each([
    ["12", "1200"],
    ["12.5", "1250"],
    ["12.50", "1250"],
    ["0.01", "1"],
    [" $3.99 ", "399"],
    ["1,250.00", "125000"],
    ["1000000", "100000000"],
    ["0", "0"],
  ])("parses %j as %s cents", (input, cents) => {
    expect(parseDollarsToCents(input)).toBe(cents);
  });

  it.each(["", "abc", "-1", "1.234", "1e3", "12,50", "1,23", ".5", "1.", "0x10"])(
    "rejects %j",
    (input) => {
      expect(parseDollarsToCents(input)).toBeNull();
    },
  );

  it("does not lose precision on large amounts", () => {
    expect(parseDollarsToCents("90071992547409.93")).toBe("9007199254740993");
  });
});

describe("formatCentsAsDollars", () => {
  it.each([
    ["0", "$0.00"],
    ["5", "$0.05"],
    ["1250", "$12.50"],
    ["125050", "$1,250.50"],
    ["100000000", "$1,000,000.00"],
  ])("formats %s as %s", (cents, text) => {
    expect(formatCentsAsDollars(cents)).toBe(text);
  });
});
