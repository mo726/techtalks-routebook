import { describe, expect, it } from "vitest";
import { todayInBeirut } from "./business-date";

describe("todayInBeirut", () => {
  it("uses the Beirut calendar date when UTC is still on the previous day", () => {
    expect(todayInBeirut(new Date("2026-11-27T22:30:00.000Z"))).toBe("2026-11-28");
  });

  it("returns a date-only ISO value without converting a form value through UTC", () => {
    expect(todayInBeirut(new Date("2026-11-28T12:00:00.000Z"))).toBe("2026-11-28");
  });
});
