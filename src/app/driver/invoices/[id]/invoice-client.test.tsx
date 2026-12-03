import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DriverInvoiceClient } from "./invoice-client";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const invoiceResponse = {
  success: true,
  data: {
    invoice: {
      id: "55555555-5555-4555-8555-555555555555",
      number: "1",
      version: 2,
      createdAt: "2026-11-22T10:00:00.000Z",
    },
    vanDay: {
      id: "11111111-1111-4111-8111-111111111111",
      vanCode: "VAN-01",
      businessDate: "2026-11-22",
      state: "OPEN",
    },
    visit: {
      id: "22222222-2222-4222-8222-222222222222",
      customerName: "Cedar Market",
    },
    lines: [
      {
        id: "66666666-6666-4666-8666-666666666666",
        productName: "Water",
        unit: "bottle",
        quantity: 20,
        unitPriceCents: "100",
        lineTotalCents: "2000",
      },
    ],
    payments: [
      {
        id: "77777777-7777-4777-8777-777777777777",
        amountCents: "1000",
        receivedAt: "2026-11-22T11:00:00.000Z",
        receivedBy: "Driver One",
      },
      {
        id: "88888888-8888-4888-8888-888888888888",
        amountCents: "500",
        receivedAt: "2026-11-22T12:00:00.000Z",
        receivedBy: "Driver One",
      },
    ],
    corrections: [
      {
        id: "99999999-9999-4999-8999-999999999999",
        productName: "Water",
        oldQuantity: 20,
        newQuantity: 15,
        reason: "Damaged bottles",
        correctedAt: "2026-11-22T13:00:00.000Z",
        correctedBy: "Supervisor One",
      },
    ],
    totals: {
      totalCents: "2000",
      paidCents: "1500",
      outstandingCents: "500",
      excessPaymentCents: "0",
      reviewRequired: false,
    },
  },
};

function mockInvoiceResponse(
  response = invoiceResponse,
  status = 200,
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(response, { status })),
  );
}

describe("DriverInvoiceClient", () => {
  it("renders invoice details, individual payments, totals, and corrections", async () => {
    mockInvoiceResponse();

    render(
      <DriverInvoiceClient
        invoiceId="55555555-5555-4555-8555-555555555555"
      />,
    );

    expect(
      await screen.findByRole("heading", { name: "RB-000001" }),
    ).toBeInTheDocument();

    expect(screen.getByText("Cedar Market")).toBeInTheDocument();
    expect(screen.getByText("Water")).toBeInTheDocument();
    expect(screen.getByText("20")).toBeInTheDocument();
    expect(screen.getAllByText((_, element) => element?.textContent?.trim() === "Received by: Driver One")).toHaveLength(2);
    expect(screen.getByText((_, element) => element?.textContent?.trim() === "Reason: Damaged bottles")).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent?.trim() === "Corrected by: Supervisor One")).toBeInTheDocument();
    expect(screen.getByText("Correction history").parentElement).toHaveTextContent("Water");
    expect(screen.getByText("Correction history").parentElement).toHaveTextContent("20");
    expect(screen.getByText("Correction history").parentElement).toHaveTextContent("15");

    expect(screen.getByText("Invoice total")).toBeInTheDocument();
    expect(screen.getByText("Total paid")).toBeInTheDocument();
    expect(screen.getByText("Outstanding")).toBeInTheDocument();

    expect(
      screen.getByRole("link", { name: "Record payment" }),
    ).toHaveAttribute("href", "/driver/visits#visit-22222222-2222-4222-8222-222222222222");
  });

  it("shows excess payment review and does not offer a payment action", async () => {
    const excessResponse = {
      ...invoiceResponse,
      data: {
        ...invoiceResponse.data,
        totals: {
          totalCents: "1500",
          paidCents: "2000",
          outstandingCents: "0",
          excessPaymentCents: "500",
          reviewRequired: true,
        },
      },
    };

    mockInvoiceResponse(excessResponse);

    render(
      <DriverInvoiceClient
        invoiceId="55555555-5555-4555-8555-555555555555"
      />,
    );

    expect(
      await screen.findByText(
        "Excess payment pending supervisor review",
      ),
    ).toBeInTheDocument();

    expect(
      screen.getByText(
        /This amount is not a credit or a refund/,
      ),
    ).toBeInTheDocument();

    expect(
      screen.queryByRole("link", { name: "Record payment" }),
    ).not.toBeInTheDocument();
  });

  it("does not offer payment when the van day is closed", async () => {
    const closedResponse = {
      ...invoiceResponse,
      data: {
        ...invoiceResponse.data,
        vanDay: {
          ...invoiceResponse.data.vanDay,
          state: "CLOSED" as const,
        },
      },
    };

    mockInvoiceResponse(closedResponse);

    render(
      <DriverInvoiceClient
        invoiceId="55555555-5555-4555-8555-555555555555"
      />,
    );

    expect(
      await screen.findByRole("heading", { name: "RB-000001" }),
    ).toBeInTheDocument();

    expect(
      screen.queryByRole("link", { name: "Record payment" }),
    ).not.toBeInTheDocument();
  });

  it("shows an error and retries when invoice loading fails", async () => {
    let requestCount = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        requestCount += 1;

        if (requestCount === 1) {
          return Response.json(
            { error: { code: "DATABASE_UNAVAILABLE" } },
            { status: 503 },
          );
        }

        return Response.json(invoiceResponse);
      }),
    );

    render(
      <DriverInvoiceClient
        invoiceId="55555555-5555-4555-8555-555555555555"
      />,
    );

    expect(
      await screen.findByText("Unable to load invoice"),
    ).toBeInTheDocument();

    const retryButton = screen.getByRole("button", {
      name: "Try again",
    });

    retryButton.click();

    await waitFor(() => {
      expect(requestCount).toBe(2);
    });

    expect(
      await screen.findByRole("heading", { name: "RB-000001" }),
    ).toBeInTheDocument();
  });
});
