import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json, mockFetch, product } from "../../test-helpers";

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

import { ProductForm, validateProduct } from "./product-form";
import { RouteBookShell } from "../../../navigation-shell";

let fetchMock: ReturnType<typeof mockFetch>;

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
      <ProductForm />
    </RouteBookShell>,
  );
}

function RemovableProductForm() {
  const [visible, setVisible] = useState(true);
  return (
    <>
      <button onClick={() => setVisible(false)} type="button">Unmount product form</button>
      {visible ? <ProductForm /> : null}
    </>
  );
}

function fillProduct(name: string, unit: string, price: string) {
  fireEvent.change(screen.getByLabelText("Product name"), { target: { value: name } });
  fireEvent.change(screen.getByLabelText("Unit"), { target: { value: unit } });
  fireEvent.change(screen.getByLabelText("Price per unit ($)"), { target: { value: price } });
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
  });

  afterEach(() => {
    cleanup();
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

  it("keeps failed product values dirty and protected", async () => {
    productRoutes(() => json({ success: false, error: { code: "ROLE_FORBIDDEN" } }, 403));
    renderGuardedForm();
    fillProduct("Water", "bottle", "1.25");
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Only supervisors can manage customers and products.");
    expect(screen.getByLabelText("Product name")).toHaveValue("Water");
    expect(screen.getByLabelText("Unit")).toHaveValue("bottle");
    expect(screen.getByLabelText("Price per unit ($)")).toHaveValue("1.25");
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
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

  it("releases the operation lock after a definitive rejection without navigating", async () => {
    let resolveProduct!: (response: Response) => void;
    productRoutes(() => new Promise<Response>((resolve) => { resolveProduct = resolve; }));
    renderGuardedForm();
    fillProduct("Water", "bottle", "1.25");
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));
    await waitFor(() => expect(createCalls()).toHaveLength(1));
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();

    resolveProduct(json({ success: false, error: { code: "ROLE_FORBIDDEN" } }, 403));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByLabelText("Product name")).toBeEnabled();
    expect(screen.getByRole("button", { name: "Discard changes and leave" })).toBeInTheDocument();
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
});
