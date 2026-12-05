import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const router = { replace: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { SignOutButton } from "./sign-out-button";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const fetchMock = vi.fn<typeof fetch>();

function mockSignOut(response: () => Response | Promise<Response>) {
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === "/api/csrf") return json({ token: "csrf-token" });
    if (url === "/api/auth/sign-out") return response();
    throw new Error(`Unexpected request ${url}`);
  });
}

describe("SignOutButton", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("signs out with the CSRF token and returns to the login page", async () => {
    mockSignOut(() => new Response(null, { status: 204 }));

    render(<SignOutButton />);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/login?notice=signed-out"),
    );
    expect(router.refresh).toHaveBeenCalled();
    const call = fetchMock.mock.calls.find(([url]) => url === "/api/auth/sign-out");
    expect(call?.[1]).toMatchObject({
      method: "POST",
      headers: { "X-CSRF-Token": "csrf-token" },
    });
  });

  it("treats an already-ended session as signed out", async () => {
    mockSignOut(() => json({ error: { code: "UNAUTHENTICATED" } }, 401));

    render(<SignOutButton />);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/login?notice=session-expired"),
    );
  });

  it("stays on the page and allows a retry when sign-out fails", async () => {
    mockSignOut(() => json({ error: { code: "AUTH_SERVICE_UNAVAILABLE" } }, 503));

    render(<SignOutButton />);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Sign-out failed. Please try again.",
    );
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeEnabled();
    await waitFor(() => expect(screen.getByRole("button", { name: "Sign out" })).toHaveFocus());
  });
});
