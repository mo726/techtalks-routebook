import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/supabase-server", () => ({
  createSupabaseServerClient: vi.fn(),
}));
vi.mock("@/lib/security/csrf-request", () => ({
  CSRF_COOKIE_NAME: "routebook-csrf",
  validateCsrfRequest: vi.fn(() => null),
}));

import { createSupabaseServerClient } from "@/lib/auth/supabase-server";
import { validateCsrfRequest } from "@/lib/security/csrf-request";
import { POST } from "./route";

const userId = "11111111-1111-4111-8111-111111111111";
const auth = { getUser: vi.fn(), signOut: vi.fn() };

function signOutRequest() {
  return new NextRequest("http://localhost/api/auth/sign-out", {
    method: "POST",
    headers: { "X-CSRF-Token": "token" },
  });
}

describe("POST /api/auth/sign-out", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ auth } as never);
    vi.mocked(validateCsrfRequest).mockReturnValue(null);
    auth.getUser.mockResolvedValue({ data: { user: { id: userId } }, error: null });
    auth.signOut.mockResolvedValue({ error: null });
  });

  it("ends the session and clears the CSRF cookie", async () => {
    const response = await POST(signOutRequest());

    expect(response.status).toBe(204);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(auth.signOut).toHaveBeenCalledOnce();
    expect(validateCsrfRequest).toHaveBeenCalledWith(expect.any(NextRequest), userId);
    const cookie = response.cookies.get("routebook-csrf");
    expect(cookie?.value).toBe("");
    expect(cookie?.maxAge).toBe(0);
  });

  it("returns 401 when there is no active session", async () => {
    auth.getUser.mockResolvedValue({
      data: { user: null },
      error: { name: "AuthSessionMissingError" },
    });

    const response = await POST(signOutRequest());

    expect(response.status).toBe(401);
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it.each([
    "bad_jwt",
    "session_expired",
    "session_not_found",
    "refresh_token_not_found",
    "refresh_token_already_used",
  ])("returns 401 for a rejected session token (%s)", async (code) => {
    auth.getUser.mockResolvedValue({
      data: { user: null },
      error: { name: "AuthApiError", status: 400, code },
    });

    const response = await POST(signOutRequest());

    expect(response.status).toBe(401);
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it("does not sign out when the CSRF check fails", async () => {
    vi.mocked(validateCsrfRequest).mockReturnValue(
      NextResponse.json({ error: { code: "INVALID_CSRF_TOKEN" } }, { status: 403 }),
    );

    const response = await POST(signOutRequest());

    expect(response.status).toBe(403);
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it("returns 503 when Auth cannot be reached", async () => {
    auth.getUser.mockResolvedValue({
      data: { user: null },
      error: { name: "AuthRetryableFetchError", status: 500 },
    });

    const response = await POST(signOutRequest());

    expect(response.status).toBe(503);
  });

  it("returns 503 when Auth fails to end the session", async () => {
    auth.signOut.mockResolvedValue({ error: { message: "upstream" } });

    const response = await POST(signOutRequest());

    expect(response.status).toBe(503);
  });
});
