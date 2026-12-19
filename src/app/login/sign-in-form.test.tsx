import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const router = { replace: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { SignInForm } from "./sign-in-form";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const fetchMock = vi.fn<typeof fetch>();

function mockRoutes(signInResponse: () => Response | Promise<Response>) {
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === "/api/me") return json({ error: { code: "UNAUTHENTICATED" } }, 401);
    if (url === "/api/csrf") return json({ token: "csrf-token" });
    if (url === "/api/auth/sign-in") return signInResponse();
    throw new Error(`Unexpected request ${url}`);
  });
}

async function fillAndSubmit() {
  const submit = await screen.findByRole("button", { name: "Sign in" });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: " driver@example.com " },
  });
  fireEvent.change(screen.getByLabelText("Password"), {
    target: { value: "secret" },
  });
  fireEvent.click(submit);
}

describe("SignInForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("redirects a user who is already signed in", async () => {
    fetchMock.mockResolvedValue(json({ profile: {} }));

    render(<SignInForm />);

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
  });

  it("keeps sign-in available while an existing-session check is pending", async () => {
    let resolveSessionCheck!: (response: Response) => void;
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === "/api/me") {
        return await new Promise<Response>((resolve) => {
          resolveSessionCheck = resolve;
        });
      }
      if (String(input) === "/api/auth/sign-in") return json({ profile: {} });
      return json({ token: "csrf-token" });
    });

    render(<SignInForm />);

    expect(screen.getByRole("status")).toHaveTextContent(
      "Checking for an active session...",
    );
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "driver@example.com" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
    expect(router.refresh).toHaveBeenCalled();

    await act(async () => {
      resolveSessionCheck(json({ error: { code: "UNAUTHENTICATED" } }, 401));
    });

    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  });

  it("stops waiting after the existing-session check times out", async () => {
    vi.useFakeTimers();
    let sessionSignal: AbortSignal | undefined;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === "/api/me") {
        sessionSignal = init?.signal as AbortSignal;
        return await new Promise<Response>((_resolve, reject) => {
          sessionSignal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        });
      }
      return json({ token: "csrf-token" });
    });

    try {
      render(<SignInForm />);
      expect(screen.getByText("Checking for an active session...")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });

      expect(sessionSignal?.aborted).toBe(true);
      expect(screen.queryByText("Checking for an active session...")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("submits trimmed credentials with the CSRF token and opens the workspace", async () => {
    mockRoutes(() => json({ profile: {} }));

    render(<SignInForm />);
    await fillAndSubmit();

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
    const signInCall = fetchMock.mock.calls.find(([url]) => url === "/api/auth/sign-in");
    expect(signInCall?.[1]).toMatchObject({
      method: "POST",
      headers: { "X-CSRF-Token": "csrf-token" },
      body: JSON.stringify({ email: "driver@example.com", password: "secret" }),
    });
    expect(router.refresh).toHaveBeenCalled();
  });

  it.each([
    ["INVALID_CREDENTIALS", 401, "Email or password is incorrect."],
    ["STAFF_ACCESS_DENIED", 403, "This account does not have active RouteBook staff access."],
    ["AUTH_SERVICE_UNAVAILABLE", 503, "The sign-in service is temporarily unavailable. Please try again."],
  ])("explains %s and clears the password", async (code, status, message) => {
    mockRoutes(() => json({ error: { code } }, status));

    render(<SignInForm />);
    await fillAndSubmit();

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.getByLabelText("Password")).toHaveValue("");
    await waitFor(() => expect(screen.getByLabelText("Password")).toHaveFocus());
    expect(screen.getByLabelText("Email")).toHaveValue("driver@example.com");
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
  });

  it("shows a connection message when the network fails", async () => {
    mockRoutes(() => Promise.reject(new TypeError("offline")));

    render(<SignInForm />);
    await fillAndSubmit();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Unable to reach RouteBook. Please try again.",
    );
  });

  it("can reveal the password", async () => {
    mockRoutes(() => json({ profile: {} }));

    render(<SignInForm />);
    const password = screen.getByLabelText("Password");
    expect(password).toHaveAttribute("type", "password");

    fireEvent.click(screen.getByRole("checkbox", { name: "Show password" }));
    expect(password).toHaveAttribute("type", "text");
  });

  it("confirms a completed sign-out", async () => {
    mockRoutes(() => json({ profile: {} }));

    render(<SignInForm notice="signed-out" />);

    expect(screen.getByText("You have been signed out.")).toBeInTheDocument();
  });
});
