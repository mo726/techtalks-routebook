// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getPool } from "@/lib/db/pool";
import { requireStaffForApi, validateCsrfForApi } from "@/lib/api/route-utils";
import { POST } from "./route";

vi.mock("@/lib/api/route-utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/route-utils")>();
  return {
    ...actual,
    requireStaffForApi: vi.fn(),
    validateCsrfForApi: vi.fn(),
  };
});
vi.mock("@/lib/db/pool", () => ({ getPool: vi.fn() }));

const customerId = "22222222-2222-4222-8222-222222222222";
const actorId = "11111111-1111-4111-8111-111111111111";
const requestKey = "33333333-3333-4333-8333-333333333333";
const sourceReference = "Ledger page 12";
const query = vi.fn();

function makeRequest() {
  return new NextRequest(
    `https://routebook.test/api/customers/${customerId}/opening-balance`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": requestKey,
      },
      body: JSON.stringify({
        amountCents: "3000",
        sourceReference,
        verified: true,
      }),
    },
  );
}

describe("POST /api/customers/{id}/opening-balance", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    query.mockReset();
    query.mockImplementation(async (sql: string) => {
      if (sql.startsWith("INSERT INTO routebook.operations")) {
        return { rows: [{ id: "44444444-4444-4444-8444-444444444444" }], rowCount: 1 };
      }
      if (sql.startsWith("SELECT role, active")) {
        return { rows: [{ role: "SUPERVISOR", active: true }], rowCount: 1 };
      }
      if (sql.includes("opening_balance_verified_at IS NOT NULL")) {
        return { rows: [{ verified: false }], rowCount: 1 };
      }
      if (sql.includes("JOIN routebook.invoices")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.startsWith("UPDATE routebook.customers")) {
        return {
          rows: [{
            amountCents: "3000",
            sourceReference,
            verifiedBy: actorId,
            verifiedAt: "2026-12-03T10:00:00.000000Z",
          }],
          rowCount: 1,
        };
      }
      if (sql.startsWith("UPDATE routebook.operations")) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: null };
    });

    vi.mocked(requireStaffForApi).mockResolvedValue({
      ok: true,
      profile: {
        id: actorId,
        displayName: "Supervisor A",
        role: "SUPERVISOR",
        active: true,
      },
    });
    vi.mocked(validateCsrfForApi).mockResolvedValue(null);
    vi.mocked(getPool).mockReturnValue({
      connect: async () => ({ query, release: vi.fn() }),
    } as never);
  });

  it("uses a canonical string amount for the idempotency hash", async () => {
    const response = await POST(makeRequest(), {
      params: Promise.resolve({ id: customerId }),
    });

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: {
        amountCents: "3000",
        sourceReference,
        verifiedBy: actorId,
      },
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO routebook.operations"),
      expect.arrayContaining([actorId, requestKey]),
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE routebook.customers"),
      [customerId, "3000", sourceReference, actorId],
    );
  });
});
