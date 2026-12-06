
import { describe, expect, it, vi } from "vitest";
import {
  ApiClientError,
  getCustomerAccount,
  getInvoiceDetails,
  createDriverSale,
  getDriverStock,
  getDriverVisits,
} from "./client";

const responseBody = {
  success: true,
  data: {
    vanDay: {
      id: "11111111-1111-4111-8111-111111111111",
      vanCode: "VAN-01",
      businessDate: "2026-11-22",
      state: "OPEN",
      revision: 1,
    },
    visits: [
      {
        id: "22222222-2222-4222-8222-222222222222",
        position: 1,
        customer: {
          id: "33333333-3333-4333-8333-333333333333",
          name: "Cedar Market",
          location: "Beirut",
        },
        invoice: null,
      },
    ],
  },
};

describe("getDriverVisits", () => {
  it("requests a private no-store response and validates its shape", async () => {
    const fetcher = vi.fn(async () => Response.json(responseBody));

    await expect(getDriverVisits(undefined, fetcher)).resolves.toEqual(
      responseBody,
    );
    expect(fetcher).toHaveBeenCalledWith(
      "/api/driver/visits",
      expect.objectContaining({
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
      }),
    );
  });

  describe("getCustomerAccount", () => {
    const accountPayload = {
      success: true,
      data: {
        customerName: "Cedar Market",
        customerLocation: "Beirut",
        openingBalanceCents: "3000",
        signedBalanceCents: "3000",
        invoiceOutstandingTotalCents: "0",
        excessPendingReviewTotalCents: "0",
        reviewRequired: false,
        balanceLabel: null,
        invoices: [],
        nextInvoiceCursor: null,
        payments: [],
        nextPaymentCursor: null,
        openingBalanceSource: "Verified paper ledger",
        openingBalanceVerifiedBy: "99999999-9999-4999-8999-999999999999",
        openingBalanceVerifiedByName: "Supervisor One",
        openingBalanceVerifiedAt: "2026-11-20T09:00:00.000Z",
      },
    };

    it("requests only the selected history cursor and validates the account response", async () => {
      const fetcher = vi.fn(async () => Response.json(accountPayload));

      await expect(
        getCustomerAccount("22222222-2222-4222-8222-222222222222", {
          invoiceCursor: "invoice-cursor",
        }, fetcher),
      ).resolves.toEqual(accountPayload);
      expect(fetcher).toHaveBeenCalledWith(
        "/api/customers/22222222-2222-4222-8222-222222222222/account?invoiceCursor=invoice-cursor",
        expect.objectContaining({ method: "GET", cache: "no-store" }),
      );
    });

    it("surfaces account 404 errors and rejects malformed responses", async () => {
      const missing = vi.fn(async () =>
        Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 }),
      );
      await expect(
        getCustomerAccount("22222222-2222-4222-8222-222222222222", {}, missing),
      ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

      const malformed = vi.fn(async () => Response.json({ success: true, data: {} }));
      await expect(
        getCustomerAccount("22222222-2222-4222-8222-222222222222", {}, malformed),
      ).rejects.toBeInstanceOf(ApiClientError);
    });
  });

  describe("getDriverStock", () => {
    it("requests and validates the current driver's stock", async () => {
      const payload = {
        success: true,
        data: {
          vanDay: null,
          stock: [
            {
              product: {
                id: "44444444-4444-4444-8444-444444444444",
                name: "Water",
                unit: "bottle",
                unitPriceCents: 150,
              },
              openingQuantity: 100,
              availableQuantity: 85,
            },
          ],
        },
      };
      const fetcher = vi.fn(async () => Response.json(payload));

      await expect(getDriverStock(undefined, fetcher)).resolves.toEqual(payload);
      expect(fetcher).toHaveBeenCalledWith(
        "/api/driver/stock",
        expect.objectContaining({ cache: "no-store" }),
      );
    });

    it("reports failed stock reads instead of using an empty fallback", async () => {
      const fetcher = vi.fn(async () =>
        Response.json(
          { error: { code: "DATABASE_UNAVAILABLE" } },
          { status: 503 },
        ),
      );

      await expect(getDriverStock(undefined, fetcher)).rejects.toMatchObject({
        status: 503,
        code: "DATABASE_UNAVAILABLE",
      });
    });
  });

  it("surfaces API errors without treating them as empty visits", async () => {
    const fetcher = vi.fn(async () =>
      Response.json({ error: { code: "UNAUTHENTICATED" } }, { status: 401 }),
    );

    await expect(getDriverVisits(undefined, fetcher)).rejects.toMatchObject({
      status: 401,
      code: "UNAUTHENTICATED",
    });
  });

  it("rejects malformed success payloads", async () => {
    const fetcher = vi.fn(async () =>
      Response.json({ success: true, data: { visits: [] } }),
    );

    await expect(getDriverVisits(undefined, fetcher)).rejects.toBeInstanceOf(
      ApiClientError,
    );
  });

  it("normalizes network errors for the page", async () => {
    const fetcher = vi.fn(async () => {
      throw new Error("offline");
    });

    await expect(getDriverVisits(undefined, fetcher)).rejects.toMatchObject({
      status: 0,
      code: "NETWORK_ERROR",
    });
  });

  it("sends sales with a CSRF token and an idempotency header", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ token: "csrf-token" }))
      .mockResolvedValueOnce(
        Response.json({
          success: true,
          data: {
            invoice: {
              id: "55555555-5555-4555-8555-555555555555",
              number: "12",
            },
            sale: {
              productId: "44444444-4444-4444-8444-444444444444",
              quantity: 2,
              unitPriceCents: 150,
              totalCents: 300,
            },
          },
        }),
      );

    await expect(
      createDriverSale(
        {
          visitId: "22222222-2222-4222-8222-222222222222",
          productId: "44444444-4444-4444-8444-444444444444",
          quantity: 2,
          requestKey: "33333333-3333-4333-8333-333333333333",
        },
        fetcher,
      ),
    ).resolves.toMatchObject({ success: true });

    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      "/api/driver/sales",
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-CSRF-Token": "csrf-token",
          "Idempotency-Key": "33333333-3333-4333-8333-333333333333",
        }),
        body: JSON.stringify({
          visitId: "22222222-2222-4222-8222-222222222222",
          productId: "44444444-4444-4444-8444-444444444444",
          quantity: 2,
        }),
      }),
    );
  });
});

describe("getInvoiceDetails", () => {
  const invoiceId = "55555555-5555-4555-8555-555555555555";

  const payload = {
    success: true,
    data: {
      invoice: {
        id: invoiceId,
        number: "12",
        version: 2,
        createdAt: "2026-11-22T10:00:00.000Z",
      },
      vanDay: {
        id: "11111111-1111-4111-8111-111111111111",
        vanCode: "VAN-01",
        businessDate: "2026-11-22",
        state: "OPEN",
      },
      visit: {
        id: "22222222-2222-4222-8222-222222222222",
        customerName: "Cedar Market",
      },
      lines: [
        {
          id: "66666666-6666-4666-8666-666666666666",
          productName: "Water",
          unit: "bottle",
          quantity: 20,
          unitPriceCents: "100",
          lineTotalCents: "2000",
        },
      ],
      payments: [
        {
          id: "77777777-7777-4777-8777-777777777777",
          amountCents: "1500",
          receivedAt: "2026-11-22T10:30:00.000Z",
          receivedBy: "Driver",
        },
      ],
      corrections: [],
      totals: {
        totalCents: "2000",
        paidCents: "1500",
        outstandingCents: "500",
        excessPaymentCents: "0",
        reviewRequired: false,
      },
    },
  };

  it("requests and validates invoice details", async () => {
    const fetcher = vi.fn(async () => Response.json(payload));

    await expect(
      getInvoiceDetails(invoiceId, undefined, fetcher),
    ).resolves.toEqual(payload);

    expect(fetcher).toHaveBeenCalledWith(
      `/api/invoices/${invoiceId}`,
      expect.objectContaining({
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      }),
    );
  });

  it("encodes the invoice ID in the request URL", async () => {
    const fetcher = vi.fn(async () => Response.json(payload));

    await getInvoiceDetails("invoice/id", undefined, fetcher);

    expect(fetcher).toHaveBeenCalledWith(
      "/api/invoices/invoice%2Fid",
      expect.any(Object),
    );
  });

  it("surfaces API errors", async () => {
    const fetcher = vi.fn(async () =>
      Response.json(
        { error: { code: "NOT_FOUND" } },
        { status: 404 },
      ),
    );

    await expect(
      getInvoiceDetails(invoiceId, undefined, fetcher),
    ).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
  });

  it("rejects malformed invoice details", async () => {
    const fetcher = vi.fn(async () =>
      Response.json({ success: true, data: { invoice: {} } }),
    );

    await expect(
      getInvoiceDetails(invoiceId, undefined, fetcher),
    ).rejects.toMatchObject({
      status: 502,
      code: "INVALID_RESPONSE",
    });
  });

  it("normalizes network errors", async () => {
    const fetcher = vi.fn(async () => {
      throw new Error("offline");
    });

    await expect(
      getInvoiceDetails(invoiceId, undefined, fetcher),
    ).rejects.toMatchObject({
      status: 0,
      code: "NETWORK_ERROR",
    });
  });
});
