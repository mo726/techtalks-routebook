import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { StaffProfile } from "@/lib/auth/authorization";

vi.mock("@/lib/auth/require-staff", () => ({ requireStaff: vi.fn() }));
vi.mock("@/lib/db/pool", () => ({ getPool: vi.fn() }));

import { requireStaff } from "@/lib/auth/require-staff";
import { getPool } from "@/lib/db/pool";
import { GET } from "./route";

const driver: StaffProfile = {
  id: "11111111-1111-4111-8111-111111111111",
  displayName: "Driver A",
  role: "DRIVER",
  active: true,
};
const supervisor: StaffProfile = {
  id: "22222222-2222-4222-8222-222222222222",
  displayName: "Supervisor A",
  role: "SUPERVISOR",
  active: true,
};
const otherActorId = "99999999-9999-4999-8999-999999999999";
const requestKey = "33333333-3333-4333-8333-333333333333";
const savedBody = {
  success: true,
  data: { invoiceId: "44444444-4444-4444-8444-444444444444" },
};

const query = vi.fn();

function makeRequest(key = requestKey) {
  return new NextRequest(`http://localhost/api/operations/${key}`);
}

function makeContext(key = requestKey) {
  return { params: Promise.resolve({ key }) };
}

describe("GET /api/operations/{key}", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    query.mockReset();
    vi.mocked(getPool).mockReturnValue({ query } as never);
    vi.mocked(requireStaff).mockResolvedValue({ ok: true, profile: driver });
  });

  it("allows drivers to retrieve their own receipt in the expected envelope", async () => {
    query.mockResolvedValue({
      rows: [{
        method_route: "POST /api/driver/sales",
        http_status: 201,
        response_body: savedBody,
        created_at: new Date("2026-12-01T10:00:00.000Z"),
      }],
    });

    const response = await GET(makeRequest(), makeContext());

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(requireStaff).toHaveBeenCalledWith(["DRIVER", "SUPERVISOR"]);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("WHERE actor_id = $1"),
      [driver.id, requestKey],
    );
    await expect(response.json()).resolves.toEqual({
      success: true,
      data: {
        requestKey,
        methodRoute: "POST /api/driver/sales",
        originalStatus: 201,
        originalResponse: savedBody,
        createdAt: "2026-12-01T10:00:00.000Z",
      },
    });
  });

  it("allows supervisors to retrieve their own receipt", async () => {
    vi.mocked(requireStaff).mockResolvedValue({ ok: true, profile: supervisor });
    query.mockResolvedValue({
      rows: [{
        method_route: "POST /api/customers",
        http_status: 201,
        response_body: savedBody,
        created_at: new Date("2026-12-01T10:00:00.000Z"),
      }],
    });

    const response = await GET(makeRequest(), makeContext());

    expect(response.status).toBe(200);
    expect(query).toHaveBeenCalledWith(expect.any(String), [
      supervisor.id,
      requestKey,
    ]);
  });

  it.each([
    ["driver", driver],
    ["supervisor", supervisor],
  ] as const)("does not expose another actor's receipt to a %s", async (_role, actor) => {
    vi.mocked(requireStaff).mockResolvedValue({ ok: true, profile: actor });
    query.mockResolvedValue({ rows: [] });

    const response = await GET(makeRequest(), makeContext());

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: "OPERATION_NOT_FOUND" },
    });
    expect(query).toHaveBeenCalledWith(expect.any(String), [actor.id, requestKey]);
    expect(query).not.toHaveBeenCalledWith(expect.any(String), [otherActorId, requestKey]);
  });

  it("rejects invalid UUID keys without querying the database", async () => {
    const response = await GET(makeRequest("not-a-uuid"), makeContext("not-a-uuid"));

    expect(response.status).toBe(422);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: "INVALID_REQUEST" },
    });
    expect(query).not.toHaveBeenCalled();
  });

  it("returns 409 when the receipt has no finalized outcome", async () => {
    query.mockResolvedValue({
      rows: [{ method_route: "POST /api/driver/sales", http_status: null, response_body: null }],
    });

    const response = await GET(makeRequest(), makeContext());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: "OPERATION_NOT_FINALIZED" },
    });
  });

  it.each([
    [401, "UNAUTHENTICATED"],
    [403, "STAFF_PROFILE_INACTIVE"],
  ] as const)("preserves authentication rejection (%i %s)", async (status, code) => {
    vi.mocked(requireStaff).mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: { code } }, { status }),
    });

    const response = await GET(makeRequest(), makeContext());

    expect(response.status).toBe(status);
    expect(query).not.toHaveBeenCalled();
  });

  it("hides database errors from the response", async () => {
    query.mockRejectedValue(new Error("private database details"));

    const response = await GET(makeRequest(), makeContext());

    expect(response.status).toBe(500);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const body = await response.json();
    expect(body).toMatchObject({
      success: false,
      error: { code: "INTERNAL_ERROR" },
    });
    expect(JSON.stringify(body)).not.toContain("private database details");
  });
});
