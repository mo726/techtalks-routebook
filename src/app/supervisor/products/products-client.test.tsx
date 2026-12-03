import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listResponse, mockFetch, product } from "../test-helpers";

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import { ProductsClient } from "./products-client";

let fetchMock: ReturnType<typeof mockFetch>;

describe("ProductsClient", () => {
  beforeEach(() => {
    fetchMock = mockFetch();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("lists products with unit and a dollar price", async () => {
    fetchMock.mockResolvedValue(
      listResponse([product, { ...product, id: "66666666-6666-4666-8666-666666666666", name: "Juice crate", unit: "crate", priceCents: "125050" }]),
    );

    render(<ProductsClient created={false} />);

    const table = await screen.findByRole("table", { name: "Products list" });
    const rows = within(table).getAllByRole("row");
    expect(within(rows[1]).getByText("Spring water 1.5L")).toBeInTheDocument();
    expect(within(rows[1]).getByText("bottle")).toBeInTheDocument();
    expect(within(rows[1]).getByText("$1.25")).toBeInTheDocument();
    expect(within(rows[2]).getByText("$1,250.50")).toBeInTheDocument();
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/products?limit=25");
    expect(screen.getByRole("link", { name: "New product" })).toHaveAttribute(
      "href",
      "/supervisor/products/new",
    );
  });

  it("shows an empty state", async () => {
    fetchMock.mockResolvedValue(listResponse([]));

    render(<ProductsClient created={false} />);

    expect(await screen.findByText("No products yet")).toBeInTheDocument();
  });
});
