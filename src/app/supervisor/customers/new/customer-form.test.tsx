import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { customer, json, mockFetch } from "../../test-helpers";
import {
  persistPendingSupervisorOperation,
  readPendingSupervisorOperation,
} from "@/lib/api/pending-supervisor-operation";

const router = { push: vi.fn(), refresh: vi.fn() };
const actorId = "99999999-9999-4999-8999-999999999999";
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
let sessionStorageDescriptor: PropertyDescriptor | undefined;

function denyStorageMethod(method: "setItem" | "removeItem") {
  sessionStorageDescriptor = Object.getOwnPropertyDescriptor(window, "sessionStorage");
  const storage = window.sessionStorage;
  Object.defineProperty(window, "sessionStorage", {
    configurable: true,
    value: new Proxy(storage, {
      get(target, property) {
        if (property === method) return () => { throw new Error("denied"); };
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  });
}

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

const pendingKey = "55555555-5555-4555-8555-555555555555";

function pendingCustomer(name = "Cedar Market", location = "Beirut") {
  return {
    version: 1 as const,
    actorId,
    kind: "customer-create" as const,
    requestKey: pendingKey,
    method: "POST" as const,
    route: "POST /api/customers" as const,
    resourceContext: { type: "collection" as const },
    requestPayload: { name, location },
    state: "unresolved" as const,
  };
}

function customerReceipt(operation = pendingCustomer()) {
  return {
    success: true,
    data: {
      requestKey: operation.requestKey,
      methodRoute: operation.route,
      originalStatus: 201,
      originalResponse: {
        success: true,
        data: {
          customer: {
            ...customer,
            name: operation.requestPayload.name,
            location: operation.requestPayload.location,
          },
        },
      },
      createdAt: "2026-12-01T08:00:00.000Z",
    },
  };
}

function renderGuardedForm() {
  return render(
    <RouteBookShell role="SUPERVISOR">
      <CustomerForm actorId={actorId} />
    </RouteBookShell>,
  );
}

function RemovableCustomerForm() {
  const [visible, setVisible] = useState(true);
  return (
    <>
      <button onClick={() => setVisible(false)} type="button">Unmount customer form</button>
      {visible ? <CustomerForm actorId={actorId} /> : null}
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
    window.sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    if (sessionStorageDescriptor) {
      Object.defineProperty(window, "sessionStorage", sessionStorageDescriptor);
      sessionStorageDescriptor = undefined;
    }
    window.sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it("shows field errors without calling the API", async () => {
    routes(() => json({}));
    render(<CustomerForm actorId={actorId} />);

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
      expect(screen.getByRole("button", { name: "Retry same request" })).toHaveFocus(),
    );
    expect(screen.getByLabelText("Customer name")).toHaveValue("Cedar Market");
    expect(screen.getByLabelText("Customer name")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Retry same request" })).toBeEnabled();
    expect(readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" }).status).toBe("pending");
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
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

  it("keeps authorization failures pending and guarded", async () => {
    let resolveCreate!: (response: Response) => void;
    routes(() => new Promise<Response>((resolve) => { resolveCreate = resolve; }));
    renderGuardedForm();
    fill("Cedar Market", "Beirut");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));
    await waitFor(() => expect(createCalls()).toHaveLength(1));
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();

    resolveCreate(json({ success: false, error: { code: "ROLE_FORBIDDEN" } }, 403));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Discard changes and leave" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Customer name")).toHaveValue("Cedar Market");
    expect(readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" }).status).toBe("pending");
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

  it("persists the normalized operation before sending the customer mutation", async () => {
    let savedDuringPost: ReturnType<typeof readPendingSupervisorOperation> | undefined;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/csrf") return json({ token: "csrf-token" });
      if (url === "/api/customers") {
        savedDuringPost = readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" });
        return json({ success: true, data: { customer } }, 201);
      }
      throw new Error(`Unexpected request ${url} ${init?.method ?? "GET"}`);
    });
    render(<CustomerForm actorId={actorId} />);
    fill("  Cedar Market ", " Beirut ");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/customers?created=1"));
    expect(savedDuringPost).toMatchObject({
      status: "pending",
      operation: { actorId, requestPayload: { name: "Cedar Market", location: "Beirut" } },
    });
  });

  it("does not send a mutation when recovery persistence fails", async () => {
    denyStorageMethod("setItem");
    routes(() => json({ success: true, data: { customer } }, 201));
    render(<CustomerForm actorId={actorId} />);
    fill("Cedar Market", "Beirut");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));

    expect(await screen.findByText(/recovery data could not be saved/i)).toBeInTheDocument();
    expect(createCalls()).toHaveLength(0);
  });

  it("uses the ordinary unsaved-changes guard when failed persistence is verified empty", async () => {
    denyStorageMethod("setItem");
    routes(() => json({ success: true, data: { customer } }, 201));
    renderGuardedForm();
    fill("Cedar Market", "Beirut");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));

    expect(await screen.findByText(/could not be saved/i)).toBeInTheDocument();
    expect(createCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue editing" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    expect(screen.getByLabelText("Customer name")).toHaveValue("Cedar Market");

    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes and leave" }));
    expect(router.push).toHaveBeenCalledWith("/supervisor/customers");
    expect(createCalls()).toHaveLength(0);
  });

  it("keeps navigation blocked when failed persistence cannot be verified", async () => {
    sessionStorageDescriptor = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    const storage = window.sessionStorage;
    let reads = 0;
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      value: new Proxy(storage, {
        get(target, property) {
          if (property === "setItem") return () => { throw new Error("write denied"); };
          if (property === "getItem") return (key: string) => {
            reads += 1;
            if (reads >= 3) throw new Error("read denied");
            return target.getItem(key);
          };
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    });
    routes(() => json({ success: true, data: { customer } }, 201));
    renderGuardedForm();
    fill("Cedar Market", "Beirut");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));

    expect(await screen.findByText(/could not verify customer recovery data/i)).toBeInTheDocument();
    expect(createCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Discard changes and leave" })).not.toBeInTheDocument();
  });

  it("restores a dropped operation on remount and retries only after an explicit action with the same key and payload", async () => {
    let postAttempt = 0;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/csrf") return json({ token: "csrf-token" });
      if (url === "/api/customers") {
        postAttempt += 1;
        if (postAttempt === 1) throw new TypeError("offline");
        return json({ success: true, data: { customer } }, 201);
      }
      if (url === `/api/operations/${pendingKey}`) {
        return json({ success: false, error: { code: "OPERATION_NOT_FOUND", retryable: false } }, 404);
      }
      throw new Error(`Unexpected request ${url} ${init?.method ?? "GET"}`);
    });

    const first = render(<CustomerForm actorId={actorId} />);
    fill("Cedar Market", "Beirut");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("RouteBook could not be reached");
    const firstCall = createCalls()[0];
    const originalBody = firstCall[1]?.body;
    const originalKey = (firstCall[1]?.headers as Record<string, string>)["Idempotency-Key"];
    expect(readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" }).status).toBe("pending");

    first.unmount();
    render(<CustomerForm actorId={actorId} />);
    expect(await screen.findByText(/still awaiting confirmation/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Customer name")).toHaveValue("Cedar Market");
    expect(screen.getByLabelText("Customer name")).toBeDisabled();
    expect(createCalls()).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Retry same request" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/customers?created=1"));
    expect(createCalls()).toHaveLength(2);
    expect(createCalls().map(([, init]) => init?.body)).toEqual([originalBody, originalBody]);
    expect(createCalls().map(([, init]) => (init?.headers as Record<string, string>)["Idempotency-Key"]))
      .toEqual([originalKey, originalKey]);
  });

  it("confirms a saved operation from its receipt without posting again", async () => {
    const operation = pendingCustomer();
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === `/api/operations/${pendingKey}`) return json(customerReceipt(operation));
      throw new Error(`Unexpected request ${String(input)}`);
    });
    render(<CustomerForm actorId={actorId} />);

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/customers?created=1"));
    expect(createCalls()).toHaveLength(0);
    expect(readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" })).toEqual({ status: "empty" });
  });

  it("retains unresolved storage after an invalid receipt and does not post automatically", async () => {
    const operation = pendingCustomer();
    persistPendingSupervisorOperation(operation);
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === `/api/operations/${pendingKey}`) {
        return json({ ...customerReceipt(operation), data: { ...customerReceipt(operation).data, requestKey: "66666666-6666-4666-8666-666666666666" } });
      }
      throw new Error(`Unexpected request ${String(input)}`);
    });
    render(<CustomerForm actorId={actorId} />);

    expect(await screen.findByText(/still awaiting confirmation/i)).toBeInTheDocument();
    expect(createCalls()).toHaveLength(0);
    expect(readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" }).status).toBe("pending");
    expect(screen.getByLabelText("Location")).toBeDisabled();
  });

  it("retains unresolved storage when receipt lookup is unavailable", async () => {
    persistPendingSupervisorOperation(pendingCustomer());
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === `/api/operations/${pendingKey}`) throw new TypeError("offline");
      throw new Error(`Unexpected request ${String(input)}`);
    });
    render(<CustomerForm actorId={actorId} />);

    expect(await screen.findByText(/still awaiting confirmation/i)).toBeInTheDocument();
    expect(createCalls()).toHaveLength(0);
    expect(readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" }).status).toBe("pending");
    expect(screen.getByRole("button", { name: "Retry same request" })).toBeEnabled();
  });

  it("preserves the original operation after a CSRF failure on explicit retry", async () => {
    const operation = pendingCustomer();
    persistPendingSupervisorOperation(operation);
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `/api/operations/${pendingKey}`) {
        return json({ success: false, error: { code: "OPERATION_NOT_FOUND", retryable: false } }, 404);
      }
      if (url === "/api/csrf") {
        return json({ success: false, error: { code: "INVALID_CSRF_TOKEN", retryable: false } }, 403);
      }
      throw new Error(`Unexpected request ${url}`);
    });
    render(<CustomerForm actorId={actorId} />);
    expect(await screen.findByText(/still awaiting confirmation/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry same request" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/secure request expired/i);
    expect(createCalls()).toHaveLength(0);
    expect(readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" })).toMatchObject({
      status: "pending",
      operation,
    });
  });

  it("preserves a recovered operation after an idempotency conflict", async () => {
    const operation = pendingCustomer();
    persistPendingSupervisorOperation(operation);
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `/api/operations/${pendingKey}`) {
        return json({ success: false, error: { code: "OPERATION_NOT_FOUND", retryable: false } }, 404);
      }
      if (url === "/api/csrf") return json({ token: "csrf-token" });
      if (url === "/api/customers") {
        return json({ success: false, error: { code: "IDEMPOTENCY_KEY_REUSED", retryable: false } }, 409);
      }
      throw new Error(`Unexpected request ${url}`);
    });
    render(<CustomerForm actorId={actorId} />);
    expect(await screen.findByText(/still awaiting confirmation/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry same request" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/already submitted with different values/i);
    expect(createCalls()).toHaveLength(1);
    expect(readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" })).toMatchObject({
      status: "pending",
      operation,
    });
  });

  it("serializes rapid repeated submissions into one in-flight POST", async () => {
    let resolveCreate!: (response: Response) => void;
    routes(() => new Promise<Response>((resolve) => { resolveCreate = resolve; }));
    render(<CustomerForm actorId={actorId} />);
    fill("Cedar Market", "Beirut");
    const form = screen.getByLabelText("Customer name").closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);

    await waitFor(() => expect(createCalls()).toHaveLength(1));
    expect(createCalls()).toHaveLength(1);
    resolveCreate(json({ success: true, data: { customer } }, 201));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/customers?created=1"));
  });

  it("safely handles receipt effect replay without submitting or conflicting cleanup", async () => {
    const operation = pendingCustomer();
    persistPendingSupervisorOperation(operation);
    let receiptLookups = 0;
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === `/api/operations/${pendingKey}`) {
        receiptLookups += 1;
        return json(customerReceipt(operation));
      }
      throw new Error(`Unexpected request ${String(input)}`);
    });
    render(<StrictMode><CustomerForm actorId={actorId} /></StrictMode>);

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/customers?created=1"));
    expect(receiptLookups).toBe(2);
    expect(createCalls()).toHaveLength(0);
    expect(readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" })).toEqual({ status: "empty" });
    expect(router.push).toHaveBeenCalledTimes(1);
  });

  it("blocks submission and editing when actor-scoped storage is corrupt or inaccessible", async () => {
    window.sessionStorage.setItem(`routebook:pending-supervisor-operation:v1:${actorId}:customer-create:collection`, "{broken-json");
    routes(() => json({ success: true, data: { customer } }, 201));
    const { unmount } = render(<CustomerForm actorId={actorId} />);
    expect(await screen.findByText(/saved customer recovery data is invalid/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create customer" })).toBeDisabled();
    expect(createCalls()).toHaveLength(0);
    unmount();

    window.sessionStorage.clear();
    sessionStorageDescriptor = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    Object.defineProperty(window, "sessionStorage", { configurable: true, get: () => { throw new Error("denied"); } });
    render(<CustomerForm actorId={actorId} />);
    expect(await screen.findByText(/session storage is unavailable/i)).toBeInTheDocument();
    expect(createCalls()).toHaveLength(0);
  });

  it("does not discover or display another actor's pending customer operation", async () => {
    const otherActor = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    persistPendingSupervisorOperation({ ...pendingCustomer(), actorId: otherActor });
    fetchMock.mockImplementation(async () => { throw new Error("Unexpected receipt lookup"); });
    render(<CustomerForm actorId={actorId} />);

    await waitFor(() => expect(screen.getByLabelText("Customer name")).toBeEnabled());
    expect(screen.getByLabelText("Customer name")).toHaveValue("");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("clears a definitive validation rejection so the user can correct and resubmit", async () => {
    routes(() => json({ success: false, error: { code: "VALIDATION_ERROR" } }, 422));
    render(<CustomerForm actorId={actorId} />);
    fill("Cedar Market", "Beirut");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Some fields are not valid");
    expect(readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" })).toEqual({ status: "empty" });
    expect(screen.getByLabelText("Customer name")).toBeEnabled();
  });

  it("does not clear on a definitive code returned by a later retry of an uncertain operation", async () => {
    let attempts = 0;
    routes(() => {
      attempts += 1;
      if (attempts === 1) return Promise.reject(new TypeError("offline"));
      return json({ success: false, error: { code: "VALIDATION_ERROR", retryable: false } }, 422);
    });
    render(<CustomerForm actorId={actorId} />);
    fill("Cedar Market", "Beirut");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("RouteBook could not be reached");
    const original = readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" });
    expect(original.status).toBe("pending");

    fireEvent.click(screen.getByRole("button", { name: "Retry same request" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Some fields are not valid");
    expect(readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" })).toEqual(original);
    expect(screen.getByLabelText("Customer name")).toBeDisabled();
  });

  it("keeps a confirmed result successful when storage cleanup fails", async () => {
    routes(() => json({ success: true, data: { customer } }, 201));
    denyStorageMethod("removeItem");
    render(<CustomerForm actorId={actorId} />);
    fill("Cedar Market", "Beirut");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/customers?created=1"));
    expect(createCalls()).toHaveLength(1);
    expect(readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" }).status).toBe("pending");
    expect(screen.getByRole("button", { name: "Create customer" })).toBeDisabled();
  });

  it("does not let a late mutation response navigate after the form unmounts", async () => {
    let resolveCreate!: (response: Response) => void;
    routes(() => new Promise<Response>((resolve) => { resolveCreate = resolve; }));
    const view = render(<RemovableCustomerForm />);
    fill("Cedar Market", "Beirut");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));
    await waitFor(() => expect(createCalls()).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Unmount customer form" }));
    resolveCreate(json({ success: true, data: { customer } }, 201));
    await waitFor(() => expect(readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" })).toEqual({ status: "empty" }));
    expect(router.push).not.toHaveBeenCalled();
    view.unmount();
  });

  it("keeps a late response from an earlier actor out of the newly authenticated actor's form", async () => {
    let resolveCreate!: (response: Response) => void;
    routes(() => new Promise<Response>((resolve) => { resolveCreate = resolve; }));
    const view = render(<CustomerForm actorId={actorId} />);
    fill("Cedar Market", "Beirut");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));
    await waitFor(() => expect(createCalls()).toHaveLength(1));

    const nextActor = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    view.rerender(<CustomerForm actorId={nextActor} />);
    await waitFor(() => expect(screen.getByLabelText("Customer name")).toBeEnabled());
    expect(screen.getByLabelText("Customer name")).toHaveValue("");
    resolveCreate(json({ success: true, data: { customer } }, 201));
    await waitFor(() => expect(readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" })).toEqual({ status: "empty" }));
    expect(screen.getByLabelText("Customer name")).toHaveValue("");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("blocks a new customer request when its generated key is already pending for a product", async () => {
    const productOperation = {
      version: 1 as const,
      actorId,
      kind: "product-create" as const,
      requestKey: pendingKey,
      method: "POST" as const,
      route: "POST /api/products" as const,
      resourceContext: { type: "collection" as const },
      requestPayload: { name: "Water", unit: "bottle", priceCents: "125" },
      state: "unresolved" as const,
    };
    expect(persistPendingSupervisorOperation(productOperation)).toEqual({ status: "persisted" });
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(pendingKey as `${string}-${string}-${string}-${string}-${string}`);
    routes(() => json({ success: true, data: { customer } }, 201));
    render(<CustomerForm actorId={actorId} />);
    await waitFor(() => expect(screen.getByLabelText("Customer name")).toBeEnabled());
    fill("New Market", "Tripoli");
    fireEvent.click(screen.getByRole("button", { name: "Create customer" }));

    expect(await screen.findByText(/request key is shared by multiple pending operations/i)).toBeInTheDocument();
    expect(createCalls()).toHaveLength(0);
    expect(readPendingSupervisorOperation(actorId, "product-create", { type: "collection" })).toMatchObject({
      status: "pending", operation: productOperation,
    });
    expect(readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" })).toEqual({ status: "empty" });
  });
});
