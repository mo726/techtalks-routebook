import { describe, expect, it, vi } from "vitest";

import {
  correctInvoice,
  recoverInvoiceCorrection,
} from "./client";

const invoiceId = "11111111-1111-4111-8111-111111111111";
const lineId = "22222222-2222-4222-8222-222222222222";
const requestKey = "33333333-3333-4333-8333-333333333333";
const otherRequestKey = "44444444-4444-4444-8444-444444444444";
const correctionId = "55555555-5555-4555-8555-555555555555";

const correctionInput = {
  lineId,
  newQuantity: 15,
  expectedInvoiceVersion: 2,
  reason: "Quantity was entered incorrectly",
};

const correctionResponse = {
  success: true,
  data: {
    correctionId,
    invoiceVersion: 3,
    invoiceTotalCents: "1500",
    invoiceBalanceCents: "-500",
    availableQuantity: 85,
    totalPaidCents: "2000",
    outstandingCents: "0",
    excessPaymentCents: "500",
    reviewRequired: true,
  },
};

const correctedInvoiceDetails = {
  success: true,
  data: {
    invoice: {
      id: invoiceId,
      number: "12",
      version: 3,
      createdAt: "2026-12-01T10:00:00.000Z",
    },
    vanDay: {
      id: "66666666-6666-4666-8666-666666666666",
      vanCode: "VAN-01",
      businessDate: "2026-12-01",
      state: "OPEN",
    },
    visit: {
      id: "77777777-7777-4777-8777-777777777777",
      customerName: "Cedar Market",
    },
    lines: [
      {
        id: lineId,
        productName: "Water",
        unit: "bottle",
        quantity: 15,
        unitPriceCents: "100",
        lineTotalCents: "1500",
      },
    ],
    payments: [],
    corrections: [
      {
        id: correctionId,
        productName: "Water",
        oldQuantity: 20,
        newQuantity: 15,
        reason: correctionInput.reason,
        correctedAt: "2026-12-01T12:00:00.000Z",
        correctedBy: "Supervisor",
      },
    ],
    totals: {
      totalCents: "1500",
      paidCents: "2000",
      outstandingCents: "0",
      excessPaymentCents: "500",
      reviewRequired: true,
    },
  },
};

function successFetcher() {
  return vi.fn()
    .mockResolvedValueOnce(Response.json({ token: "csrf-token" }))
    .mockResolvedValueOnce(Response.json(correctionResponse));
}

function receipt(overrides: Record<string, unknown> = {}) {
  return {
    success: true,
    data: {
      requestKey,
      methodRoute: "POST /api/invoices/{id}/corrections",
      originalStatus: 200,
      originalResponse: correctionResponse,
      createdAt: "2026-12-01T12:00:00.000Z",
      ...overrides,
    },
  };
}

describe("correctInvoice", () => {
  it("posts the exact request to the correction endpoint with CSRF and caller key", async () => {
    const fetcher = successFetcher();

    await expect(
      correctInvoice(invoiceId, correctionInput, requestKey, fetcher),
    ).resolves.toEqual(correctionResponse);

    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      `/api/invoices/${invoiceId}/corrections`,
      expect.objectContaining({
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": requestKey,
          "X-CSRF-Token": "csrf-token",
        },
        body: JSON.stringify(correctionInput),
      }),
    );
  });

  it("encodes the invoice ID in the endpoint URL", async () => {
    const fetcher = successFetcher();
    await correctInvoice("invoice/id", correctionInput, requestKey, fetcher);
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      "/api/invoices/invoice%2Fid/corrections",
      expect.any(Object),
    );
  });

  it("validates the correction response contract", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ token: "csrf-token" }))
      .mockResolvedValueOnce(Response.json({ success: true, data: {} }));

    await expect(
      correctInvoice(invoiceId, correctionInput, requestKey, fetcher),
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE", uncertain: true });
  });

  it.each([
    [401, "UNAUTHENTICATED", false],
    [400, "INVALID_REQUEST_BODY", false],
    [403, "STAFF_PROFILE_INACTIVE", false],
    [403, "INVALID_CSRF_TOKEN", false],
    [403, "FORBIDDEN", false],
    [403, "ROLE_FORBIDDEN", false],
    [404, "NOT_FOUND", false],
    [409, "DAY_NOT_OPEN", false],
    [409, "STALE_VERSION", false],
    [409, "INSUFFICIENT_STOCK", false],
    [409, "DAY_CLOSED", false],
    [422, "NO_CHANGE", false],
    [422, "INVALID_REQUEST", false],
    [422, "INVALID_IDEMPOTENCY_KEY", false],
    [500, "INTERNAL_ERROR", true],
    [503, "DATABASE_UNAVAILABLE", true],
  ])("surfaces structured API error %s %s", async (status, code, uncertain) => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ token: "csrf-token" }))
      .mockResolvedValueOnce(Response.json(
        { success: false, error: { code, message: `Error ${code}`, retryable: status === 503 } },
        { status },
      ));

    await expect(
      correctInvoice(invoiceId, correctionInput, requestKey, fetcher),
    ).rejects.toMatchObject({ status, code, uncertain, retryable: status === 503 });
  });

  it("does not send a mutation when the supplied key or request is invalid", async () => {
    const fetcher = vi.fn();

    await expect(
      correctInvoice(invoiceId, correctionInput, "invalid", fetcher),
    ).rejects.toMatchObject({ code: "INVALID_IDEMPOTENCY_KEY", uncertain: false });
    await expect(
      correctInvoice(invoiceId, { ...correctionInput, newQuantity: 0 }, requestKey, fetcher),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST", uncertain: false });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("treats CSRF acquisition failure as a definite pre-send failure", async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new Error("offline"));

    await expect(
      correctInvoice(invoiceId, correctionInput, requestKey, fetcher),
    ).rejects.toMatchObject({ code: "NETWORK_ERROR", uncertain: false });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("marks network failures and timeouts as uncertain", async () => {
    const offline = vi.fn()
      .mockResolvedValueOnce(Response.json({ token: "csrf-token" }))
      .mockRejectedValueOnce(new Error("offline"));
    await expect(
      correctInvoice(invoiceId, correctionInput, requestKey, offline),
    ).rejects.toMatchObject({ code: "NETWORK_ERROR", uncertain: true });

    const timeoutError = Object.assign(new Error("timed out"), { name: "TimeoutError" });
    const timeout = vi.fn()
      .mockResolvedValueOnce(Response.json({ token: "csrf-token" }))
      .mockRejectedValueOnce(timeoutError);
    await expect(
      correctInvoice(invoiceId, correctionInput, requestKey, timeout),
    ).rejects.toMatchObject({ code: "TIMEOUT", uncertain: true });
  });

  it("marks malformed post responses as uncertain", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ token: "csrf-token" }))
      .mockResolvedValueOnce(new Response("not json", { status: 200 }));

    await expect(
      correctInvoice(invoiceId, correctionInput, requestKey, fetcher),
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE", uncertain: true });
  });

  it("retries only when called again with the same key and unchanged payload", async () => {
    const input = { ...correctionInput, reason: "  Quantity was entered incorrectly  " };
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ token: "csrf-token" }))
      .mockResolvedValueOnce(Response.json(correctionResponse))
      .mockResolvedValueOnce(Response.json({ token: "csrf-token" }))
      .mockResolvedValueOnce(Response.json(correctionResponse));

    await correctInvoice(invoiceId, input, requestKey, fetcher);
    await correctInvoice(invoiceId, input, requestKey, fetcher);

    const firstPost = fetcher.mock.calls[1];
    const secondPost = fetcher.mock.calls[3];
    expect(firstPost[1]).toMatchObject({
      headers: expect.objectContaining({ "Idempotency-Key": requestKey }),
      body: JSON.stringify(input),
    });
    expect(secondPost[1]).toMatchObject({
      headers: expect.objectContaining({ "Idempotency-Key": requestKey }),
      body: JSON.stringify(input),
    });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
});

describe("recoverInvoiceCorrection", () => {
  it("accepts a matching receipt only after the correction appears on that invoice", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json(receipt()))
      .mockResolvedValueOnce(Response.json(correctedInvoiceDetails));

    await expect(
      recoverInvoiceCorrection(invoiceId, requestKey, fetcher),
    ).resolves.toEqual({ status: "confirmed", response: correctionResponse });
    expect(fetcher).toHaveBeenNthCalledWith(
      1,
      `/api/operations/${requestKey}`,
      expect.objectContaining({ method: "GET", cache: "no-store" }),
    );
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      `/api/invoices/${invoiceId}`,
      expect.objectContaining({ method: "GET", cache: "no-store" }),
    );
  });

  it("treats a missing receipt as unresolved", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(
      { error: { code: "OPERATION_NOT_FOUND", message: "Missing" } },
      { status: 404 },
    ));

    await expect(
      recoverInvoiceCorrection(invoiceId, requestKey, fetcher),
    ).resolves.toEqual({ status: "unresolved", reason: "missing" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps an unfinished receipt unresolved", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(
      { error: { code: "OPERATION_NOT_FINALIZED", message: "Pending" } },
      { status: 409 },
    ));

    await expect(
      recoverInvoiceCorrection(invoiceId, requestKey, fetcher),
    ).resolves.toEqual({ status: "unresolved", reason: "not_finalized" });
  });

  it.each([
    ["wrong request key", { requestKey: otherRequestKey }],
    ["wrong method route", { methodRoute: "POST /api/invoices/{id}/payments" }],
    ["wrong original status", { originalStatus: 201 }],
    ["invalid correction body", { originalResponse: { success: true, data: {} } }],
  ])("rejects %s", async (_description, overrides) => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(receipt(overrides)));

    const result = await recoverInvoiceCorrection(invoiceId, requestKey, fetcher);

    expect(result).toMatchObject({ status: "unresolved", reason: "invalid_receipt" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not accept a valid correction receipt for a different invoice", async () => {
    const otherInvoice = {
      ...correctedInvoiceDetails,
      data: {
        ...correctedInvoiceDetails.data,
        corrections: [],
      },
    };
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json(receipt()))
      .mockResolvedValueOnce(Response.json(otherInvoice));

    await expect(
      recoverInvoiceCorrection(invoiceId, requestKey, fetcher),
    ).resolves.toMatchObject({ status: "unresolved", reason: "invalid_receipt" });
  });

  it("leaves the outcome unresolved if invoice verification cannot complete", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json(receipt()))
      .mockRejectedValueOnce(new Error("offline"));

    const result = await recoverInvoiceCorrection(invoiceId, requestKey, fetcher);

    expect(result).toMatchObject({ status: "unresolved", reason: "lookup_failed" });
    expect((result as Extract<typeof result, { status: "unresolved" }>).error)
      .toMatchObject({ uncertain: true });
  });
});
