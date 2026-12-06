import { describe, expect, it, vi } from "vitest";

import {
  closeVanDay,
  getVanDayReconciliation,
  recoverVanDayClose,
} from "./supervisor-van-days";

const dayId = "f1fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const otherDayId = "e1fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const productId = "a4fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const requestKey = "c1fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const otherRequestKey = "d1fd4d8c-5936-4ec5-9cc9-8d7906359b3d";

function jsonResponse(body: unknown, status = 200, headers?: HeadersInit) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function previewResponse({
  id = dayId,
  state = "OPEN",
  status = "PREVIEW",
  products = [{
    productId,
    name: "Water",
    unit: "bottle",
    openingQuantity: 100,
    soldQuantity: 15,
    expectedQuantity: 85,
    countedQuantity: null,
    differenceQuantity: null,
  }],
  countedCashCents = null,
  cashDifferenceCents = null,
}: {
  id?: string;
  state?: "PREPARING" | "OPEN" | "CLOSED";
  status?: "PREVIEW" | "SAVED";
  products?: unknown[];
  countedCashCents?: string | null;
  cashDifferenceCents?: string | null;
} = {}) {
  return {
    success: true,
    data: {
      vanDay: { id, vanCode: "RB-16", businessDate: "2026-06-01", state, revision: 3 },
      status,
      expectedCashCents: "1500",
      countedCashCents,
      cashDifferenceCents,
      products,
      customers: [{
        customerId: "b4fd4d8c-5936-4ec5-9cc9-8d7906359b3d",
        displayName: "Demo Shop",
        openingBalanceCents: "0",
        invoiceTotalCents: "1500",
        paidCents: "1500",
        signedBalanceCents: "0",
        invoiceOutstandingTotalCents: "0",
        excessPendingReviewTotalCents: "0",
        reviewRequired: false,
      }],
      reviewRequired: false,
    },
  };
}

function closeResponse({
  id = dayId,
  expectedQuantity = 85,
  countedQuantity = 85,
  differenceQuantity = 0,
  expectedCents = "1500",
  countedCents = "1500",
  differenceCents = "0",
}: {
  id?: string;
  expectedQuantity?: number;
  countedQuantity?: number;
  differenceQuantity?: number;
  expectedCents?: string;
  countedCents?: string;
  differenceCents?: string;
} = {}) {
  return {
    success: true,
    data: {
      vanDay: { id, vanCode: "RB-16", businessDate: "2026-06-01", state: "CLOSED", revision: 4 },
      cash: { expectedCents, countedCents, differenceCents },
      products: [{ productId, countedQuantity, expectedQuantity, differenceQuantity }],
    },
  };
}

function receiptResponse({
  key = requestKey,
  route = "POST /api/van-days/{id}/close",
  originalStatus = 201,
  originalResponse = closeResponse(),
}: {
  key?: string;
  route?: string;
  originalStatus?: number;
  originalResponse?: unknown;
} = {}) {
  return {
    success: true,
    data: {
      requestKey: key,
      methodRoute: route,
      originalStatus,
      originalResponse,
      createdAt: "2026-06-01T12:00:00.000Z",
    },
  };
}

const payload = {
  expectedRevision: 3,
  countedCashCents: "1500",
  counts: [{ productId, countedQuantity: 85 }],
};

describe("supervisor reconciliation API client", () => {
  it("loads an OPEN preview with no-store, same-origin semantics and preserves authoritative fields", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(jsonResponse(previewResponse()));

    const result = await getVanDayReconciliation(dayId, { fetcher });

    expect(fetcher).toHaveBeenCalledWith(`/api/van-days/${dayId}/reconciliation`, expect.objectContaining({
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
    }));
    expect(result.data.status).toBe("PREVIEW");
    expect(result.data.vanDay.revision).toBe(3);
    expect(result.data.products[0]?.expectedQuantity).toBe(85);
    expect(result.data.expectedCashCents).toBe("1500");
    expect(result.data.customers[0]?.signedBalanceCents).toBe("0");
    expect(result.data.customers[0]?.excessPendingReviewTotalCents).toBe("0");
  });

  it("loads a CLOSED saved snapshot without substituting absent values", async () => {
    const saved = previewResponse({
      state: "CLOSED",
      status: "SAVED",
      countedCashCents: "1300",
      cashDifferenceCents: "-200",
      products: [{
        productId,
        name: "Water",
        unit: "bottle",
        openingQuantity: 100,
        soldQuantity: 15,
        expectedQuantity: 85,
        countedQuantity: 84,
        differenceQuantity: -1,
      }],
    });
    const fetcher = vi.fn().mockResolvedValueOnce(jsonResponse(saved));

    const result = await getVanDayReconciliation(dayId, { fetcher });

    expect(result.data.status).toBe("SAVED");
    expect(result.data.countedCashCents).toBe("1300");
    expect(result.data.cashDifferenceCents).toBe("-200");
    expect(result.data.products[0]?.differenceQuantity).toBe(-1);

    const missingExpectedValue = previewResponse();
    delete (missingExpectedValue.data as { expectedCashCents?: string }).expectedCashCents;
    const malformedFetcher = vi.fn().mockResolvedValueOnce(jsonResponse(missingExpectedValue));
    await expect(getVanDayReconciliation(dayId, { fetcher: malformedFetcher }))
      .rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it.each([
    ["wrong day identity", previewResponse({ id: otherDayId })],
    ["closed state with preview discriminator", previewResponse({ state: "CLOSED" })],
    ["duplicate loaded product", previewResponse({ products: [
      { productId, name: "Water", unit: "bottle", openingQuantity: 1, soldQuantity: 0, expectedQuantity: 1, countedQuantity: null, differenceQuantity: null },
      { productId, name: "Water duplicate", unit: "bottle", openingQuantity: 1, soldQuantity: 0, expectedQuantity: 1, countedQuantity: null, differenceQuantity: null },
    ] })],
  ])("rejects a preview with %s", async (_label, body) => {
    const fetcher = vi.fn().mockResolvedValueOnce(jsonResponse(body));
    await expect(getVanDayReconciliation(dayId, { fetcher }))
      .rejects.toMatchObject({ code: "INVALID_RESPONSE", status: 502 });
  });

  it.each([
    ["negative expected cash", { expectedCashCents: "-1" }],
    ["negative counted cash", { countedCashCents: "-1" }],
    ["negative zero difference", { cashDifferenceCents: "-0" }],
    ["negative zero customer balance", { customerSignedBalanceCents: "-0" }],
    ["negative opening balance", { openingBalanceCents: "-1" }],
  ])("rejects malformed preview money: %s", async (_label, invalid) => {
    const body = previewResponse();
    if ("expectedCashCents" in invalid) body.data.expectedCashCents = invalid.expectedCashCents;
    if ("countedCashCents" in invalid) body.data.countedCashCents = invalid.countedCashCents;
    if ("cashDifferenceCents" in invalid) body.data.cashDifferenceCents = invalid.cashDifferenceCents;
    if ("customerSignedBalanceCents" in invalid) body.data.customers[0]!.signedBalanceCents = invalid.customerSignedBalanceCents;
    if ("openingBalanceCents" in invalid) body.data.customers[0]!.openingBalanceCents = invalid.openingBalanceCents;
    await expect(getVanDayReconciliation(dayId, {
      fetcher: vi.fn().mockResolvedValueOnce(jsonResponse(body)),
    })).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("accepts nullable preview counts and valid customer credit balances", async () => {
    const body = previewResponse();
    body.data.customers[0]!.signedBalanceCents = "-500";
    const result = await getVanDayReconciliation(dayId, {
      fetcher: vi.fn().mockResolvedValueOnce(jsonResponse(body)),
    });
    expect(result.data.countedCashCents).toBeNull();
    expect(result.data.cashDifferenceCents).toBeNull();
    expect(result.data.customers[0]?.signedBalanceCents).toBe("-500");
  });

  it("accepts large canonical aggregate totals without applying a per-record limit", async () => {
    const body = previewResponse();
    body.data.expectedCashCents = "99999999999999999";
    body.data.customers[0]!.invoiceTotalCents = "99999999999999999";
    const result = await getVanDayReconciliation(dayId, {
      fetcher: vi.fn().mockResolvedValueOnce(jsonResponse(body)),
    });
    expect(result.data.expectedCashCents).toBe("99999999999999999");
    expect(result.data.customers[0]?.invoiceTotalCents).toBe("99999999999999999");
  });

  it("preserves structured preview errors and does not fabricate a zero snapshot", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(jsonResponse({
      success: false,
      error: { code: "NOT_FOUND", message: "The van day was not found.", retryable: false },
    }, 404));

    await expect(getVanDayReconciliation(dayId, { fetcher })).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
      message: "The van day was not found.",
    });
  });

  it("submits the exact close contract with CSRF and the caller's idempotency key", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ token: "csrf-test" }))
      .mockResolvedValueOnce(jsonResponse(closeResponse(), 201, { "Idempotency-Replayed": "false" }));

    const result = await closeVanDay(dayId, payload, requestKey, { fetcher });

    expect(fetcher).toHaveBeenNthCalledWith(2, `/api/van-days/${dayId}/close`, expect.objectContaining({
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      headers: expect.objectContaining({
        "X-CSRF-Token": "csrf-test",
        "Idempotency-Key": requestKey,
        "Content-Type": "application/json",
      }),
      body: JSON.stringify(payload),
    }));
    expect(result.data.data.cash).toEqual({ expectedCents: "1500", countedCents: "1500", differenceCents: "0" });
    expect(result.data.data.products[0]?.differenceQuantity).toBe(0);
    expect(result.replayed).toBe(false);
  });

  it.each([
    ["matching count", { ...closeResponse(), data: { ...closeResponse().data, cash: { expectedCents: "1500", countedCents: "1500", differenceCents: "0" }, products: [{ productId, countedQuantity: 85, expectedQuantity: 85, differenceQuantity: 0 }] } }],
    ["shortage", closeResponse({ expectedQuantity: 85, countedQuantity: 84, differenceQuantity: -1, expectedCents: "1500", countedCents: "1300", differenceCents: "-200" })],
    ["surplus", closeResponse({ expectedQuantity: 85, countedQuantity: 86, differenceQuantity: 1, expectedCents: "1500", countedCents: "1700", differenceCents: "200" })],
  ])("preserves authoritative close differences for a %s", async (_label, responseBody) => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ token: "csrf-test" }))
      .mockResolvedValueOnce(jsonResponse(responseBody, 201));
    const result = await closeVanDay(dayId, payload, requestKey, { fetcher });
    expect(result.data).toEqual(responseBody);
  });

  it("captures the validated body before asynchronous CSRF acquisition", async () => {
    let resolveCsrf!: (response: Response) => void;
    const csrfPending = new Promise<Response>((resolve) => { resolveCsrf = resolve; });
    const mutablePayload = structuredClone(payload);
    const fetcher = vi.fn()
      .mockReturnValueOnce(csrfPending)
      .mockResolvedValueOnce(jsonResponse(closeResponse(), 201));

    const pendingRequest = closeVanDay(dayId, mutablePayload, requestKey, { fetcher });
    mutablePayload.counts[0]!.countedQuantity = 1;
    resolveCsrf(jsonResponse({ token: "csrf-test" }));
    await pendingRequest;

    expect(fetcher.mock.calls[1]?.[1]?.body).toBe(JSON.stringify(payload));
  });

  it.each([
    ["incomplete counts", 422, "INCOMPLETE_COUNTS"],
    ["stale revision", 409, "STALE_REVISION"],
    ["closed day", 409, "DAY_CLOSED"],
    ["authorization failure", 403, "ROLE_FORBIDDEN"],
    ["validation failure", 422, "INVALID_AMOUNT"],
  ])("preserves the structured %s response as definitive", async (_label, status, code) => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ token: "csrf-test" }))
      .mockResolvedValueOnce(jsonResponse({ success: false, error: { code, message: "Rejected", retryable: false } }, status));
    await expect(closeVanDay(dayId, payload, requestKey, { fetcher })).rejects.toMatchObject({
      status,
      code,
      message: "Rejected",
      uncertain: false,
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("treats CSRF failure as pre-submission and preserves its structured error", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(jsonResponse({
      error: { code: "INVALID_CSRF_TOKEN", message: "CSRF rejected", retryable: false },
    }, 403));
    await expect(closeVanDay(dayId, payload, requestKey, { fetcher })).rejects.toMatchObject({
      status: 403,
      code: "INVALID_CSRF_TOKEN",
      message: "CSRF rejected",
      uncertain: false,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["network failure", () => Promise.reject(new TypeError("offline")), "NETWORK_ERROR"],
    ["abort after dispatch", () => Promise.reject(new DOMException("aborted", "AbortError")), "REQUEST_ABORTED"],
    ["ambiguous server failure", () => Promise.resolve(jsonResponse({ error: { code: "INTERNAL_ERROR", message: "Try later" } }, 500)), "INTERNAL_ERROR"],
    ["malformed success body", () => Promise.resolve(jsonResponse({ success: true }, 201)), "INVALID_RESPONSE"],
    ["wrong success status", () => Promise.resolve(jsonResponse(closeResponse(), 200)), "UNEXPECTED_STATUS"],
  ])("marks %s as uncertain without automatic retries", async (_label, closeResult, code) => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ token: "csrf-test" }))
      .mockImplementationOnce(closeResult);
    await expect(closeVanDay(dayId, payload, requestKey, { fetcher })).rejects.toMatchObject({ uncertain: true, code });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["negative expected cash", { expectedCents: "-1" }],
    ["negative counted cash", { countedCents: "-1" }],
    ["negative zero difference", { differenceCents: "-0" }],
  ])("treats a successful POST with %s as uncertain", async (_label, invalidCash) => {
    const body = closeResponse();
    body.data.cash = { ...body.data.cash, ...invalidCash };
    const fetcher = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ token: "csrf-test" }))
      .mockResolvedValueOnce(jsonResponse(body, 201));
    await expect(closeVanDay(dayId, payload, requestKey, { fetcher }))
      .rejects.toMatchObject({ code: "INVALID_RESPONSE", uncertain: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("treats a valid close response for a different van day as uncertain", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ token: "csrf-test" }))
      .mockResolvedValueOnce(jsonResponse(closeResponse({ id: otherDayId }), 201));
    await expect(closeVanDay(dayId, payload, requestKey, { fetcher })).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
      uncertain: true,
    });
  });

  it("rejects invalid UUIDs and payloads before any network request", async () => {
    const fetcher = vi.fn();
    await expect(closeVanDay("bad-day-id", payload, requestKey, { fetcher })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(closeVanDay(dayId, payload, "bad-key", { fetcher })).rejects.toMatchObject({ code: "INVALID_IDEMPOTENCY_KEY" });
    await expect(closeVanDay(dayId, { ...payload, countedCashCents: "-1" }, requestKey, { fetcher }))
      .rejects.toMatchObject({ status: 422, code: "INVALID_AMOUNT" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("supervisor closing operation receipt recovery", () => {
  it("confirms only a matching actor-scoped close receipt", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(jsonResponse(receiptResponse()));
    const result = await recoverVanDayClose(dayId, requestKey, fetcher);

    expect(fetcher).toHaveBeenCalledWith(`/api/operations/${requestKey}`, expect.objectContaining({
      method: "GET", cache: "no-store", credentials: "same-origin",
    }));
    expect(result).toEqual({ status: "confirmed", response: closeResponse() });
  });

  it.each([
    ["wrong key", receiptResponse({ key: otherRequestKey })],
    ["wrong route", receiptResponse({ route: "POST /api/van-days/{id}/open" })],
    ["wrong original status", receiptResponse({ originalStatus: 200 })],
    ["wrong van-day ID", receiptResponse({ originalResponse: closeResponse({ id: otherDayId }) })],
    ["invalid closing response", receiptResponse({ originalResponse: { success: true, data: {} } })],
    ["negative-zero close amount", receiptResponse({ originalResponse: closeResponse({ differenceCents: "-0" }) })],
    ["negative counted amount", receiptResponse({ originalResponse: closeResponse({ countedCents: "-1" }) })],
  ])("leaves recovery unresolved for a receipt with %s", async (_label, body) => {
    const fetcher = vi.fn().mockResolvedValueOnce(jsonResponse(body));
    await expect(recoverVanDayClose(dayId, requestKey, fetcher)).resolves.toMatchObject({
      status: "unresolved",
      reason: "invalid_receipt",
      error: { code: "INVALID_OPERATION_RECEIPT", uncertain: true },
    });
  });

  it.each([
    ["missing", 404, "OPERATION_NOT_FOUND", "missing"],
    ["unfinished", 409, "OPERATION_NOT_FINALIZED", "not_finalized"],
  ] as const)("does not treat a %s receipt as proof of failure", async (_label, status, code, reason) => {
    const fetcher = vi.fn().mockResolvedValueOnce(jsonResponse({ error: { code, message: "Not confirmed" } }, status));
    await expect(recoverVanDayClose(dayId, requestKey, fetcher)).resolves.toMatchObject({ status: "unresolved", reason });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps authorization failures unresolved and does not submit a mutation during recovery", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(jsonResponse({ error: { code: "ROLE_FORBIDDEN", message: "Forbidden" } }, 403));
    await expect(recoverVanDayClose(dayId, requestKey, fetcher)).resolves.toMatchObject({
      status: "unresolved",
      reason: "lookup_failed",
      error: { status: 403, code: "ROLE_FORBIDDEN", uncertain: true },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[0]).toBe(`/api/operations/${requestKey}`);
  });
});
