import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearPendingVanDayClose,
  pendingVanDayCloseSchema,
  persistPendingVanDayClose,
  readPendingVanDayClose,
  type PendingVanDayClose,
} from "./pending-van-day-close";

const supervisorId = "99999999-9999-4999-8999-999999999999";
const otherSupervisorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const vanDayId = "11111111-1111-4111-8111-111111111111";
const otherVanDayId = "22222222-2222-4222-8222-222222222222";
const productId = "33333333-3333-4333-8333-333333333333";
const requestKey = "44444444-4444-4444-8444-444444444444";

const operation: PendingVanDayClose = {
  version: 1,
  supervisorId,
  vanDayId,
  requestKey,
  expectedRevision: 7,
  request: {
    expectedRevision: 7,
    countedCashCents: "1500",
    counts: [{ productId, countedQuantity: 0 }],
  },
  state: "unresolved",
};

function storedKey(): string {
  const key = window.sessionStorage.key(0);
  if (!key) throw new Error("Expected a pending closing record.");
  return key;
}

afterEach(() => {
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("pending van-day close session storage", () => {
  it("persists and restores a validated operation for the same supervisor and day", () => {
    expect(persistPendingVanDayClose(operation)).toEqual({ status: "persisted" });
    expect(readPendingVanDayClose(supervisorId, vanDayId)).toEqual({ status: "pending", operation });
  });

  it("isolates records by supervisor and van day", () => {
    expect(persistPendingVanDayClose(operation)).toEqual({ status: "persisted" });
    expect(readPendingVanDayClose(otherSupervisorId, vanDayId)).toEqual({ status: "empty" });
    expect(readPendingVanDayClose(supervisorId, otherVanDayId)).toEqual({ status: "empty" });
  });

  it("preserves the exact original payload and revision", () => {
    const exact = {
      ...operation,
      request: {
        ...operation.request,
        countedCashCents: "1575",
        counts: [
          { productId: "55555555-5555-4555-8555-555555555555", countedQuantity: 17 },
          { productId: "66666666-6666-4666-8666-666666666666", countedQuantity: 0 },
        ],
      },
    };
    expect(pendingVanDayCloseSchema.safeParse(exact).success).toBe(true);
    expect(persistPendingVanDayClose(exact)).toEqual({ status: "persisted" });
    const restored = readPendingVanDayClose(supervisorId, vanDayId);
    expect(restored.status).toBe("pending");
    if (restored.status === "pending") {
      expect(JSON.stringify(restored.operation.request)).toBe(JSON.stringify(exact.request));
      expect(restored.operation.expectedRevision).toBe(exact.request.expectedRevision);
    }
  });

  it.each([
    ["invalid supervisor UUID", { ...operation, supervisorId: "bad" }],
    ["invalid day UUID", { ...operation, vanDayId: "bad" }],
    ["invalid request key", { ...operation, requestKey: "bad" }],
    ["invalid revision", { ...operation, expectedRevision: 0 }],
    ["revision mismatch", { ...operation, expectedRevision: 8 }],
    ["invalid payload", { ...operation, request: { ...operation.request, countedCashCents: "-1" } }],
    ["extra payload field", { ...operation, request: { ...operation.request, extra: true } }],
  ])("rejects %s", (_label, invalid) => {
    expect(pendingVanDayCloseSchema.safeParse(invalid).success).toBe(false);
  });

  it("blocks corrupted JSON and unsupported storage schema versions without replacing either", () => {
    expect(persistPendingVanDayClose(operation)).toEqual({ status: "persisted" });
    const key = storedKey();
    window.sessionStorage.setItem(key, "{broken-json");
    expect(readPendingVanDayClose(supervisorId, vanDayId)).toEqual({ status: "blocked", reason: "corrupt" });
    expect(persistPendingVanDayClose({ ...operation, requestKey: "55555555-5555-4555-8555-555555555555" })).toEqual({ status: "blocked", reason: "corrupt" });
    expect(window.sessionStorage.getItem(key)).toBe("{broken-json");

    window.sessionStorage.setItem(key, JSON.stringify({ ...operation, version: 2 }));
    expect(readPendingVanDayClose(supervisorId, vanDayId)).toEqual({ status: "blocked", reason: "corrupt" });
    expect(window.sessionStorage.getItem(key)).toContain('"version":2');
  });

  it("blocks when storage is unavailable or throws during read, write or verification", () => {
    expect(readPendingVanDayClose(supervisorId, vanDayId, null)).toEqual({ status: "blocked", reason: "unavailable" });
    expect(persistPendingVanDayClose(operation, null)).toEqual({ status: "blocked", reason: "unavailable" });

    const throwingStorage = {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("denied"); },
      removeItem: () => { throw new Error("denied"); },
      clear: () => undefined,
      key: () => null,
      length: 0,
    } satisfies Storage;
    expect(readPendingVanDayClose(supervisorId, vanDayId, throwingStorage)).toEqual({ status: "blocked", reason: "unavailable" });
    expect(persistPendingVanDayClose(operation, throwingStorage)).toEqual({ status: "blocked", reason: "unavailable" });

    const unverifiableStorage = {
      ...window.sessionStorage,
      getItem: () => null,
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: () => undefined,
      key: () => null,
      length: 0,
    } satisfies Storage;
    expect(persistPendingVanDayClose(operation, unverifiableStorage)).toEqual({ status: "blocked", reason: "unavailable" });
  });

  it("does not overwrite another unresolved request for the same supervisor and day", () => {
    expect(persistPendingVanDayClose(operation)).toEqual({ status: "persisted" });
    const different = {
      ...operation,
      requestKey: "55555555-5555-4555-8555-555555555555",
      request: { ...operation.request, countedCashCents: "1600" },
    };

    expect(persistPendingVanDayClose(different)).toEqual({ status: "blocked", reason: "conflict" });
    expect(readPendingVanDayClose(supervisorId, vanDayId)).toEqual({ status: "pending", operation });
  });

  it("allows only the matching confirmed operation to clear its record", () => {
    expect(persistPendingVanDayClose(operation)).toEqual({ status: "persisted" });
    const replacement = { ...operation, requestKey: "55555555-5555-4555-8555-555555555555" };
    expect(clearPendingVanDayClose(replacement)).toBe(false);
    expect(clearPendingVanDayClose(operation)).toBe(true);
    expect(readPendingVanDayClose(supervisorId, vanDayId)).toEqual({ status: "empty" });
  });
});
