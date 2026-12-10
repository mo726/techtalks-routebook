import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomerAccount } from "@/lib/api/contracts/customer-account";
import { json, mockFetch } from "../../../test-helpers";
import { RouteBookShell } from "../../../../navigation-shell";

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

import { OpeningBalanceForm, validateOpeningBalance } from "./opening-balance-form";

const customerId = "22222222-2222-4222-8222-222222222222";
const supervisorId = "99999999-9999-4999-8999-999999999999";
const accountUrl = `/api/customers/${customerId}/account`;
const saveUrl = `/api/customers/${customerId}/opening-balance`;

function account(overrides: Partial<CustomerAccount> = {}): CustomerAccount {
  return {
    customerName: "Cedar Market",
    customerLocation: "Hamra, Beirut",
    openingBalanceCents: "0",
    signedBalanceCents: "0",
    invoiceOutstandingTotalCents: "0",
    excessPendingReviewTotalCents: "0",
    reviewRequired: false,
    balanceLabel: null,
    invoices: [],
    nextInvoiceCursor: null,
    payments: [],
    nextPaymentCursor: null,
    openingBalanceSource: null,
    openingBalanceVerifiedBy: null,
    openingBalanceVerifiedByName: null,
    openingBalanceVerifiedAt: null,
    ...overrides,
  };
}

const saved = {
  success: true,
  data: {
    amountCents: "3000",
    sourceReference: "Paper ledger 2025, page 14",
    verifiedBy: supervisorId,
    verifiedAt: "2026-12-06T10:00:00.000000Z",
  },
};

let fetchMock: ReturnType<typeof mockFetch>;

function routes({
  accountData = account(),
  save = () => json(saved, 201),
}: {
  accountData?: CustomerAccount;
  save?: () => Response | Promise<Response>;
} = {}) {
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === accountUrl) return json({ success: true, data: accountData });
    if (url === "/api/csrf") return json({ token: "csrf-token" });
    if (url === saveUrl) return save();
    throw new Error(`Unexpected request ${url}`);
  });
}

function saveCalls() {
  return fetchMock.mock.calls.filter(([url]) => url === saveUrl);
}

async function fillAndReview(amount = "30", source = "  Paper ledger 2025, page 14  ") {
  fireEvent.change(await screen.findByLabelText("Opening debt ($)"), { target: { value: amount } });
  fireEvent.change(screen.getByLabelText("Source reference"), { target: { value: source } });
  fireEvent.click(screen.getByRole("checkbox", { name: "I checked this amount against the source records." }));
  fireEvent.click(screen.getByRole("button", { name: "Review" }));
}

function renderGuardedForm() {
  return render(
    <RouteBookShell role="SUPERVISOR">
      <OpeningBalanceForm customerId={customerId} />
    </RouteBookShell>,
  );
}

function RemovableOpeningBalanceForm() {
  const [visible, setVisible] = useState(true);
  return (
    <>
      <button onClick={() => setVisible(false)} type="button">Unmount opening balance form</button>
      {visible ? <OpeningBalanceForm customerId={customerId} /> : null}
    </>
  );
}

describe("validateOpeningBalance", () => {
  const valid = { amount: "30", source: "Paper ledger", verified: true };

  it("converts the dollar amount to exact cents and allows zero", () => {
    expect(validateOpeningBalance(valid)).toEqual({ errors: {}, amountCents: "3000" });
    expect(validateOpeningBalance({ ...valid, amount: "0" }).amountCents).toBe("0");
    expect(validateOpeningBalance({ ...valid, amount: "$1,250.50" }).amountCents).toBe("125050");
  });

  it.each([
    ["", "Enter the opening debt in dollars. Enter 0 if the customer owes nothing."],
    ["-5", "Enter an amount in dollars with up to two decimals, such as 30.00."],
    ["30.005", "Enter an amount in dollars with up to two decimals, such as 30.00."],
    ["50000000000000.01", "The amount cannot be more than $50,000,000,000,000.00."],
  ])("rejects amount %j", (amount, message) => {
    expect(validateOpeningBalance({ ...valid, amount })).toEqual({
      errors: { amount: message },
      amountCents: null,
    });
  });

  it("requires a 5 to 500 character source reference", () => {
    expect(validateOpeningBalance({ ...valid, source: "  abcd  " }).errors.source).toBe(
      "Describe where this debt is recorded (at least 5 characters).",
    );
    expect(validateOpeningBalance({ ...valid, source: "a".repeat(501) }).errors.source).toBe(
      "Use 500 characters or fewer.",
    );
    expect(validateOpeningBalance({ ...valid, source: "a".repeat(500) }).errors).toEqual({});
  });

  it("requires the explicit verification", () => {
    expect(validateOpeningBalance({ ...valid, verified: false }).errors).toEqual({
      verified: "Confirm that you checked this amount against the source records.",
    });
  });
});

describe("OpeningBalanceForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock = mockFetch();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows field errors and focuses the first problem without saving", async () => {
    routes();
    render(<OpeningBalanceForm customerId={customerId} />);

    fireEvent.click(await screen.findByRole("button", { name: "Review" }));

    expect(screen.getByLabelText("Opening debt ($)")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Confirm that you checked this amount against the source records.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Opening debt ($)")).toHaveFocus());
    expect(saveCalls()).toHaveLength(0);
  });

  it("keeps invalid values dirty after review validation fails", async () => {
    routes();
    renderGuardedForm();
    fireEvent.change(await screen.findByLabelText("Opening debt ($)"), { target: { value: "30.005" } });
    fireEvent.change(screen.getByLabelText("Source reference"), { target: { value: "  " } });
    fireEvent.click(screen.getByRole("checkbox", { name: "I checked this amount against the source records." }));
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText("Enter an amount in dollars with up to two decimals, such as 30.00.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));

    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByLabelText("Opening debt ($)")).toHaveValue("30.005");
    expect(screen.getByLabelText("Source reference")).toHaveValue("  ");
    expect(saveCalls()).toHaveLength(0);
  });

  it("warns before Cancel leaves edited opening balance values", async () => {
    routes();
    renderGuardedForm();
    fireEvent.change(await screen.findByLabelText("Opening debt ($)"), { target: { value: " 12.50 " } });
    fireEvent.change(screen.getByLabelText("Source reference"), { target: { value: "  Paper ledger 2025  " } });
    fireEvent.click(screen.getByRole("checkbox", { name: "I checked this amount against the source records." }));
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));

    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByLabelText("Opening debt ($)")).toHaveValue(" 12.50 ");
    expect(screen.getByLabelText("Source reference")).toHaveValue("  Paper ledger 2025  ");
    expect(screen.getByRole("checkbox", { name: "I checked this amount against the source records." })).toBeChecked();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("allows Cancel on an untouched opening balance form without a warning", async () => {
    routes();
    renderGuardedForm();
    fireEvent.click(await screen.findByRole("link", { name: "Cancel" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(router.push).toHaveBeenCalledWith(`/customers/${customerId}/account`);
  });

  it.each([
    { field: "Opening debt ($)", value: "30" },
    { field: "Source reference", value: "Paper ledger 2025" },
    { field: "I checked this amount against the source records.", value: "checked" },
  ])("protects edits to $field", async ({ field, value }) => {
    routes();
    renderGuardedForm();
    if (value === "checked") {
      fireEvent.click(await screen.findByRole("checkbox", { name: field }));
    } else {
      fireEvent.change(await screen.findByLabelText(field), { target: { value } });
    }
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));

    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalled();
  });

  it.each([
    { field: "Opening debt ($)", value: "  " },
    { field: "Opening debt ($)", value: "30.005" },
    { field: "Source reference", value: "   " },
  ])("protects raw invalid or incomplete $field input", async ({ field, value }) => {
    routes();
    renderGuardedForm();
    fireEvent.change(await screen.findByLabelText(field), { target: { value } });
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    await screen.findByRole("alertdialog", { name: "Unsaved changes" });
    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));

    expect(screen.getByLabelText(field)).toHaveValue(value);
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveFocus();
  });

  it("does not warn when all values are reverted to their initial values", async () => {
    routes();
    renderGuardedForm();
    await fillAndReview("12.50", "Paper ledger 2025, page 14");
    fireEvent.click(screen.getByRole("button", { name: "Go back and edit" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Opening debt ($)"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Source reference"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "I checked this amount against the source records." }));
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(router.push).toHaveBeenCalledWith(`/customers/${customerId}/account`);
  });

  it("discards reviewed opening balance values only after confirmation and without saving", async () => {
    routes();
    renderGuardedForm();
    await fillAndReview("30", "Paper ledger 2025, page 14");
    fireEvent.click(screen.getByRole("link", { name: /Cedar Market account/ }));
    await screen.findByRole("alertdialog", { name: "Unsaved changes" });
    expect(router.push).not.toHaveBeenCalled();
    expect(saveCalls()).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Discard changes and leave" }));
    expect(router.push).toHaveBeenCalledWith(`/customers/${customerId}/account`);
    expect(saveCalls()).toHaveLength(0);
  });

  it("warns before leaving the review stage and keeps that stage when editing continues", async () => {
    routes();
    renderGuardedForm();
    await fillAndReview("12.50", "  Paper ledger 2025, page 14  ");
    fireEvent.click(screen.getByRole("link", { name: /Cedar Market account/ }));

    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Check before saving" })).toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    expect(screen.getByRole("heading", { name: "Check before saving" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Go back and edit" }));
    expect(screen.getByLabelText("Opening debt ($)")).toHaveValue("12.50");
    expect(screen.getByLabelText("Source reference")).toHaveValue("  Paper ledger 2025, page 14  ");
    expect(screen.getByRole("checkbox", { name: "I checked this amount against the source records." })).toBeChecked();
  });

  it("reviews, then records the verified opening balance and returns to the account", async () => {
    routes();
    renderGuardedForm();

    await fillAndReview();

    const heading = await screen.findByRole("heading", { name: "Check before saving" });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByText("$30.00")).toBeInTheDocument();
    expect(screen.getByText("Paper ledger 2025, page 14")).toBeInTheDocument();
    expect(screen.getByText(/cannot be changed in RouteBook/)).toBeInTheDocument();
    expect(saveCalls()).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Save opening balance" }));

    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(
        `/customers/${customerId}/account?openingBalance=recorded`,
      ),
    );
    const [, init] = saveCalls()[0];
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(
      JSON.stringify({
        amountCents: "3000",
        sourceReference: "Paper ledger 2025, page 14",
        verified: true,
      }),
    );
    const headers = init?.headers as Record<string, string>;
    expect(headers["X-CSRF-Token"]).toBe("csrf-token");
    expect(headers["Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}$/);
    const unloadEvent = new Event("beforeunload", { cancelable: true });
    fireEvent(window, unloadEvent);
    expect(unloadEvent.defaultPrevented).toBe(false);
  });

  it("goes back to the form with the entered values kept", async () => {
    routes();
    renderGuardedForm();
    await fillAndReview("12.50");

    fireEvent.click(await screen.findByRole("button", { name: "Go back and edit" }));

    expect(screen.getByLabelText("Opening debt ($)")).toHaveValue("12.50");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Opening debt ($)")).toHaveFocus());
  });

  it("reuses the idempotency key when the first save result is lost", async () => {
    let attempt = 0;
    routes({
      save: () => {
        attempt += 1;
        if (attempt === 1) return Promise.reject(new TypeError("offline"));
        return json(saved, 201);
      },
    });
    renderGuardedForm();
    await fillAndReview();

    fireEvent.click(await screen.findByRole("button", { name: "Save opening balance" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("it will not be recorded twice");
    expect(screen.getByRole("button", { name: "Retry same request" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Go back and edit" })).toBeDisabled();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Retry same request" })).toHaveFocus(),
    );
    fireEvent.click(screen.getByRole("link", { name: /Cedar Market account/ }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Discard changes and leave" })).not.toBeInTheDocument();
    expect(saveCalls()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Stay on this page" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry same request" }));

    await waitFor(() => expect(router.push).toHaveBeenCalled());
    const requests = saveCalls();
    const keys = requests.map(([, init]) => (init?.headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(requests.map(([, init]) => init?.body)).toEqual([
      JSON.stringify({ amountCents: "3000", sourceReference: "Paper ledger 2025, page 14", verified: true }),
      JSON.stringify({ amountCents: "3000", sourceReference: "Paper ledger 2025, page 14", verified: true }),
    ]);
  });

  it("blocks navigation and duplicate saves while an opening balance request is pending", async () => {
    let resolveSave!: (response: Response) => void;
    routes({ save: () => new Promise<Response>((resolve) => { resolveSave = resolve; }) });
    renderGuardedForm();
    await fillAndReview();
    fireEvent.click(screen.getByRole("button", { name: "Save opening balance" }));
    await waitFor(() => expect(saveCalls()).toHaveLength(1));

    const saveButton = screen.getByRole("button", { name: "Saving..." });
    expect(saveButton).toBeDisabled();
    expect(screen.getByRole("button", { name: "Go back and edit" })).toBeDisabled();
    fireEvent.click(saveButton);
    expect(saveCalls()).toHaveLength(1);
    fireEvent.click(screen.getByRole("link", { name: /Cedar Market account/ }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Discard changes and leave" })).not.toBeInTheDocument();

    resolveSave(json(saved, 201));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(
      `/customers/${customerId}/account?openingBalance=recorded`,
    ));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalledWith(`/customers/${customerId}/account`);
  });

  it("releases the navigation lock after a definitive rejection without executing the blocked route", async () => {
    let resolveSave!: (response: Response) => void;
    routes({ save: () => new Promise<Response>((resolve) => { resolveSave = resolve; }) });
    renderGuardedForm();
    await fillAndReview();
    fireEvent.click(screen.getByRole("button", { name: "Save opening balance" }));
    await waitFor(() => expect(saveCalls()).toHaveLength(1));
    fireEvent.click(screen.getByRole("link", { name: /Cedar Market account/ }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();

    resolveSave(json({ success: false, error: { code: "ROLE_FORBIDDEN" } }, 403));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save opening balance" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Discard changes and leave" })).toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByText("$30.00")).toBeInTheDocument();
  });

  it("explains when the balance was locked by someone else meanwhile", async () => {
    routes({
      save: () =>
        json({ success: false, error: { code: "OPENING_BALANCE_LOCKED", message: "locked" } }, 409),
    });
    renderGuardedForm();
    await fillAndReview();

    fireEvent.click(await screen.findByRole("button", { name: "Save opening balance" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This opening balance can no longer be recorded",
    );
    expect(screen.queryByRole("button", { name: "Save opening balance" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View the customer account" })).toHaveAttribute(
      "href",
      `/customers/${customerId}/account`,
    );
    expect(router.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "View the customer account" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("does not offer the form once the balance is verified", async () => {
    routes({
      accountData: account({
        openingBalanceCents: "3000",
        openingBalanceSource: "Paper ledger",
        openingBalanceVerifiedBy: supervisorId,
        openingBalanceVerifiedByName: "Rana Haddad",
        openingBalanceVerifiedAt: "2026-12-01T09:00:00.000Z",
      }),
    });
    renderGuardedForm();

    expect(await screen.findByText("Opening balance already recorded")).toBeInTheDocument();
    expect(screen.getByText(/\$30\.00 was verified by Rana Haddad/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Opening debt ($)")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Back to customer account" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("does not offer the form once the customer has an invoice", async () => {
    routes({ accountData: account({ nextInvoiceCursor: "more" }) });
    renderGuardedForm();

    expect(await screen.findByText("Opening balance can no longer be recorded")).toBeInTheDocument();
    expect(screen.queryByLabelText("Opening debt ($)")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Back to customer account" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("shows a retryable error when the customer cannot be loaded", async () => {
    let attempt = 0;
    fetchMock.mockImplementation(async () => {
      attempt += 1;
      if (attempt === 1) return json({ success: false, error: { code: "INTERNAL_ERROR" } }, 500);
      return json({ success: true, data: account() });
    });
    renderGuardedForm();

    expect(await screen.findByText("Customer unavailable")).toBeInTheDocument();
    const unloadEvent = new Event("beforeunload", { cancelable: true });
    fireEvent(window, unloadEvent);
    expect(unloadEvent.defaultPrevented).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByLabelText("Opening debt ($)")).toBeInTheDocument();
  });

  it("removes the opening balance dirty registration when the form unmounts", async () => {
    routes();
    render(
      <RouteBookShell role="SUPERVISOR">
        <RemovableOpeningBalanceForm />
      </RouteBookShell>,
    );
    fireEvent.change(await screen.findByLabelText("Opening debt ($)"), { target: { value: "30" } });
    const dirtyUnload = new Event("beforeunload", { cancelable: true });
    fireEvent(window, dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Unmount opening balance form" }));
    const cleanUnload = new Event("beforeunload", { cancelable: true });
    fireEvent(window, cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);
  });
});
