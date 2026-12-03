import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/require-staff", () => ({
  requireStaff: vi.fn(),
}));
vi.mock("@/lib/db/pool", () => ({
  getPool: vi.fn(),
}));

import { requireStaff } from "@/lib/auth/require-staff";
import { getPool } from "@/lib/db/pool";
import { GET } from "./route";

const actorId = "11111111-1111-4111-8111-111111111111";
const otherActorId = "99999999-9999-4999-8999-999999999999";
const requestKey = "22222222-2222-4222-8222-222222222222";

const driver = {
  id: actorId,
  displayName: "Driver A",
  role: "DRIVER" as const,
  active: true,
};

const supervisor = {
  ...driver,
  role: "SUPERVISOR" as const,
  displayName: "Supervisor A",
};

const savedBody = {
  success: true,
  data: {
    paymentId: "33333333-3333-4333-8333-333333333333",
    invoiceNumber: "INV-1001",
  },
};

function makeRequest(key = requestKey) {
  return new NextRequest(`http://localhost/api/operations/${key}`);
}

function makeContext(key = requestKey) {
  return { params: Promise.resolve({ key }) };
}

describe("GET /api/operations/{key}", () => {
  const query = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    query.mockReset();

    vi.mocked(requireStaff).mockResolvedValue({
      ok: true,
      profile: driver,
    });

    vi.mocked(getPool).mockReturnValue({ query } as never);
  });

  it("returns the original stored response and HTTP status", async () => {
    query.mockResolvedValue({
      rows: [{
        method_route: "POST /api/invoices/invoice-id/payments",
        http_status: 201,
        response_body: savedBody,
        created_at: new Date("2026-12-01T12:00:00.000Z"),
      }],
    });

    const response = await GET(makeRequest(), makeContext());

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      success: true,
      data: {
        requestKey,
        methodRoute: "POST /api/invoices/invoice-id/payments",
        originalStatus: 201,
        originalResponse: savedBody,
        createdAt: "2026-12-01T12:00:00.000Z",
      },
    });

    expect(requireStaff).toHaveBeenCalledWith(["DRIVER", "SUPERVISOR"]);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("FROM routebook.operations"),
      [actorId, requestKey],
    );
    expect(query.mock.calls[0][0]).toContain("WHERE actor_id = $1");
    expect(query.mock.calls[0][0]).toContain("AND request_key = $2");
  });

  it("allows supervisors to retrieve their own operation receipts", async () => {
    vi.mocked(requireStaff).mockResolvedValue({
      ok: true,
      profile: supervisor,
    });
    query.mockResolvedValue({
      rows: [{
        method_route: "POST /api/invoices/invoice-id/payments",
        http_status: 200,
        response_body: savedBody,
        created_at: new Date("2026-12-01T12:00:00.000Z"),
      }],
    });

    const response = await GET(makeRequest(), makeContext());

    expect(response.status).toBe(200);
    expect(query).toHaveBeenCalledWith(expect.any(String), [
      supervisor.id,
      requestKey,
    ]);
  });

  it("rejects invalid UUID keys with 422 without querying the database", async () => {
    const response = await GET(
      makeRequest("not-a-uuid"),
      makeContext("not-a-uuid"),
    );

    expect(response.status).toBe(422);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: "INVALID_REQUEST" },
    });
    expect(query).not.toHaveBeenCalled();
  });

  it("returns 404 when the receipt does not exist", async () => {
    query.mockResolvedValue({ rows: [] });

    const response = await GET(makeRequest(), makeContext());

    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: "OPERATION_NOT_FOUND" },
    });
  });

  it("does not expose another actor's receipt", async () => {
    query.mockResolvedValue({ rows: [] });

    const response = await GET(makeRequest(), makeContext());

    expect(response.status).toBe(404);
    expect(query).toHaveBeenCalledWith(expect.any(String), [
      actorId,
      requestKey,
    ]);
    expect(query).not.toHaveBeenCalledWith(
      expect.any(String),
      [otherActorId, requestKey],
    );
  });

  it("returns 409 for a receipt without a finalized outcome", async () => {
    query.mockResolvedValue({
      rows: [{ http_status: null, response_body: null }],
    });

    const response = await GET(makeRequest(), makeContext());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: "OPERATION_NOT_FINALIZED" },
    });
  });

  it("returns a generic 500 when the database query fails", async () => {
    query.mockRejectedValue(new Error("database connection details"));

    const response = await GET(makeRequest(), makeContext());

    expect(response.status).toBe(500);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");

    const body = await response.json();
    expect(body).toMatchObject({
      success: false,
      error: { code: "INTERNAL_ERROR" },
    });
    expect(JSON.stringify(body)).not.toContain("database connection details");
  });

  it("does not query the database when staff authentication fails", async () => {
    vi.mocked(requireStaff).mockResolvedValue({
      ok: false,
      response: NextResponse.json(
        { success: false, error: { code: "UNAUTHENTICATED" } },
        {
          status: 401,
          headers: { "Cache-Control": "private, no-store" },
        },
      ),
    });

    const response = await GET(makeRequest(), makeContext());

    expect(response.status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });
});
