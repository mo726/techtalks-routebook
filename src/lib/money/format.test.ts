import { describe, expect, it } from "vitest";

import { formatMoney } from "./format";

describe("formatMoney", () => {
  it.each([
    ["0", "$0.00"],
    ["1", "$0.01"],
    ["1500", "$15.00"],
    ["123456", "$1,234.56"],
    ["-1", "-$0.01"],
    ["-500", "-$5.00"],
    ["999999999999999999999999", "$9,999,999,999,999,999,999,999.99"],
    ["-123456", "-$1,234.56"],
  ])("formats %s cents exactly", (cents, expected) => {
    expect(formatMoney(cents)).toBe(expected);
  });

  it.each([
    "",
    "01",
    "-0",
    "+1",
    "1.5",
    "1e3",
    " 100",
    "100 ",
    "1,000",
    "abc",
  ])("rejects invalid cent input %j", (cents) => {
    expect(() => formatMoney(cents)).toThrow(TypeError);
  });

  it("rejects non-string input at runtime", () => {
    expect(() => formatMoney(100 as unknown as string)).toThrow(TypeError);
  });
});
