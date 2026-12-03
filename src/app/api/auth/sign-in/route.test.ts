import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/supabase-server", () => ({
  createSupabaseServerClient: vi.fn(),
}));
vi.mock("@/lib/auth/staff-profiles", () => ({ findStaffProfile: vi.fn() }));
vi.mock("@/lib/security/csrf-request", () => ({
  validateCsrfRequest: vi.fn(() => null),
}));

import { createSupabaseServerClient } from "@/lib/auth/supabase-server";
import { findStaffProfile } from "@/lib/auth/staff-profiles";
import { validateCsrfRequest } from "@/lib/security/csrf-request";
import { POST } from "./route";

const userId = "11111111-1111-4111-8111-111111111111";
const profile = {
  id: userId,
  displayName: "Driver A",
  role: "DRIVER" as const,
  active: true,
};

const auth = {
  getUser: vi.fn(),
  signInWithPassword: vi.fn(),
  signOut: vi.fn(),
};

function signInRequest(
  body: unknown = { email: "driver@example.com", password: "secret" },
  headers: Record<string, string> = { "Content-Type": "application/json" },
) {
  return new NextRequest("http://localhost/api/auth/sign-in", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /api/auth/sign-in", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ auth } as never);
    vi.mocked(validateCsrfRequest).mockReturnValue(null);
    auth.getUser.mockResolvedValue({ data: { user: null }, error: null });
    auth.signInWithPassword.mockResolvedValue({
      data: { user: { id: userId } },
      error: null,
    });
    auth.signOut.mockResolvedValue({ error: null });
    vi.mocked(findStaffProfile).mockResolvedValue(profile);
  });

  it("signs in an active staff member and returns their profile without caching", async () => {
    const response = await POST(signInRequest());

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ profile });
    expect(auth.signInWithPassword).toHaveBeenCalledWith({
      email: "driver@example.com",
      password: "secret",
    });
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it("rejects the request before contacting Auth when the CSRF check fails", async () => {
    vi.mocked(validateCsrfRequest).mockReturnValue(
      NextResponse.json({ error: { code: "INVALID_CSRF_TOKEN" } }, { status: 403 }),
    );

    const response = await POST(signInRequest());

    expect(response.status).toBe(403);
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("rejects non-JSON bodies", async () => {
    const response = await POST(
      signInRequest("email=a", { "Content-Type": "text/plain" }),
    );

    expect(response.status).toBe(415);
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON and unknown fields", async () => {
    const malformed = await POST(signInRequest("{"));
    expect(malformed.status).toBe(400);

    const extra = await POST(
      signInRequest({ email: "driver@example.com", password: "x", role: "SUPERVISOR" }),
    );
    expect(extra.status).toBe(422);
    await expect(extra.json()).resolves.toEqual({
      error: { code: "INVALID_CREDENTIALS_FORMAT" },
    });
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("rejects oversized bodies", async () => {
    const response = await POST(
      signInRequest({ email: "driver@example.com", password: "x".repeat(9000) }),
    );

    expect(response.status).toBe(413);
  });

  it("returns a generic 401 for wrong credentials", async () => {
    auth.signInWithPassword.mockResolvedValue({
      data: { user: null },
      error: { status: 400, message: "Invalid login credentials" },
    });

    const response = await POST(signInRequest());

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      error: { code: "INVALID_CREDENTIALS" },
    });
  });

  it("returns 503 when the Auth service fails", async () => {
    auth.signInWithPassword.mockResolvedValue({
      data: { user: null },
      error: { status: 500, message: "upstream" },
    });

    const response = await POST(signInRequest());

    expect(response.status).toBe(503);
  });

  it.each([
    ["no staff profile", null],
    ["an inactive profile", { ...profile, active: false }],
  ])("signs the user back out when they have %s", async (_label, staffProfile) => {
    vi.mocked(findStaffProfile).mockResolvedValue(staffProfile);

    const response = await POST(signInRequest());

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: { code: "STAFF_ACCESS_DENIED" },
    });
    expect(auth.signOut).toHaveBeenCalledOnce();
  });

  it("signs the new session out when the staff profile cannot be loaded", async () => {
    vi.mocked(findStaffProfile).mockRejectedValue(new Error("database down"));

    const response = await POST(signInRequest());

    expect(response.status).toBe(503);
    expect(auth.signOut).toHaveBeenCalledOnce();
  });
});
