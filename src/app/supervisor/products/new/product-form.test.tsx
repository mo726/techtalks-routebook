import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json, mockFetch, product } from "../../test-helpers";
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

import { ProductForm, validateProduct } from "./product-form";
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

function productRoutes(create: () => Response | Promise<Response>) {
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === "/api/csrf") return json({ token: "csrf-token" });
    if (url === "/api/products") return create();
    throw new Error(`Unexpected request ${url}`);
  });
}

function createCalls() {
  return fetchMock.mock.calls.filter(([url]) => url === "/api/products");
}

function renderGuardedForm() {
  return render(
    <RouteBookShell role="SUPERVISOR">
      <ProductForm actorId={actorId} />
    </RouteBookShell>,
  );
}

function RemovableProductForm() {
  const [visible, setVisible] = useState(true);
  return (
    <>
      <button onClick={() => setVisible(false)} type="button">Unmount product form</button>
      {visible ? <ProductForm actorId={actorId} /> : null}
    </>
  );
}

function fillProduct(name: string, unit: string, price: string) {
  fireEvent.change(screen.getByLabelText("Product name"), { target: { value: name } });
  fireEvent.change(screen.getByLabelText("Unit"), { target: { value: unit } });
  fireEvent.change(screen.getByLabelText("Price per unit ($)"), { target: { value: price } });
}

const pendingKey = "55555555-5555-4555-8555-555555555555";

function pendingProduct(name = "Spring water", unit = "bottle", priceCents = "125") {
  return {
    version: 1 as const,
    actorId,
    kind: "product-create" as const,
    requestKey: pendingKey,
    method: "POST" as const,
    route: "POST /api/products" as const,
    resourceContext: { type: "collection" as const },
    requestPayload: { name, unit, priceCents },
    state: "unresolved" as const,
  };
}

function productReceipt(operation = pendingProduct()) {
  return {
    success: true,
    data: {
      requestKey: operation.requestKey,
      methodRoute: operation.route,
      originalStatus: 201,
      originalResponse: {
        success: true,
        data: {
          product: {
            ...product,
            name: operation.requestPayload.name,
            unit: operation.requestPayload.unit,
            priceCents: operation.requestPayload.priceCents,
          },
        },
      },
      createdAt: "2026-12-01T08:00:00.000Z",
    },
  };
}

describe("validateProduct", () => {
  const valid = { name: "Water", unit: "bottle", price: "1.25" };

  it("converts the dollar price to exact cents", () => {
    expect(validateProduct(valid)).toEqual({ errors: {}, priceCents: "125" });
    expect(validateProduct({ ...valid, price: "$1,000,000" })).toEqual({
      errors: {},
      priceCents: "100000000",
    });
  });

  it.each([
    ["", "Enter the price per unit."],
    ["abc", "Enter a price in dollars with up to two decimals, such as 2.50."],
    ["1.999", "Enter a price in dollars with up to two decimals, such as 2.50."],
    ["0", "The price must be at least $0.01."],
    ["1000000.01", "The price cannot be more than $1,000,000.00."],
  ])("rejects price %j", (price, message) => {
    expect(validateProduct({ ...valid, price })).toEqual({
      errors: { price: message },
      priceCents: null,
    });
  });

  it("requires a name and a unit within database limits", () => {
    expect(validateProduct({ name: "", unit: "u".repeat(41), price: "1" }).errors).toEqual({
      name: "Enter the product name.",
      unit: "Use 40 characters or fewer.",
    });
  });
});

describe("ProductForm", () => {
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

  it("warns before Cancel navigates away from edited product details", async () => {
    renderGuardedForm();
    fillProduct("Spring water", "bottle", "1.25");
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));

    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByLabelText("Product name")).toHaveValue("Spring water");
    expect(screen.getByLabelText("Unit")).toHaveValue("bottle");
    expect(screen.getByLabelText("Price per unit ($)")).toHaveValue("1.25");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("allows Cancel on an untouched form without a warning", () => {
    renderGuardedForm();
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(router.push).toHaveBeenCalledWith("/supervisor/products");
  });

  it.each([
    { field: "Product name", value: "Water" },
    { field: "Unit", value: "bottle" },
    { field: "Price per unit ($)", value: "1.25" },
  ])("guards edits to $field", async ({ field, value }) => {
    renderGuardedForm();
    fireEvent.change(screen.getByLabelText(field), { target: { value } });
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));

    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByLabelText(field)).toHaveValue(value);
  });

  it("continues editing with invalid raw name, unit and price values intact", async () => {
    renderGuardedForm();
    fillProduct("  ", "  bottle  ", "1.999");
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    await screen.findByRole("alertdialog", { name: "Unsaved changes" });
    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));

    expect(screen.getByLabelText("Product name")).toHaveValue("  ");
    expect(screen.getByLabelText("Unit")).toHaveValue("  bottle  ");
    expect(screen.getByLabelText("Price per unit ($)")).toHaveValue("1.999");
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveFocus();
  });

  it.each([
    { field: "Product name", value: "   " },
    { field: "Unit", value: "   " },
    { field: "Price per unit ($)", value: "   " },
  ])("protects whitespace-only $field input", async ({ field, value }) => {
    renderGuardedForm();
    fireEvent.change(screen.getByLabelText(field), { target: { value } });
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));

    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByLabelText(field)).toHaveValue(value);
  });

  it("discards product edits only after confirmation and without creating a product", async () => {
    renderGuardedForm();
    fillProduct("Water", "bottle", "1.25");
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    await screen.findByRole("alertdialog", { name: "Unsaved changes" });
    expect(router.push).not.toHaveBeenCalled();
    expect(createCalls()).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Discard changes and leave" }));
    expect(router.push).toHaveBeenCalledWith("/supervisor/products");
    expect(createCalls()).toHaveLength(0);
  });

  it("clears dirty state after every value is reverted to its initial value", () => {
    renderGuardedForm();
    fillProduct("Water", "bottle", "1.25");
    fillProduct("", "", "");
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(router.push).toHaveBeenCalledWith("/supervisor/products");
  });

  it("creates the product with the price in cents and returns to the list", async () => {
    productRoutes(() => json({ success: true, data: { product } }, 201));
    renderGuardedForm();

    fillProduct(" Spring water 1.5L ", "bottle", "1.25");
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/products?created=1"));
    const call = fetchMock.mock.calls.find(([url]) => url === "/api/products");
    expect(call?.[1]?.body).toBe(
      JSON.stringify({ name: "Spring water 1.5L", unit: "bottle", priceCents: "125" }),
    );
    const headers = call?.[1]?.headers as Record<string, string>;
    expect(headers["X-CSRF-Token"]).toBe("csrf-token");
    expect(headers["Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}$/);
    const unloadEvent = new Event("beforeunload", { cancelable: true });
    fireEvent(window, unloadEvent);
    expect(unloadEvent.defaultPrevented).toBe(false);
  });

  it("shows the price error next to the field", async () => {
    renderGuardedForm();

    fireEvent.change(screen.getByLabelText("Product name"), { target: { value: "Water" } });
    fireEvent.change(screen.getByLabelText("Unit"), { target: { value: "bottle" } });
    fireEvent.change(screen.getByLabelText("Price per unit ($)"), { target: { value: "1.999" } });
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));

    expect(screen.getByLabelText("Price per unit ($)")).toHaveAccessibleDescription(
      /up to two decimals/,
    );
    await waitFor(() => expect(screen.getByLabelText("Price per unit ($)")).toHaveFocus());
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByLabelText("Product name")).toHaveValue("Water");
    expect(screen.getByLabelText("Unit")).toHaveValue("bottle");
    expect(screen.getByLabelText("Price per unit ($)")).toHaveValue("1.999");
  });

  it("keeps authorization failures pending and protected", async () => {
    productRoutes(() => json({ success: false, error: { code: "ROLE_FORBIDDEN" } }, 403));
    renderGuardedForm();
    fillProduct("Water", "bottle", "1.25");
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Only supervisors can manage customers and products.");
    expect(screen.getByLabelText("Product name")).toHaveValue("Water");
    expect(screen.getByLabelText("Unit")).toHaveValue("bottle");
    expect(screen.getByLabelText("Price per unit ($)")).toHaveValue("1.25");
    expect(screen.getByLabelText("Product name")).toBeDisabled();
    expect(readPendingSupervisorOperation(actorId, "product-create", { type: "collection" }).status).toBe("pending");
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
  });

  it("blocks navigation and duplicate submission while a product request is pending", async () => {
    let resolveProduct!: (response: Response) => void;
    productRoutes(() => new Promise<Response>((resolve) => { resolveProduct = resolve; }));
    renderGuardedForm();
    fillProduct("Water", "bottle", "1.25");
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));
    await waitFor(() => expect(createCalls()).toHaveLength(1));
    const submitButton = screen.getByRole("button", { name: "Saving..." });
    expect(submitButton).toBeDisabled();
    expect(screen.getByLabelText("Product name")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Product name"), { target: { value: "Changed while pending" } });
    expect(screen.getByLabelText("Product name")).toHaveValue("Water");
    fireEvent.click(submitButton);
    expect(createCalls()).toHaveLength(1);
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Discard changes and leave" })).not.toBeInTheDocument();
    expect(createCalls()).toHaveLength(1);

    resolveProduct(json({ success: true, data: { product } }, 201));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/products?created=1"));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalledWith("/supervisor/products");
  });

  it("retries an uncertain product creation with the same payload and idempotency key", async () => {
    let attempt = 0;
    productRoutes(() => {
      attempt += 1;
      if (attempt === 1) return Promise.reject(new TypeError("offline"));
      return json({ success: true, data: { product } }, 201);
    });
    renderGuardedForm();
    fillProduct("Water", "bottle", "1.25");
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("RouteBook could not be reached");
    expect(screen.getByRole("button", { name: "Retry same request" })).toBeEnabled();
    expect(screen.getByLabelText("Price per unit ($)")).toBeDisabled();
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Discard changes and leave" })).not.toBeInTheDocument();
    expect(createCalls()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Stay on this page" }));
    fireEvent.change(screen.getByLabelText("Price per unit ($)"), { target: { value: "2.00" } });
    fireEvent.click(screen.getByRole("button", { name: "Retry same request" }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/products?created=1"));
    const requests = createCalls();
    expect(requests).toHaveLength(2);
    expect(requests.map(([, init]) => init?.body)).toEqual([
      JSON.stringify({ name: "Water", unit: "bottle", priceCents: "125" }),
      JSON.stringify({ name: "Water", unit: "bottle", priceCents: "125" }),
    ]);
    const keys = requests.map(([, init]) => (init?.headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys[0]).toBe(keys[1]);
  });

  it("keeps a role rejection pending without navigating", async () => {
    let resolveProduct!: (response: Response) => void;
    productRoutes(() => new Promise<Response>((resolve) => { resolveProduct = resolve; }));
    renderGuardedForm();
    fillProduct("Water", "bottle", "1.25");
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));
    await waitFor(() => expect(createCalls()).toHaveLength(1));
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();

    resolveProduct(json({ success: false, error: { code: "ROLE_FORBIDDEN" } }, 403));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
    expect(screen.getByLabelText("Product name")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Discard changes and leave" })).not.toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Product name")).toHaveValue("Water");
    expect(screen.getByLabelText("Unit")).toHaveValue("bottle");
    expect(screen.getByLabelText("Price per unit ($)")).toHaveValue("1.25");
  });

  it("guards the PageHeader back link, sidebar and sign-out", async () => {
    renderGuardedForm();
    fireEvent.change(screen.getByLabelText("Product name"), { target: { value: "Water" } });
    const pageHeader = screen.getByRole("heading", { name: "New product" }).closest("header");
    const backLink = pageHeader?.querySelector('a[href="/supervisor/products"]');
    expect(backLink).toBeInTheDocument();
    fireEvent.click(backLink!);
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    fireEvent.click(screen.getByRole("link", { name: "Van days" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("removes the product dirty registration when the form unmounts", () => {
    render(
      <RouteBookShell role="SUPERVISOR">
        <RemovableProductForm />
      </RouteBookShell>,
    );
    fireEvent.change(screen.getByLabelText("Product name"), { target: { value: "Water" } });
    const dirtyUnload = new Event("beforeunload", { cancelable: true });
    fireEvent(window, dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Unmount product form" }));
    const cleanUnload = new Event("beforeunload", { cancelable: true });
    fireEvent(window, cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);
  });

  it("persists the normalized price-in-cents string before the POST", async () => {
    let storedDuringPost: ReturnType<typeof readPendingSupervisorOperation> | undefined;
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/csrf") return json({ token: "csrf-token" });
      if (url === "/api/products") {
        storedDuringPost = readPendingSupervisorOperation(actorId, "product-create", { type: "collection" });
        return json({ success: true, data: { product } }, 201);
      }
      throw new Error(`Unexpected request ${url}`);
    });
    render(<ProductForm actorId={actorId} />);
    fillProduct(" Spring water ", " bottle ", "$1,000,000.00");
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/products?created=1"));
    expect(storedDuringPost).toMatchObject({
      status: "pending",
      operation: { actorId, requestPayload: { name: "Spring water", unit: "bottle", priceCents: "100000000" } },
    });
    expect(createCalls()[0]?.[1]?.body).toBe(JSON.stringify({
      name: "Spring water",
      unit: "bottle",
      priceCents: "100000000",
    }));
  });

  it("does not send a mutation when recovery persistence fails and storage is verified empty", async () => {
    denyStorageMethod("setItem");
    productRoutes(() => json({ success: true, data: { product } }, 201));
    renderGuardedForm();
    fillProduct("Water", "bottle", "1.25");
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));

    expect(await screen.findByText(/recovery data could not be saved/i)).toBeInTheDocument();
    expect(createCalls()).toHaveLength(0);
  });

  it("uses ordinary unsaved navigation after failed persistence is verified empty", async () => {
    denyStorageMethod("setItem");
    productRoutes(() => json({ success: true, data: { product } }, 201));
    renderGuardedForm();
    fillProduct("Water", "bottle", "1.25");
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));
    expect(await screen.findByText(/recovery data could not be saved/i)).toBeInTheDocument();
    expect(createCalls()).toHaveLength(0);

    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    expect(screen.getByLabelText("Product name")).toHaveValue("Water");
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes and leave" }));
    expect(router.push).toHaveBeenCalledWith("/supervisor/products");
    expect(createCalls()).toHaveLength(0);
  });

  it("keeps navigation blocked when a failed persistence attempt cannot be verified", async () => {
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
    productRoutes(() => json({ success: true, data: { product } }, 201));
    renderGuardedForm();
    fillProduct("Water", "bottle", "1.25");
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));

    expect(await screen.findByText(/could not verify product recovery data/i)).toBeInTheDocument();
    expect(createCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Discard changes and leave" })).not.toBeInTheDocument();
  });

  it("restores a dropped product request and explicitly retries its exact cents string and key", async () => {
    let originalKey = "";
    let postAttempts = 0;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/csrf") return json({ token: "csrf-token" });
      if (url === "/api/products") {
        postAttempts += 1;
        originalKey = (init?.headers as Record<string, string>)["Idempotency-Key"];
        if (postAttempts === 1) throw new TypeError("offline");
        return json({ success: true, data: { product } }, 201);
      }
      if (url === `/api/operations/${originalKey}`) {
        return json({ success: false, error: { code: "OPERATION_NOT_FOUND", retryable: false } }, 404);
      }
      throw new Error(`Unexpected request ${url}`);
    });
    const first = render(<ProductForm actorId={actorId} />);
    fillProduct(" Spring water ", " bottle ", "$1,000,000.00");
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("RouteBook could not be reached");
    const original = readPendingSupervisorOperation(actorId, "product-create", { type: "collection" });
    expect(original).toMatchObject({
      status: "pending",
      operation: { requestKey: originalKey, requestPayload: { name: "Spring water", unit: "bottle", priceCents: "100000000" } },
    });
    const originalBody = createCalls()[0]?.[1]?.body;

    first.unmount();
    render(<ProductForm actorId={actorId} />);
    expect(await screen.findByText(/still awaiting confirmation/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Product name")).toHaveValue("Spring water");
    expect(screen.getByLabelText("Unit")).toHaveValue("bottle");
    expect(screen.getByLabelText("Price per unit ($)")).toHaveValue("$1,000,000.00");
    expect(screen.getByLabelText("Price per unit ($)")).toBeDisabled();
    expect(createCalls()).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Retry same request" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/products?created=1"));
    expect(createCalls()).toHaveLength(2);
    expect(createCalls().map(([, init]) => init?.body)).toEqual([originalBody, originalBody]);
    expect(createCalls().map(([, init]) => (init?.headers as Record<string, string>)["Idempotency-Key"]))
      .toEqual([originalKey, originalKey]);
  });

  it("confirms a recovered product receipt without submitting another POST", async () => {
    const operation = pendingProduct("Spring water", "bottle", "100000000");
    persistPendingSupervisorOperation(operation);
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === `/api/operations/${pendingKey}`) return json(productReceipt(operation));
      throw new Error(`Unexpected request ${String(input)}`);
    });
    render(<ProductForm actorId={actorId} />);

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/products?created=1"));
    expect(createCalls()).toHaveLength(0);
    expect(readPendingSupervisorOperation(actorId, "product-create", { type: "collection" })).toEqual({ status: "empty" });
  });

  it.each([
    ["missing", async () => json({ success: false, error: { code: "OPERATION_NOT_FOUND", retryable: false } }, 404)],
    ["unavailable", async () => { throw new TypeError("offline"); }],
    ["invalid", async () => json({ ...productReceipt(), data: { ...productReceipt().data, requestKey: "66666666-6666-4666-8666-666666666666" } })],
  ])("keeps a %s receipt outcome unresolved without posting", async (_label, receipt) => {
    persistPendingSupervisorOperation(pendingProduct());
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === `/api/operations/${pendingKey}`) return receipt();
      throw new Error(`Unexpected request ${String(input)}`);
    });
    render(<ProductForm actorId={actorId} />);

    expect(await screen.findByText(/still awaiting confirmation/i)).toBeInTheDocument();
    expect(createCalls()).toHaveLength(0);
    expect(readPendingSupervisorOperation(actorId, "product-create", { type: "collection" }).status).toBe("pending");
    expect(screen.getByLabelText("Price per unit ($)")).toBeDisabled();
  });

  it("preserves the pending product operation after CSRF failure", async () => {
    const operation = pendingProduct();
    persistPendingSupervisorOperation(operation);
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === `/api/operations/${pendingKey}`) {
        return json({ success: false, error: { code: "OPERATION_NOT_FOUND", retryable: false } }, 404);
      }
      if (String(input) === "/api/csrf") {
        return json({ success: false, error: { code: "INVALID_CSRF_TOKEN", retryable: false } }, 403);
      }
      throw new Error(`Unexpected request ${String(input)}`);
    });
    render(<ProductForm actorId={actorId} />);
    expect(await screen.findByText(/still awaiting confirmation/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry same request" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/secure request expired/i);
    expect(createCalls()).toHaveLength(0);
    expect(readPendingSupervisorOperation(actorId, "product-create", { type: "collection" })).toMatchObject({ status: "pending", operation });
  });

  it("preserves the pending product operation after idempotency conflict", async () => {
    const operation = pendingProduct();
    persistPendingSupervisorOperation(operation);
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `/api/operations/${pendingKey}`) {
        return json({ success: false, error: { code: "OPERATION_NOT_FOUND", retryable: false } }, 404);
      }
      if (url === "/api/csrf") return json({ token: "csrf-token" });
      if (url === "/api/products") {
        return json({ success: false, error: { code: "IDEMPOTENCY_KEY_REUSED", retryable: false } }, 409);
      }
      throw new Error(`Unexpected request ${url}`);
    });
    render(<ProductForm actorId={actorId} />);
    expect(await screen.findByText(/still awaiting confirmation/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry same request" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/already submitted with different values/i);
    expect(createCalls()).toHaveLength(1);
    expect(readPendingSupervisorOperation(actorId, "product-create", { type: "collection" })).toMatchObject({ status: "pending", operation });
  });

  it("clears only a definitive rejection from the first product attempt", async () => {
    productRoutes(() => json({ success: false, error: { code: "VALIDATION_ERROR", retryable: false } }, 422));
    render(<ProductForm actorId={actorId} />);
    fillProduct("Water", "bottle", "1.25");
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Some fields are not valid");
    expect(readPendingSupervisorOperation(actorId, "product-create", { type: "collection" })).toEqual({ status: "empty" });
    expect(screen.getByLabelText("Product name")).toBeEnabled();
  });

  it("does not clear a pending operation when a later retry returns a definitive rejection code", async () => {
    let attempts = 0;
    productRoutes(() => {
      attempts += 1;
      if (attempts === 1) return Promise.reject(new TypeError("offline"));
      return json({ success: false, error: { code: "VALIDATION_ERROR", retryable: false } }, 422);
    });
    render(<ProductForm actorId={actorId} />);
    fillProduct("Water", "bottle", "1.25");
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("RouteBook could not be reached");
    const saved = readPendingSupervisorOperation(actorId, "product-create", { type: "collection" });
    expect(saved.status).toBe("pending");

    fireEvent.click(screen.getByRole("button", { name: "Retry same request" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Some fields are not valid");
    expect(readPendingSupervisorOperation(actorId, "product-create", { type: "collection" })).toEqual(saved);
    expect(screen.getByLabelText("Product name")).toBeDisabled();
  });

  it("keeps confirmed success and blocks another creation if cleanup fails", async () => {
    productRoutes(() => json({ success: true, data: { product } }, 201));
    denyStorageMethod("removeItem");
    render(<ProductForm actorId={actorId} />);
    fillProduct("Water", "bottle", "1.25");
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/products?created=1"));
    expect(createCalls()).toHaveLength(1);
    expect(readPendingSupervisorOperation(actorId, "product-create", { type: "collection" }).status).toBe("pending");
    expect(screen.getByRole("button", { name: "Create product" })).toBeDisabled();
  });

  it("allows only one POST for rapid repeated submit events", async () => {
    let resolveProduct!: (response: Response) => void;
    productRoutes(() => new Promise<Response>((resolve) => { resolveProduct = resolve; }));
    render(<ProductForm actorId={actorId} />);
    fillProduct("Water", "bottle", "1.25");
    const form = screen.getByLabelText("Product name").closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);

    await waitFor(() => expect(createCalls()).toHaveLength(1));
    expect(createCalls()).toHaveLength(1);
    resolveProduct(json({ success: true, data: { product } }, 201));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/products?created=1"));
  });

  it("handles strict-mode receipt effect replay without mutation or duplicate cleanup navigation", async () => {
    const operation = pendingProduct();
    persistPendingSupervisorOperation(operation);
    let receiptLookups = 0;
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === `/api/operations/${pendingKey}`) {
        receiptLookups += 1;
        return json(productReceipt(operation));
      }
      throw new Error(`Unexpected request ${String(input)}`);
    });
    render(<StrictMode><ProductForm actorId={actorId} /></StrictMode>);

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/products?created=1"));
    expect(receiptLookups).toBe(2);
    expect(createCalls()).toHaveLength(0);
    expect(readPendingSupervisorOperation(actorId, "product-create", { type: "collection" })).toEqual({ status: "empty" });
    expect(router.push).toHaveBeenCalledTimes(1);
  });

  it("does not expose another actor's product operation", async () => {
    const otherActor = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    persistPendingSupervisorOperation({ ...pendingProduct(), actorId: otherActor });
    fetchMock.mockImplementation(async () => { throw new Error("Unexpected receipt request"); });
    render(<ProductForm actorId={actorId} />);

    await waitFor(() => expect(screen.getByLabelText("Product name")).toBeEnabled());
    expect(screen.getByLabelText("Product name")).toHaveValue("");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps late mutation responses from affecting an obsolete actor or unmounted form", async () => {
    let resolveProduct!: (response: Response) => void;
    productRoutes(() => new Promise<Response>((resolve) => { resolveProduct = resolve; }));
    const view = render(<ProductForm actorId={actorId} />);
    fillProduct("Water", "bottle", "1.25");
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));
    await waitFor(() => expect(createCalls()).toHaveLength(1));

    const nextActor = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    view.rerender(<ProductForm actorId={nextActor} />);
    await waitFor(() => expect(screen.getByLabelText("Product name")).toBeEnabled());
    expect(screen.getByLabelText("Product name")).toHaveValue("");
    resolveProduct(json({ success: true, data: { product } }, 201));
    await waitFor(() => expect(readPendingSupervisorOperation(actorId, "product-create", { type: "collection" })).toEqual({ status: "empty" }));
    expect(screen.getByLabelText("Product name")).toHaveValue("");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("blocks a new product request when its generated key is already pending for a customer", async () => {
    const customerOperation = {
      version: 1 as const,
      actorId,
      kind: "customer-create" as const,
      requestKey: pendingKey,
      method: "POST" as const,
      route: "POST /api/customers" as const,
      resourceContext: { type: "collection" as const },
      requestPayload: { name: "Cedar Market", location: "Beirut" },
      state: "unresolved" as const,
    };
    expect(persistPendingSupervisorOperation(customerOperation)).toEqual({ status: "persisted" });
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(pendingKey as `${string}-${string}-${string}-${string}-${string}`);
    productRoutes(() => json({ success: true, data: { product } }, 201));
    render(<ProductForm actorId={actorId} />);
    await waitFor(() => expect(screen.getByLabelText("Product name")).toBeEnabled());
    fillProduct("Spring water", "bottle", "1.25");
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));

    expect(await screen.findByText(/request key is shared by multiple pending operations/i)).toBeInTheDocument();
    expect(createCalls()).toHaveLength(0);
    expect(readPendingSupervisorOperation(actorId, "customer-create", { type: "collection" })).toMatchObject({
      status: "pending", operation: customerOperation,
    });
    expect(readPendingSupervisorOperation(actorId, "product-create", { type: "collection" })).toEqual({ status: "empty" });
  });
});
