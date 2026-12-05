import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearPendingInvoiceCorrection,
  persistPendingInvoiceCorrection,
  readPendingInvoiceCorrection,
  type PendingInvoiceCorrection,
} from "./pending-invoice-correction";

const supervisorId = "99999999-9999-4999-8999-999999999999";
const otherSupervisorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const invoiceId = "11111111-1111-4111-8111-111111111111";
const otherInvoiceId = "22222222-2222-4222-8222-222222222222";
const requestKey = "33333333-3333-4333-8333-333333333333";

const operation: PendingInvoiceCorrection = {
  version: 1,
  supervisorId,
  invoiceId,
  requestKey,
  input: {
    lineId: "44444444-4444-4444-8444-444444444444",
    newQuantity: 15,
    expectedInvoiceVersion: 2,
    reason: "Quantity correction",
  },
  oldQuantity: 20,
  productName: "Water",
  state: "unresolved",
};

afterEach(() => {
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("pending invoice correction session storage", () => {
  it("persists and restores the validated operation for the same supervisor and invoice", () => {
    expect(persistPendingInvoiceCorrection(operation)).toBe(true);
    expect(readPendingInvoiceCorrection(supervisorId, invoiceId)).toEqual({
      status: "pending",
      operation,
    });
  });

  it("isolates pending operations by both supervisor and invoice", () => {
    expect(persistPendingInvoiceCorrection(operation)).toBe(true);
    expect(readPendingInvoiceCorrection(otherSupervisorId, invoiceId)).toEqual({ status: "empty" });
    expect(readPendingInvoiceCorrection(supervisorId, otherInvoiceId)).toEqual({ status: "empty" });
  });

  it("does not use malformed saved data", () => {
    expect(persistPendingInvoiceCorrection(operation)).toBe(true);
    const key = window.sessionStorage.key(0)!;
    window.sessionStorage.setItem(key, JSON.stringify({ ...operation, input: { newQuantity: "bad" } }));

    expect(readPendingInvoiceCorrection(supervisorId, invoiceId)).toEqual({
      status: "blocked",
      reason: "corrupt",
    });
  });

  it("blocks safely when storage is missing or throws", () => {
    expect(readPendingInvoiceCorrection(supervisorId, invoiceId, null)).toEqual({
      status: "blocked",
      reason: "unavailable",
    });
    const throwingStorage = {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("denied"); },
      removeItem: () => { throw new Error("denied"); },
      clear: () => undefined,
      key: () => null,
      length: 0,
    } satisfies Storage;
    expect(readPendingInvoiceCorrection(supervisorId, invoiceId, throwingStorage)).toEqual({
      status: "blocked",
      reason: "unavailable",
    });
    expect(persistPendingInvoiceCorrection(operation, throwingStorage)).toBe(false);
  });

  it("verifies writes and removes only the matching saved request", () => {
    expect(persistPendingInvoiceCorrection(operation)).toBe(true);
    const replacement = { ...operation, requestKey: "55555555-5555-4555-8555-555555555555" };
    const key = window.sessionStorage.key(0)!;
    window.sessionStorage.setItem(key, JSON.stringify(replacement));

    expect(clearPendingInvoiceCorrection(operation)).toBe(false);
    expect(readPendingInvoiceCorrection(supervisorId, invoiceId)).toMatchObject({
      status: "pending",
      operation: replacement,
    });
  });
});
