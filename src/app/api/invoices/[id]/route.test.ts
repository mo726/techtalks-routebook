// @vitest-environment node
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireStaff } from "@/lib/auth/require-staff";
import { getPool } from "@/lib/db/pool";
import { GET } from "./route";

vi.mock("@/lib/auth/require-staff");
vi.mock("@/lib/db/pool", () => ({
  getPool: vi.fn(),
}));

const driverId = "11111111-1111-4111-8111-111111111111";
const supervisorId = "33333333-3333-4333-8333-333333333333";
const invoiceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const secondInvoiceId = "99999999-9999-4999-8999-999999999999";
const visitId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const dayId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const lineId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const paymentId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const correctionId = "ffffffff-ffff-4fff-8fff-ffffffffffff";

const query = vi.fn();

const invoiceRow = {
  invoice_id: invoiceId,
  invoice_number: "1",
  invoice_version: 2,
  invoice_created_at: "2026-12-01T10:00:00.000Z",
  day_id: dayId,
  van_code: "VAN-01",
  business_date: "2026-12-01",
  day_state: "OPEN",
  visit_id: visitId,
  customer_name: "Cedar Market",
  lines: [
    {
      id: lineId,
      productName: "Water",
      unit: "bottle",
      quantity: 20,
      unitPriceCents: "100",
      lineTotalCents: "2000",
    },
  ],
  payments: [
    {
      id: paymentId,
      amountCents: "1500",
      receivedAt: "2026-12-01T11:00:00.000Z",
      receivedBy: "Driver A",
    },
  ],
  corrections: [
    {
      id: correctionId,
      productName: "Water",
      oldQuantity: 20,
      newQuantity: 15,
      reason: "Only 15 bottles delivered",
      correctedAt: "2026-12-01T12:00:00.000Z",
      correctedBy: "Supervisor",
    },
  ],
};

function getInvoice(id = invoiceId) {
  return GET(
    new Request(`https://routebook.test/api/invoices/${id}`),
    { params: Promise.resolve({ id }) },
  );
}

describe("GET /api/invoices/{id}", () => {
  beforeEach(() => {
    vi.resetAllMocks();

    vi.mocked(requireStaff).mockResolvedValue({
      ok: true,
      profile: {
        id: driverId,
        displayName: "Driver A",
        role: "DRIVER",
        active: true,
      },
    });

    query.mockResolvedValue({ rows: [invoiceRow] });
    vi.mocked(getPool).mockReturnValue({ query } as never);
  });

  it("returns invoice details for the authenticated driver", async () => {
    const response = await getInvoice();

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");

    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: {
        invoice: {
          id: invoiceId,
          number: "1",
          version: 2,
        },
        visit: {
          id: visitId,
          customerName: "Cedar Market",
        },
        lines: [
          {
            productName: "Water",
            quantity: 20,
            unitPriceCents: "100",
            lineTotalCents: "2000",
          },
        ],
        payments: [
          {
            amountCents: "1500",
            receivedBy: "Driver A",
          },
        ],
        corrections: [
          {
            oldQuantity: 20,
            newQuantity: 15,
            correctedBy: "Supervisor",
          },
        ],
        totals: {
          totalCents: "2000",
          paidCents: "1500",
          outstandingCents: "500",
          excessPaymentCents: "0",
          reviewRequired: false,
        },
      },
    });

    expect(requireStaff).toHaveBeenCalledWith(["DRIVER", "SUPERVISOR"]);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("($3 = 'SUPERVISOR' OR day.driver_id = $2)"),
      [invoiceId, driverId, "DRIVER"],
    );
  });

  it("allows an active supervisor to retrieve invoices assigned to different drivers in this deployment", async () => {
    vi.mocked(requireStaff).mockResolvedValue({
      ok: true,
      profile: {
        id: supervisorId,
        displayName: "Supervisor",
        role: "SUPERVISOR",
        active: true,
      },
    });
    query.mockImplementation(async (_sql: string, values: unknown[]) => ({
      rows: [{
        ...invoiceRow,
        invoice_id: values[0],
        day_id: values[0] === invoiceId ? dayId : "77777777-7777-4777-8777-777777777777",
      }],
    }));

    const first = await getInvoice(invoiceId);
    const second = await getInvoice(secondInvoiceId);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.headers.get("Cache-Control")).toBe("private, no-store");
    expect(second.headers.get("Cache-Control")).toBe("private, no-store");
    expect(requireStaff).toHaveBeenCalledWith(["DRIVER", "SUPERVISOR"]);
    expect(query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("($3 = 'SUPERVISOR' OR day.driver_id = $2)"),
      [invoiceId, supervisorId, "SUPERVISOR"],
    );
    expect(query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("($3 = 'SUPERVISOR' OR day.driver_id = $2)"),
      [secondInvoiceId, supervisorId, "SUPERVISOR"],
    );
  });

  it("denies a driver access to another driver's invoice", async () => {
    query.mockResolvedValue({ rows: [] });

    const response = await getInvoice(secondInvoiceId);

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: "NOT_FOUND" },
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("($3 = 'SUPERVISOR' OR day.driver_id = $2)"),
      [secondInvoiceId, driverId, "DRIVER"],
    );
  });

  it("rejects unauthenticated access", async () => {
    vi.mocked(requireStaff).mockResolvedValue({
      ok: false,
      response: NextResponse.json(
        { success: false, error: { code: "UNAUTHENTICATED" } },
        { status: 401 },
      ),
    });

    const response = await getInvoice();

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: "UNAUTHENTICATED" },
    });
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects an inactive staff profile", async () => {
    vi.mocked(requireStaff).mockResolvedValue({
      ok: false,
      response: NextResponse.json(
        { success: false, error: { code: "STAFF_PROFILE_INACTIVE" } },
        { status: 403 },
      ),
    });

    const response = await getInvoice();

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: "STAFF_PROFILE_INACTIVE" },
    });
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects an invalid invoice ID", async () => {
    const response = await getInvoice("invalid");

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: "INVALID_REQUEST" },
    });
    expect(query).not.toHaveBeenCalled();
  });

  it("returns 404 when the invoice does not belong to the driver or does not exist", async () => {
    query.mockResolvedValue({ rows: [] });

    const response = await getInvoice();

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: "NOT_FOUND" },
    });
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("returns 404 when a supervisor requests a missing invoice", async () => {
    vi.mocked(requireStaff).mockResolvedValue({
      ok: true,
      profile: {
        id: supervisorId,
        displayName: "Supervisor",
        role: "SUPERVISOR",
        active: true,
      },
    });
    query.mockResolvedValue({ rows: [] });

    const response = await getInvoice();

    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: "NOT_FOUND" },
    });
  });

  it("reports excess payment as pending supervisor review", async () => {
    query.mockResolvedValue({
      rows: [
        {
          ...invoiceRow,
          lines: [
            {
              ...invoiceRow.lines[0],
              quantity: 15,
              lineTotalCents: "1500",
            },
          ],
          payments: [
            {
              ...invoiceRow.payments[0],
              amountCents: "2000",
            },
          ],
          corrections: [],
        },
      ],
    });

    const response = await getInvoice();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: {
        totals: {
          totalCents: "1500",
          paidCents: "2000",
          outstandingCents: "0",
          excessPaymentCents: "500",
          reviewRequired: true,
        },
      },
    });
  });

  it("returns a generic error when the database query fails", async () => {
    query.mockRejectedValue(new Error("Private database details"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await getInvoice();

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "Invoice details could not be loaded.",
        retryable: false,
        requestId: expect.any(String),
      },
    });
  });
});
