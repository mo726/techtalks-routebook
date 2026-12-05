import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { customer, json, mockFetch } from "../../test-helpers";

const router = { push: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import { CustomerForm, validateCustomer } from "./customer-form";

let fetchMock: ReturnType<typeof mockFetch>;

function routes(create: () => Response | Promise<Response>) {
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === "/api/csrf") return json({ token: "csrf-token" });
    if (url === "/api/customers") return create();
    throw new Error(`Unexpected request ${url}`);
  });
}

function fill(name: string, location: string) {
  fireEvent.change(screen.getByLabelText("Customer name"), { target: { value: name } });
  fireEvent.change(screen.getByLabelText("Location"), { target: { value: location } });
}

function createCalls() {
  return fetchMock.mock.calls.filter(([url]) => url === "/api/customers");
}

describe("validateCustomer", () => {
  it("requires trimmed name and location within database limits", () => {
    expect(validateCustomer({ name: "  ", location: "" })).toEqual({
      name: "Enter the customer's name.",
      location: "Enter where the customer is located.",
    });
    expect(validateCustomer({ name: "a".repeat(161), location: "b".repeat(241) })).toEqual({
      name: "Use 160 characters or fewer.",
      location: "Use 240 characters or fewer.",
    });
    expect(validateCustomer({ name: "Cedar", location: "Beirut" })).toEqual({});
  });
});

describe("CustomerForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock = mockFetch();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows field errors without calling the API", async () => {
    routes(() => json({}));
    render(<CustomerForm />);

    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));

    expect(await screen.findByText("Enter the customer's name.")).toBeInTheDocument();
    expect(screen.getByLabelText("Customer name")).toHaveAttribute("aria-invalid", "true");
    await waitFor(() => expect(screen.getByLabelText("Customer name")).toHaveFocus());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("creates the customer with CSRF and idempotency headers, then returns to the list", async () => {
    routes(() => json({ success: true, data: { customer } }, 201));
    render(<CustomerForm />);

    fill("  Cedar Market ", " Hamra, Beirut ");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));

    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith("/supervisor/customers?created=1"),
    );
    const [, init] = createCalls()[0];
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(JSON.stringify({ name: "Cedar Market", location: "Hamra, Beirut" }));
    const headers = init?.headers as Record<string, string>;
    expect(headers["X-CSRF-Token"]).toBe("csrf-token");
    expect(headers["Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("reuses the idempotency key when retrying the same values after a lost response", async () => {
    let attempt = 0;
    routes(() => {
      attempt += 1;
      if (attempt === 1) return Promise.reject(new TypeError("offline"));
      return json({ success: true, data: { customer } }, 201);
    });
    render(<CustomerForm />);
    fill("Cedar Market", "Beirut");

    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("RouteBook could not be reached");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));

    await waitFor(() => expect(router.push).toHaveBeenCalled());
    const keys = createCalls().map(([, init]) => (init?.headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("uses a new idempotency key after the values change", async () => {
    routes(() => json({ success: false, error: { code: "VALIDATION_ERROR" } }, 422));
    render(<CustomerForm />);

    fill("Cedar Market", "Beirut");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Some fields are not valid");
    fill("Cedar Market", "Hamra, Beirut");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));

    await waitFor(() => expect(createCalls()).toHaveLength(2));
    const keys = createCalls().map(([, init]) => (init?.headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys[0]).not.toBe(keys[1]);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("explains a permission failure", async () => {
    routes(() => json({ success: false, error: { code: "ROLE_FORBIDDEN" } }, 403));
    render(<CustomerForm />);

    fill("Cedar Market", "Beirut");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Only supervisors can manage customers and products.",
    );
    // Focus returns to the submit button so a keyboard user can retry.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Create customer" })).toHaveFocus(),
    );
  });
});
