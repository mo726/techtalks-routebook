import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as apiClient from "@/lib/api/client";
import type { CustomerAccount } from "@/lib/api/contracts/customer-account";
import { CustomerAccountClient } from "./customer-account-client";

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const invoiceId = "55555555-5555-4555-8555-555555555555";
const secondInvoiceId = "66666666-6666-4666-8666-666666666666";

function account(overrides: Partial<CustomerAccount> = {}): CustomerAccount {
  return {
    customerName: "Cedar Market",
    customerLocation: "Hamra, Beirut",
    openingBalanceCents: "3000",
    signedBalanceCents: "3000",
    invoiceOutstandingTotalCents: "0",
    excessPendingReviewTotalCents: "0",
    reviewRequired: false,
    balanceLabel: null,
    invoices: [{
      id: invoiceId,
      invoiceNumber: "RB-000001",
      createdAt: "2026-11-22T10:00:00.000Z",
      totalCents: "2000",
      paidCents: "2000",
      balanceCents: "0",
      outstandingCents: "0",
      excessPaymentCents: "0",
      reviewRequired: false,
    }],
    nextInvoiceCursor: null,
    payments: [
      {
        id: "77777777-7777-4777-8777-777777777777",
        invoiceId,
        invoiceNumber: "RB-000001",
        receivedAt: "2026-11-22T10:10:00.000Z",
        amountCents: "1000",
      },
      {
        id: "88888888-8888-4888-8888-888888888888",
        invoiceId,
        invoiceNumber: "RB-000001",
        receivedAt: "2026-11-22T10:20:00.000Z",
        amountCents: "1000",
      },
    ],
    nextPaymentCursor: null,
    openingBalanceSource: "Verified paper ledger",
    openingBalanceVerifiedBy: "99999999-9999-4999-8999-999999999999",
    openingBalanceVerifiedByName: "Supervisor One",
    openingBalanceVerifiedAt: "2026-11-20T09:00:00.000Z",
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("CustomerAccountClient", () => {
  it("shows exact-cent balances, separate payments, and supervisor provenance", async () => {
    vi.spyOn(apiClient, "getCustomerAccount").mockResolvedValue({
      success: true,
      data: account(),
    });

    render(<CustomerAccountClient customerId="22222222-2222-4222-8222-222222222222" role="SUPERVISOR" />);

    expect(await screen.findByRole("heading", { name: "Cedar Market" })).toBeInTheDocument();
    expect(screen.getAllByText("$30.00")).toHaveLength(2);
    expect(screen.getByText("Supervisor One")).toBeInTheDocument();
    expect(screen.getAllByText("$10.00")).toHaveLength(2);
    expect(within(screen.getByRole("table", { name: "Invoice history" }))
      .getByRole("link", { name: "RB-000001" })).toHaveAttribute(
      "href",
      `/supervisor/invoices/${invoiceId}`,
    );
    const paymentTable = screen.getByRole("table", { name: "Payment history" });
    expect(within(paymentTable).getAllByRole("row")).toHaveLength(3);
  });

  it("shows an invoice-specific excess review alert with a role-correct destination", async () => {
    vi.spyOn(apiClient, "getCustomerAccount").mockResolvedValue({
      success: true,
      data: account({
        invoices: [{
          id: secondInvoiceId,
          invoiceNumber: "RB-000002",
          createdAt: "2026-11-22T10:00:00.000Z",
          totalCents: "1500",
          paidCents: "2000",
          balanceCents: "-500",
          outstandingCents: "0",
          excessPaymentCents: "500",
          reviewRequired: true,
        }],
        excessPendingReviewTotalCents: "500",
        reviewRequired: true,
      }),
    });

    render(<CustomerAccountClient customerId="22222222-2222-4222-8222-222222222222" role="DRIVER" />);

    const alertTitle = await screen.findByText("RB-000002: excess payment pending review");
    const alert = alertTitle.closest('[role="status"]');
    if (!(alert instanceof HTMLElement)) throw new Error("Excess review alert was not rendered.");
    expect(alert).toHaveTextContent("RB-000002: excess payment pending review");
    expect(within(alert).getByRole("link", { name: "Review invoice" })).toHaveAttribute(
      "href",
      `/driver/invoices/${secondInvoiceId}`,
    );
    expect(screen.queryByText("Opening balance verification")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "RB-000002" })).toHaveAttribute(
      "href",
      `/driver/invoices/${secondInvoiceId}`,
    );
  });

  it("loads invoice pages independently from payment history", async () => {
    const getAccount = vi.spyOn(apiClient, "getCustomerAccount")
      .mockResolvedValueOnce({
        success: true,
        data: account({
          nextInvoiceCursor: "invoice-cursor",
          nextPaymentCursor: "payment-cursor",
        }),
      })
      .mockResolvedValueOnce({
        success: true,
        data: account({
          invoices: [{
            id: secondInvoiceId,
            invoiceNumber: "RB-000002",
            createdAt: "2026-11-23T10:00:00.000Z",
            totalCents: "500",
            paidCents: "0",
            balanceCents: "500",
            outstandingCents: "500",
            excessPaymentCents: "0",
            reviewRequired: false,
          }],
          nextInvoiceCursor: null,
          payments: [],
        }),
      });

    render(<CustomerAccountClient customerId="22222222-2222-4222-8222-222222222222" role="SUPERVISOR" />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more invoices" }));

    expect(await screen.findByRole("link", { name: "RB-000002" })).toBeInTheDocument();
    await waitFor(() => {
      expect(getAccount).toHaveBeenNthCalledWith(
        2,
        "22222222-2222-4222-8222-222222222222",
        { invoiceCursor: "invoice-cursor" },
      );
    });
    expect(screen.getByRole("button", { name: "Load more payments" })).toBeInTheDocument();
  });

  it("shows a driver scope 404 as an error without rendering zero balances", async () => {
    vi.spyOn(apiClient, "getCustomerAccount").mockRejectedValue(
      new apiClient.ApiClientError("Not found", 404, "NOT_FOUND"),
    );

    render(<CustomerAccountClient customerId="22222222-2222-4222-8222-222222222222" role="DRIVER" />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This customer is not available in your currently assigned open-day scope.",
    );
    expect(screen.queryByText("$0.00")).not.toBeInTheDocument();
  });

  it("uses a single no-transactions state when both histories are empty", async () => {
    vi.spyOn(apiClient, "getCustomerAccount").mockResolvedValue({
      success: true,
      data: account({ invoices: [], payments: [] }),
    });

    render(<CustomerAccountClient customerId="22222222-2222-4222-8222-222222222222" role="SUPERVISOR" />);

    expect(await screen.findByText("No transactions yet")).toBeInTheDocument();
  });

  describe("opening balance entry", () => {
    const customerId = "22222222-2222-4222-8222-222222222222";
    const unverified = {
      openingBalanceCents: "0",
      signedBalanceCents: "0",
      invoices: [],
      payments: [],
      openingBalanceSource: null,
      openingBalanceVerifiedBy: null,
      openingBalanceVerifiedByName: null,
      openingBalanceVerifiedAt: null,
    };

    it("offers supervisors the opening-balance form before the first invoice", async () => {
      vi.spyOn(apiClient, "getCustomerAccount").mockResolvedValue({
        success: true,
        data: account(unverified),
      });

      render(<CustomerAccountClient customerId={customerId} role="SUPERVISOR" />);

      expect(await screen.findByRole("link", { name: "Record opening balance" })).toHaveAttribute(
        "href",
        `/supervisor/customers/${customerId}/opening-balance`,
      );
    });

    it.each([
      ["the balance is already verified", {}],
      ["the customer has an invoice", { openingBalanceVerifiedAt: null, openingBalanceSource: null }],
      ["more invoices exist on a later page", { ...unverified, nextInvoiceCursor: "next" }],
    ])("hides the form link when %s", async (_label, overrides) => {
      vi.spyOn(apiClient, "getCustomerAccount").mockResolvedValue({
        success: true,
        data: account(overrides),
      });

      render(<CustomerAccountClient customerId={customerId} role="SUPERVISOR" />);

      await screen.findByRole("heading", { name: "Cedar Market" });
      expect(screen.queryByRole("link", { name: "Record opening balance" })).not.toBeInTheDocument();
    });

    it("never offers the form to drivers", async () => {
      vi.spyOn(apiClient, "getCustomerAccount").mockResolvedValue({
        success: true,
        data: account(unverified),
      });

      render(<CustomerAccountClient customerId={customerId} role="DRIVER" />);

      await screen.findByRole("heading", { name: "Cedar Market" });
      expect(screen.queryByRole("link", { name: "Record opening balance" })).not.toBeInTheDocument();
    });

    it("confirms a newly recorded opening balance", async () => {
      vi.spyOn(apiClient, "getCustomerAccount").mockResolvedValue({
        success: true,
        data: account(),
      });

      render(
        <CustomerAccountClient customerId={customerId} openingBalanceRecorded role="SUPERVISOR" />,
      );

      expect(await screen.findByText("Opening balance recorded.")).toBeInTheDocument();
    });
  });
});
