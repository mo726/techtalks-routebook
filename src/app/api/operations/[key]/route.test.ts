import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import type { StaffProfile, StaffRole } from "@/lib/auth/authorization";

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
const requestKey = "33333333-3333-4333-8333-333333333333";

describe("GET /api/operations/{key}", () => {
  const query = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getPool).mockReturnValue({ query } as unknown as ReturnType<typeof getPool>);
    vi.mocked(requireStaff).mockImplementation(async (roles: readonly StaffRole[]) => {
      const actor = roles.includes("SUPERVISOR") ? supervisor : driver;
      return { ok: true, profile: actor };
    });
    query.mockResolvedValue({
      rows: [{
        method_route: "POST /api/driver/sales",
        http_status: 201,
        response_body: { success: true, data: { invoiceId: "receipt-data" } },
        created_at: new Date("2026-12-01T10:00:00.000Z"),
      }],
    });
  });

  it.each([driver, supervisor])("allows an active %s to retrieve their own receipt", async (actor) => {
    vi.mocked(requireStaff).mockResolvedValue({ ok: true, profile: actor });

    const response = await GET(
      new NextRequest(`http://localhost/api/operations/${requestKey}`),
      { params: Promise.resolve({ key: requestKey }) },
    );

    expect(response.status).toBe(200);
    expect(requireStaff).toHaveBeenCalledWith(["DRIVER", "SUPERVISOR"]);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("WHERE actor_id = $1"),
      [actor.id, requestKey],
    );
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: { requestKey, originalResponse: { data: { invoiceId: "receipt-data" } } },
    });
  });

  it.each([driver, supervisor])("returns 404 when an active %s requests another actor's receipt", async (actor) => {
    vi.mocked(requireStaff).mockResolvedValue({ ok: true, profile: actor });
    query.mockResolvedValue({ rows: [] });

    const response = await GET(
      new NextRequest(`http://localhost/api/operations/${requestKey}`),
      { params: Promise.resolve({ key: requestKey }) },
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: { code: "OPERATION_NOT_FOUND" } });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("WHERE actor_id = $1"),
      [actor.id, requestKey],
    );
  });

  it.each([
    [401, "UNAUTHENTICATED"],
    [403, "STAFF_PROFILE_INACTIVE"],
  ])("preserves authentication rejection (%i %s)", async (status, code) => {
    vi.mocked(requireStaff).mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: { code } }, { status }),
    });

    const response = await GET(
      new NextRequest(`http://localhost/api/operations/${requestKey}`),
      { params: Promise.resolve({ key: requestKey }) },
    );

    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual({ error: { code } });
    expect(query).not.toHaveBeenCalled();
  });
});
