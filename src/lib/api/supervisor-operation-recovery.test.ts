import { afterEach, describe, expect, it, vi } from "vitest";

import type { OperationReceiptResponse } from "@/lib/api/client";
import {
  discoverPendingSupervisorOperations,
  persistPendingSupervisorOperation,
  readPendingSupervisorOperation,
  type PendingSupervisorOperation,
  type SupervisorOperationKind,
} from "@/lib/api/pending-supervisor-operation";
import { recoverSupervisorOperationReceipt } from "./supervisor-operation-recovery";

const actorId = "99999999-9999-4999-8999-999999999999";
const otherActorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const customerId = "11111111-1111-4111-8111-111111111111";
const productId = "22222222-2222-4222-8222-222222222222";
const vanDayId = "33333333-3333-4333-8333-333333333333";
const operationId = "44444444-4444-4444-8444-444444444444";
const requestKey = "55555555-5555-4555-8555-555555555555";

const operations: PendingSupervisorOperation[] = [
  {
    version: 1,
    actorId,
    kind: "customer-create",
    requestKey,
    method: "POST",
    route: "POST /api/customers",
    resourceContext: { type: "collection" },
    requestPayload: { name: "Cedar Market", location: "Beirut" },
    state: "unresolved",
  },
  {
    version: 1,
    actorId,
    kind: "product-create",
    requestKey,
    method: "POST",
    route: "POST /api/products",
    resourceContext: { type: "collection" },
    requestPayload: { name: "Water", unit: "bottle", priceCents: "125" },
    state: "unresolved",
  },
  {
    version: 1,
    actorId,
    kind: "opening-balance-verify",
    requestKey,
    method: "POST",
    route: "POST /api/customers/{id}/opening-balance",
    resourceContext: { type: "customer", customerId },
    requestPayload: { amountCents: "3000", sourceReference: "Ledger 2026-01", verified: true },
    state: "unresolved",
  },
  {
    version: 1,
    actorId,
    kind: "van-day-create",
    requestKey,
    method: "POST",
    route: "POST /api/van-days",
    resourceContext: { type: "collection" },
    requestPayload: { vanCode: "VAN-04", businessDate: "2026-12-01", driverId: otherActorId },
    state: "unresolved",
  },
  {
    version: 1,
    actorId,
    kind: "van-day-load-replace",
    requestKey,
    method: "PUT",
    route: "PUT /api/van-days/:id/load",
    resourceContext: { type: "van-day", vanDayId },
    requestPayload: { expectedRevision: 7, items: [{ productId, quantity: 100 }] },
    state: "unresolved",
  },
  {
    version: 1,
    actorId,
    kind: "visit-assign",
    requestKey,
    method: "POST",
    route: "POST /api/van-days/:id/visits",
    resourceContext: { type: "van-day", vanDayId },
    requestPayload: { customerId },
    state: "unresolved",
  },
  {
    version: 1,
    actorId,
    kind: "van-day-open",
    requestKey,
    method: "POST",
    route: "POST /api/van-days/:id/open",
    resourceContext: { type: "van-day", vanDayId },
    requestPayload: { expectedRevision: 8 },
    state: "unresolved",
  },
];

function operationFor<K extends SupervisorOperationKind>(
  kind: K,
): Extract<PendingSupervisorOperation, { kind: K }> {
  const operation = operations.find((item) => item.kind === kind);
  if (!operation) throw new Error("Missing operation fixture.");
  return operation as Extract<PendingSupervisorOperation, { kind: K }>;
}

function successBody(operation: PendingSupervisorOperation): unknown {
  switch (operation.kind) {
    case "customer-create":
      return {
        success: true,
        data: {
          customer: {
            id: customerId,
            name: operation.requestPayload.name,
            location: operation.requestPayload.location,
            active: true,
            createdAt: "2026-12-01T08:00:00.000Z",
          },
        },
      };
    case "product-create":
      return {
        success: true,
        data: {
          product: {
            id: productId,
            name: operation.requestPayload.name,
            unit: operation.requestPayload.unit,
            priceCents: operation.requestPayload.priceCents,
            active: true,
            createdAt: "2026-12-01T08:00:00.000Z",
          },
        },
      };
    case "opening-balance-verify":
      return {
        success: true,
        data: {
          amountCents: operation.requestPayload.amountCents,
          sourceReference: operation.requestPayload.sourceReference,
          verifiedBy: actorId,
          verifiedAt: "2026-12-01T08:00:00.000Z",
        },
      };
    case "van-day-create":
      return {
        success: true,
        data: {
          vanDay: {
            id: vanDayId,
            vanCode: operation.requestPayload.vanCode,
            businessDate: operation.requestPayload.businessDate,
            state: "PREPARING",
            revision: 1,
            driver: { id: operation.requestPayload.driverId, displayName: "Driver One" },
          },
        },
      };
    case "van-day-load-replace":
      return {
        success: true,
        data: {
          vanDayId: operation.resourceContext.vanDayId,
          revision: operation.requestPayload.expectedRevision + 1,
          load: operation.requestPayload.items,
        },
      };
    case "visit-assign":
      return {
        success: true,
        data: {
          visit: {
            id: operationId,
            position: 1,
            customer: { id: operation.requestPayload.customerId, name: "Cedar Market", location: "Beirut" },
          },
          vanDayRevision: 9,
        },
      };
    case "van-day-open":
      return {
        success: true,
        data: {
          id: operation.resourceContext.vanDayId,
          state: "OPEN",
          revision: operation.requestPayload.expectedRevision + 1,
        },
      };
  }
}

function receiptFor(
  operation: PendingSupervisorOperation,
  overrides: Partial<OperationReceiptResponse["data"]> = {},
): OperationReceiptResponse {
  return {
    success: true,
    data: {
      requestKey: operation.requestKey,
      methodRoute: operation.route,
      originalStatus: operation.kind === "van-day-load-replace" || operation.kind === "van-day-open" ? 200 : 201,
      originalResponse: successBody(operation),
      createdAt: "2026-12-01T08:00:00.000Z",
      ...overrides,
    },
  };
}

function receiptFetcher(receipt: unknown) {
  return vi.fn(async () => Response.json(receipt)) as typeof fetch;
}

function httpError(status: number, code: string) {
  return vi.fn(async () => Response.json({
    success: false,
    error: { code, message: "Safe test error", retryable: false },
  }, { status })) as typeof fetch;
}

afterEach(() => {
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("recoverSupervisorOperationReceipt", () => {
  it("confirms valid receipts for all seven operation kinds", async () => {
    for (const operation of operations) {
      const fetcher = receiptFetcher(receiptFor(operation));
      await expect(recoverSupervisorOperationReceipt(operation, fetcher)).resolves.toMatchObject({
        status: "confirmed",
        kind: operation.kind,
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher).toHaveBeenCalledWith(
        `/api/operations/${encodeURIComponent(requestKey)}`,
        expect.objectContaining({ method: "GET", cache: "no-store", credentials: "same-origin" }),
      );
    }
  });

  it("rejects a receipt with a different request key", async () => {
    const operation = operationFor("customer-create");
    await expect(recoverSupervisorOperationReceipt(operation, receiptFetcher(receiptFor(operation, {
      requestKey: "66666666-6666-4666-8666-666666666666",
    })))).resolves.toMatchObject({ status: "unresolved", reason: "invalid_receipt" });
  });

  it.each([
    ["wrong method", "GET /api/customers"],
    ["wrong route", "POST /api/products"],
  ])("rejects a receipt with a %s", async (_label, methodRoute) => {
    const operation = operationFor("customer-create");
    await expect(recoverSupervisorOperationReceipt(operation, receiptFetcher(receiptFor(operation, {
      methodRoute,
    })))).resolves.toMatchObject({ status: "unresolved", reason: "invalid_receipt" });
  });

  it.each([
    ["customer-create", { data: { customer: { id: customerId, name: "Other Market", location: "Beirut", active: true, createdAt: "2026-12-01T08:00:00.000Z" } }, success: true }],
    ["product-create", { data: { product: { id: productId, name: "Water", unit: "bottle", priceCents: "126", active: true, createdAt: "2026-12-01T08:00:00.000Z" } }, success: true }],
    ["opening-balance-verify", { data: { amountCents: "3000", sourceReference: "Different ledger", verifiedBy: actorId, verifiedAt: "2026-12-01T08:00:00.000Z" }, success: true }],
    ["van-day-create", { data: { vanDay: { id: vanDayId, vanCode: "VAN-04", businessDate: "2026-12-01", state: "PREPARING", revision: 1, driver: { id: actorId, displayName: "Driver One" } } }, success: true }],
    ["van-day-load-replace", { data: { vanDayId: operationId, revision: 8, load: [{ productId, quantity: 100 }] }, success: true }],
    ["visit-assign", { data: { visit: { id: operationId, position: 1, customer: { id: otherActorId, name: "Other Market", location: "Beirut" } }, vanDayRevision: 9 }, success: true }],
    ["van-day-open", { data: { id: operationId, state: "OPEN", revision: 9 }, success: true }],
  ] as const)("rejects a %s response that does not match the operation identity or payload", async (kind, body) => {
    const operation = operationFor(kind);
    await expect(recoverSupervisorOperationReceipt(operation, receiptFetcher(receiptFor(operation, {
      originalResponse: body,
    })))).resolves.toMatchObject({ status: "unresolved", reason: "invalid_receipt" });
  });

  it("rejects an unexpected original success status", async () => {
    const operation = operationFor("van-day-open");
    await expect(recoverSupervisorOperationReceipt(operation, receiptFetcher(receiptFor(operation, {
      originalStatus: 201,
    })))).resolves.toMatchObject({ status: "unresolved", reason: "invalid_receipt" });
  });

  it("rejects an invalid operation-specific response body", async () => {
    const operation = operationFor("van-day-create");
    await expect(recoverSupervisorOperationReceipt(operation, receiptFetcher(receiptFor(operation, {
      originalResponse: { success: true, data: { vanDay: { id: "not-a-uuid" } } },
    })))).resolves.toMatchObject({ status: "unresolved", reason: "invalid_receipt" });
  });

  it("treats a missing receipt as unresolved rather than as a failed mutation", async () => {
    const operation = operationFor("product-create");
    await expect(recoverSupervisorOperationReceipt(operation, httpError(404, "OPERATION_NOT_FOUND")))
      .resolves.toMatchObject({ status: "unresolved", reason: "missing" });
  });

  it("keeps not-finalized receipts unresolved", async () => {
    const operation = operationFor("van-day-create");
    await expect(recoverSupervisorOperationReceipt(operation, httpError(409, "OPERATION_NOT_FINALIZED")))
      .resolves.toMatchObject({ status: "unresolved", reason: "not_finalized" });
  });

  it("handles network failures without attempting a mutation retry", async () => {
    const operation = operationFor("opening-balance-verify");
    const fetcher = vi.fn(async () => { throw new TypeError("network unavailable"); });
    await expect(recoverSupervisorOperationReceipt(operation, fetcher as typeof fetch)).resolves.toMatchObject({
      status: "unresolved",
      reason: "lookup_failed",
      error: expect.objectContaining({ code: "NETWORK_ERROR" }),
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([[401, "UNAUTHENTICATED"], [403, "ROLE_FORBIDDEN"]] as const)(
    "preserves authorization behavior for HTTP %s receipt lookups",
    async (status, code) => {
      const operation = operationFor("customer-create");
      await expect(recoverSupervisorOperationReceipt(operation, httpError(status, code))).resolves.toMatchObject({
        status: "unresolved",
        reason: "lookup_failed",
        error: expect.objectContaining({ status, code }),
      });
    },
  );

  it("classifies malformed receipt envelopes and malformed JSON as invalid receipts", async () => {
    const operation = operationFor("customer-create");
    await expect(recoverSupervisorOperationReceipt(operation, receiptFetcher({ success: true, data: {} })))
      .resolves.toMatchObject({ status: "unresolved", reason: "invalid_receipt" });
    const invalidJson = vi.fn(async () => new Response("not-json", { status: 200 })) as typeof fetch;
    await expect(recoverSupervisorOperationReceipt(operation, invalidJson))
      .resolves.toMatchObject({ status: "unresolved", reason: "invalid_receipt" });
  });

  it("does not submit mutations or change the pending storage record during lookup", async () => {
    const operation = operationFor("opening-balance-verify");
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    const before = readPendingSupervisorOperation(actorId, operation.kind, operation.resourceContext);
    const fetcher = receiptFetcher(receiptFor(operation));

    await expect(recoverSupervisorOperationReceipt(operation, fetcher)).resolves.toMatchObject({ status: "confirmed" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      `/api/operations/${encodeURIComponent(requestKey)}`,
      expect.objectContaining({ method: "GET" }),
    );
    expect(readPendingSupervisorOperation(actorId, operation.kind, operation.resourceContext)).toEqual(before);
  });

  it("does not contact the server for an invalid pending-operation record", async () => {
    const operation = {
      ...operationFor("customer-create"),
      requestPayload: { name: "", location: "Beirut" },
    } as unknown as PendingSupervisorOperation;
    const fetcher = receiptFetcher(receiptFor(operation));

    await expect(recoverSupervisorOperationReceipt(operation, fetcher)).resolves.toMatchObject({
      status: "unresolved",
      reason: "invalid_operation",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    ["opening balance", "opening-balance-verify", { type: "customer", customerId: "77777777-7777-4777-8777-777777777777" }],
    ["visit assignment", "visit-assign", { type: "van-day", vanDayId: "77777777-7777-4777-8777-777777777777" }],
  ] as const)("blocks ambiguous duplicate-key %s receipts before lookup", async (_label, kind, context) => {
    const operation = operationFor(kind);
    const duplicate = { ...operation, resourceContext: context } as PendingSupervisorOperation;
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    const duplicateKey = `routebook:pending-supervisor-operation:v1:${actorId}:${duplicate.kind}:${context.type === "customer" ? context.customerId : context.vanDayId}`;
    window.sessionStorage.setItem(duplicateKey, JSON.stringify(duplicate));
    expect(discoverPendingSupervisorOperations(actorId)).toMatchObject({ status: "blocked", reason: "conflict" });

    const fetcher = receiptFetcher(receiptFor(operation));
    await expect(recoverSupervisorOperationReceipt(operation, fetcher)).resolves.toMatchObject({
      status: "unresolved",
      reason: "operation_conflict",
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(window.sessionStorage.length).toBe(2);
  });

  it("blocks a key that is stored for another operation kind before receipt lookup", async () => {
    const customer = operationFor("customer-create");
    const conflictingProduct = { ...operationFor("product-create"), requestKey: customer.requestKey };
    expect(persistPendingSupervisorOperation(customer)).toEqual({ status: "persisted" });
    const fetcher = receiptFetcher(receiptFor(customer));

    await expect(recoverSupervisorOperationReceipt(conflictingProduct, fetcher)).resolves.toMatchObject({
      status: "unresolved",
      reason: "operation_conflict",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
