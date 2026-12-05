import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { customer, json, listResponse, mockFetch } from "../test-helpers";

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import { CustomersClient } from "./customers-client";

let fetchMock: ReturnType<typeof mockFetch>;

describe("CustomersClient", () => {
  beforeEach(() => {
    fetchMock = mockFetch();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("lists customers with their location and status", async () => {
    fetchMock.mockResolvedValue(
      listResponse([customer, { ...customer, id: "44444444-4444-4444-8444-444444444444", name: "Old Shop", active: false }]),
    );

    render(<CustomersClient created={false} />);

    const table = await screen.findByRole("table", { name: "Customers list" });
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(3);
    expect(within(rows[1]).getByText("Cedar Market")).toBeInTheDocument();
    expect(within(rows[1]).getByRole("link", { name: "Cedar Market" })).toHaveAttribute(
      "href",
      `/customers/${customer.id}/account`,
    );
    expect(within(rows[1]).getByText("Hamra, Beirut")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Active")).toBeInTheDocument();
    expect(within(rows[2]).getByText("Archived")).toBeInTheDocument();
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/customers?limit=25");
    expect(screen.getByRole("link", { name: "New customer" })).toHaveAttribute(
      "href",
      "/supervisor/customers/new",
    );
  });

  it("loads the next page using the cursor", async () => {
    fetchMock
      .mockResolvedValueOnce(listResponse([customer], "cursor-1"))
      .mockResolvedValueOnce(
        listResponse([{ ...customer, id: "55555555-5555-4555-8555-555555555555", name: "Zaatar Bakery" }]),
      );

    render(<CustomersClient created={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));

    expect(await screen.findAllByText("Zaatar Bakery")).not.toHaveLength(0);
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe("/api/customers?limit=25&cursor=cursor-1");
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
    expect(screen.getByText("Showing 2 customers")).toBeInTheDocument();
    // Keyboard focus is not lost when the button disappears.
    await waitFor(() => expect(screen.getByText("Showing 2 customers")).toHaveFocus());
  });

  it("shows an empty state with a create action", async () => {
    fetchMock.mockResolvedValue(listResponse([]));

    render(<CustomersClient created={false} />);

    expect(await screen.findByText("No customers yet")).toBeInTheDocument();
  });

  it("shows an error and retries", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ success: false, error: { code: "INTERNAL_ERROR" } }, 500))
      .mockResolvedValueOnce(listResponse([customer]));

    render(<CustomersClient created={false} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("The customers could not be loaded.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getAllByText("Cedar Market")).not.toHaveLength(0));
  });

  it("confirms a newly created customer", async () => {
    fetchMock.mockResolvedValue(listResponse([customer]));

    render(<CustomersClient created />);

    expect(screen.getByText("Customer created.")).toBeInTheDocument();
    await screen.findAllByText("Cedar Market");
  });

  it("keeps focus on Load more while more pages remain", async () => {
    fetchMock
      .mockResolvedValueOnce(listResponse([customer], "cursor-1"))
      .mockResolvedValueOnce(
        listResponse([{ ...customer, id: "55555555-5555-4555-8555-555555555555", name: "Zaatar Bakery" }], "cursor-2"),
      );

    render(<CustomersClient created={false} />);
    const button = await screen.findByRole("button", { name: "Load more" });
    button.focus();
    fireEvent.click(button);

    await screen.findAllByText("Zaatar Bakery");
    await waitFor(() => expect(screen.getByRole("button", { name: "Load more" })).toHaveFocus());
  });

  it("shows each customer as a card for small screens", async () => {
    fetchMock.mockResolvedValue(listResponse([customer]));

    render(<CustomersClient created={false} />);

    const list = await screen.findByRole("list");
    const card = within(list).getByRole("listitem");
    expect(within(card).getByText("Cedar Market")).toBeInTheDocument();
    expect(within(card).getByText("Location")).toBeInTheDocument();
    expect(within(card).getByText("Hamra, Beirut")).toBeInTheDocument();
  });
});
