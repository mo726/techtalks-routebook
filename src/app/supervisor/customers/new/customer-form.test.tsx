import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { customer, json, mockFetch } from "../../test-helpers";

const router = { push: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("next/link", () => ({
  default: ({ children, href, onNavigate, ...props }: { children: React.ReactNode; href: string; onNavigate?: (event: { preventDefault: () => void }) => void }) => (
    <a href={href} {...props} onClick={(event) => {
      onNavigate?.({ preventDefault: () => event.preventDefault() });
      if (!event.defaultPrevented) router.push(href);
      event.preventDefault();
    }}>
      {children}
    </a>
  ),
}));

import { CustomerForm, validateCustomer } from "./customer-form";
import { RouteBookShell } from "../../../navigation-shell";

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

function renderGuardedForm() {
  return render(
    <RouteBookShell role="SUPERVISOR">
      <CustomerForm />
    </RouteBookShell>,
  );
}

function RemovableCustomerForm() {
  const [visible, setVisible] = useState(true);
  return (
    <>
      <button onClick={() => setVisible(false)} type="button">Unmount customer form</button>
      {visible ? <CustomerForm /> : null}
    </>
  );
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

  it("warns before Cancel navigates away from edited customer details", async () => {
    routes(() => json({}));
    renderGuardedForm();
    fill("Cedar Market", "Hamra, Beirut");

    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));

    const dialog = await screen.findByRole("alertdialog", { name: "Unsaved changes" });
    expect(dialog).toHaveTextContent("There are unsaved changes on this page.");
    expect(screen.getByLabelText("Customer name")).toHaveValue("Cedar Market");
    expect(screen.getByLabelText("Location")).toHaveValue("Hamra, Beirut");
    expect(router.push).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveFocus();
    expect(screen.getByLabelText("Customer name")).toHaveValue("Cedar Market");
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes and leave" }));
    expect(router.push).toHaveBeenCalledWith("/supervisor/customers");
    expect(createCalls()).toHaveLength(0);
  });

  it("allows Cancel on an untouched form without a warning", () => {
    renderGuardedForm();
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(router.push).toHaveBeenCalledWith("/supervisor/customers");
  });

  it.each([
    { field: "Customer name", value: "Cedar Market" },
    { field: "Location", value: "Hamra, Beirut" },
  ])("guards edits to $field", async ({ field, value }) => {
    renderGuardedForm();
    fireEvent.change(screen.getByLabelText(field), { target: { value } });
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));

    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByLabelText(field)).toHaveValue(value);
  });

  it.each([
    { field: "Customer name", value: "   " },
    { field: "Customer name", value: "Ced" },
    { field: "Location", value: "   " },
    { field: "Location", value: "Hamra" },
  ])("protects raw incomplete or whitespace-only $field input", async ({ field, value }) => {
    renderGuardedForm();
    fireEvent.change(screen.getByLabelText(field), { target: { value } });
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));

    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByLabelText(field)).toHaveValue(value);
  });

  it("clears dirty state when every raw value returns to its initial value", () => {
    renderGuardedForm();
    fill("Cedar Market", "Hamra, Beirut");
    fill("", "");
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(router.push).toHaveBeenCalledWith("/supervisor/customers");
  });

  it("keeps edited values protected after client validation fails", async () => {
    renderGuardedForm();
    fireEvent.change(screen.getByLabelText("Customer name"), { target: { value: "   " } });
    fireEvent.change(screen.getByLabelText("Location"), { target: { value: "Beirut" } });
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));
    expect(await screen.findByText("Enter the customer's name.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));

    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByLabelText("Customer name")).toHaveValue("   ");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("creates the customer with CSRF and idempotency headers, then returns to the list", async () => {
    routes(() => json({ success: true, data: { customer } }, 201));
    renderGuardedForm();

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
    const unloadEvent = new Event("beforeunload", { cancelable: true });
    fireEvent(window, unloadEvent);
    expect(unloadEvent.defaultPrevented).toBe(false);
  });

  it("reuses the idempotency key when retrying the same values after a lost response", async () => {
    let attempt = 0;
    routes(() => {
      attempt += 1;
      if (attempt === 1) return Promise.reject(new TypeError("offline"));
      return json({ success: true, data: { customer } }, 201);
    });
    renderGuardedForm();
    fill("Cedar Market", "Beirut");

    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("RouteBook could not be reached");
    expect(screen.getByRole("button", { name: "Retry same request" })).toBeEnabled();
    expect(screen.getByLabelText("Customer name")).toBeDisabled();
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Discard changes and leave" })).not.toBeInTheDocument();
    expect(createCalls()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Stay on this page" }));
    fireEvent.change(screen.getByLabelText("Customer name"), { target: { value: "Other name" } });
    fireEvent.click(screen.getByRole("button", { name: "Retry same request" }));

    await waitFor(() => expect(router.push).toHaveBeenCalled());
    const keys = createCalls().map(([, init]) => (init?.headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(createCalls().map(([, init]) => init?.body)).toEqual([
      JSON.stringify({ name: "Cedar Market", location: "Beirut" }),
      JSON.stringify({ name: "Cedar Market", location: "Beirut" }),
    ]);
  });

  it("uses a new idempotency key after the values change", async () => {
    routes(() => json({ success: false, error: { code: "VALIDATION_ERROR" } }, 422));
    renderGuardedForm();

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
    renderGuardedForm();

    fill("Cedar Market", "Beirut");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Only supervisors can manage customers and products.",
    );
    // Focus returns to the submit button so a keyboard user can retry.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Create customer" })).toHaveFocus(),
    );
    expect(screen.getByLabelText("Customer name")).toHaveValue("Cedar Market");
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
  });

  it("blocks navigation without a discard option while creation is pending", async () => {
    let resolveCreate!: (response: Response) => void;
    routes(() => new Promise<Response>((resolve) => { resolveCreate = resolve; }));
    renderGuardedForm();
    fill("Cedar Market", "Beirut");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));
    await waitFor(() => expect(createCalls()).toHaveLength(1));
    const submitButton = screen.getByRole("button", { name: "Saving..." });
    expect(submitButton).toBeDisabled();
    fireEvent.click(submitButton);
    expect(createCalls()).toHaveLength(1);

    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    const pendingDialog = await screen.findByRole("alertdialog", { name: "Pending change" });
    expect(pendingDialog).toHaveTextContent("A submitted operation is still pending.");
    expect(screen.queryByRole("button", { name: "Discard changes and leave" })).not.toBeInTheDocument();
    expect(createCalls()).toHaveLength(1);

    resolveCreate(json({ success: true, data: { customer } }, 201));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/customers?created=1"));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalledWith("/supervisor/customers");
  });

  it("changes a pending navigation warning after a definitive rejection", async () => {
    let resolveCreate!: (response: Response) => void;
    routes(() => new Promise<Response>((resolve) => { resolveCreate = resolve; }));
    renderGuardedForm();
    fill("Cedar Market", "Beirut");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));
    await waitFor(() => expect(createCalls()).toHaveLength(1));
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();

    resolveCreate(json({ success: false, error: { code: "ROLE_FORBIDDEN" } }, 403));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Discard changes and leave" })).toBeInTheDocument();
    expect(screen.getByLabelText("Customer name")).toHaveValue("Cedar Market");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("guards the PageHeader back link and sign-out for an edited form", async () => {
    renderGuardedForm();
    fireEvent.change(screen.getByLabelText("Customer name"), { target: { value: "Cedar Market" } });
    const pageHeader = screen.getByRole("heading", { name: "New customer" }).closest("header");
    const backLink = pageHeader?.querySelector('a[href="/supervisor/customers"]');
    expect(backLink).toBeDefined();
    fireEvent.click(backLink!);
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("removes its dirty registration when the form unmounts", () => {
    render(
      <RouteBookShell role="SUPERVISOR">
        <RemovableCustomerForm />
      </RouteBookShell>,
    );
    fireEvent.change(screen.getByLabelText("Customer name"), { target: { value: "Cedar Market" } });
    const dirtyUnload = new Event("beforeunload", { cancelable: true });
    fireEvent(window, dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Unmount customer form" }));
    const cleanUnload = new Event("beforeunload", { cancelable: true });
    fireEvent(window, cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);
  });
});
