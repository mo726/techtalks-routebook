import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

let fetchMock: ReturnType<typeof mockFetch>;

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

  it("creates the product with the price in cents and returns to the list", async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/csrf") return json({ token: "csrf-token" });
      if (url === "/api/products") return json({ success: true, data: { product } }, 201);
      throw new Error(`Unexpected request ${url}`);
    });
    render(<ProductForm />);

    fireEvent.change(screen.getByLabelText("Product name"), { target: { value: " Spring water 1.5L " } });
    fireEvent.change(screen.getByLabelText("Unit"), { target: { value: "bottle" } });
    fireEvent.change(screen.getByLabelText("Price per unit ($)"), { target: { value: "1.25" } });
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/products?created=1"));
    const call = fetchMock.mock.calls.find(([url]) => url === "/api/products");
    expect(call?.[1]?.body).toBe(
      JSON.stringify({ name: "Spring water 1.5L", unit: "bottle", priceCents: "125" }),
    );
  });

  it("shows the price error next to the field", async () => {
    render(<ProductForm />);

    fireEvent.change(screen.getByLabelText("Product name"), { target: { value: "Water" } });
    fireEvent.change(screen.getByLabelText("Unit"), { target: { value: "bottle" } });
    fireEvent.change(screen.getByLabelText("Price per unit ($)"), { target: { value: "1.999" } });
    fireEvent.click(screen.getByRole("button", { name: "Create product" }));

    expect(screen.getByLabelText("Price per unit ($)")).toHaveAccessibleDescription(
      /up to two decimals/,
    );
    await waitFor(() => expect(screen.getByLabelText("Price per unit ($)")).toHaveFocus());
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
