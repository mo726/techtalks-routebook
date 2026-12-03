// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

import { requireStaff } from "@/lib/auth/require-staff";
import {
  ClosingError,
  getReconciliation,
} from "@/lib/reconciliation/postgres-reconciliation";
import { GET } from "./route";

vi.mock("@/lib/auth/require-staff", () => ({ requireStaff: vi.fn() }));
vi.mock("@/lib/reconciliation/postgres-reconciliation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/reconciliation/postgres-reconciliation")>();
  return { ...actual, getReconciliation: vi.fn() };
});

const dayId = "33333333-3333-4333-8333-333333333333";
const productId = "55555555-5555-4555-8555-555555555555";
const customerId = "66666666-6666-4666-8666-666666666666";

const snapshot = {
  vanDay: {
    id: dayId,
    van_code: "VAN-01",
    business_date: "2026-11-22",
    state: "OPEN" as const,
    revision: 3,
  },
  status: "PREVIEW" as const,
  products: [
    {
      productId,
      name: "Bottles",
      unit: "bottle",
      openingQuantity: 100,
      soldQuantity: 15,
      expectedQuantity: 85,
    },
  ],
  expectedCashCents: 1500n,
  countedCashCents: null,
  countedByProduct: null,
  customers: [
    {
      customerId,
      displayName: "Cedar Market",
      openingBalanceCents: 3000n,
      invoiceTotalCents: 2000n,
      paidCents: 1500n,
      signedBalanceCents: 3500n,
      invoiceOutstandingTotalCents: 500n,
      excessPendingReviewTotalCents: 0n,
      reviewRequired: false,
    },
  ],
};

function context(id = dayId) {
  return { params: Promise.resolve({ id }) };
}

describe("GET /api/van-days/{id}/reconciliation", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetAllMocks();
    consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(requireStaff).mockResolvedValue({
      ok: true,
      profile: {
        id: "11111111-1111-4111-8111-111111111111",
        displayName: "Supervisor A",
        role: "SUPERVISOR",
        active: true,
      },
    });
    vi.mocked(getReconciliation).mockResolvedValue(snapshot);
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it("returns a single-snapshot preview to a supervisor", async () => {
    const response = await GET(new Request("https://routebook.test/api/van-days/x/reconciliation"), context());

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: {
        status: "PREVIEW",
        expectedCashCents: "1500",
        countedCashCents: null,
        products: [{ productId, expectedQuantity: 85, countedQuantity: null }],
        customers: [{ customerId, reviewRequired: false }],
      },
    });
    expect(getReconciliation).toHaveBeenCalledWith({ vanDayId: dayId });
  });

  it("rejects drivers and invalid day IDs", async () => {
    vi.mocked(requireStaff).mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: { code: "ROLE_FORBIDDEN" } }, { status: 403 }),
    });
    expect((await GET(new Request("https://routebook.test"), context())).status).toBe(403);

    vi.mocked(requireStaff).mockResolvedValue({
      ok: true,
      profile: {
        id: "11111111-1111-4111-8111-111111111111",
        displayName: "Supervisor A",
        role: "SUPERVISOR",
        active: true,
      },
    });
    const response = await GET(new Request("https://routebook.test"), context("not-a-uuid"));
    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: "INVALID_REQUEST" },
    });
    expect(getReconciliation).not.toHaveBeenCalled();
  });

  it("maps a missing day and hides unexpected failures", async () => {
    vi.mocked(getReconciliation).mockRejectedValueOnce(new ClosingError("NOT_FOUND"));
    const missing = await GET(new Request("https://routebook.test"), context());
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toMatchObject({
      error: { code: "NOT_FOUND" },
    });

    vi.mocked(getReconciliation).mockRejectedValueOnce(new Error("db down"));
    const failed = await GET(new Request("https://routebook.test"), context());
    expect(failed.status).toBe(500);
    await expect(failed.json()).resolves.toMatchObject({
      error: { code: "INTERNAL_ERROR", requestId: expect.any(String) },
    });
  });
});
