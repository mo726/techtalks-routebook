import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomerAccount } from "@/lib/api/contracts/customer-account";
import { json, mockFetch } from "../../../test-helpers";
import { RouteBookShell } from "../../../../navigation-shell";
import {
  persistPendingSupervisorOperation,
  readPendingSupervisorOperation,
} from "@/lib/api/pending-supervisor-operation";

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

const operationKey = "55555555-5555-4555-8555-555555555555";

function pendingOpeningBalance(overrides: Partial<{
  actorId: string;
  customerId: string;
  amountCents: string;
  sourceReference: string;
}> = {}) {
  const actor = overrides.actorId ?? supervisorId;
  const resourceId = overrides.customerId ?? customerId;
  return {
    version: 1 as const,
    actorId: actor,
    kind: "opening-balance-verify" as const,
    requestKey: operationKey,
    method: "POST" as const,
    route: "POST /api/customers/{id}/opening-balance" as const,
    resourceContext: { type: "customer" as const, customerId: resourceId },
    requestPayload: {
      amountCents: overrides.amountCents ?? "3000",
      sourceReference: overrides.sourceReference ?? "Paper ledger 2025, page 14",
      verified: true as const,
    },
    state: "unresolved" as const,
  };
}

function openingReceipt(operation = pendingOpeningBalance()) {
  return {
    success: true,
    data: {
      requestKey: operation.requestKey,
      methodRoute: operation.route,
      originalStatus: 201,
      originalResponse: {
        success: true,
        data: {
          amountCents: operation.requestPayload.amountCents,
          sourceReference: operation.requestPayload.sourceReference,
          verifiedBy: operation.actorId,
          verifiedAt: "2026-12-06T10:00:00.000000Z",
        },
      },
      createdAt: "2026-12-06T10:00:00.000Z",
    },
  };
}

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
      <OpeningBalanceForm actorId={supervisorId} customerId={customerId} />
    </RouteBookShell>,
  );
}

function RemovableOpeningBalanceForm() {
  const [visible, setVisible] = useState(true);
  return (
    <>
      <button onClick={() => setVisible(false)} type="button">Unmount opening balance form</button>
      {visible ? <OpeningBalanceForm actorId={supervisorId} customerId={customerId} /> : null}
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

  it("shows field errors and focuses the first problem without saving", async () => {
    routes();
    render(<OpeningBalanceForm actorId={supervisorId} customerId={customerId} />);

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

  it("preserves the pending operation after an authorization rejection", async () => {
    let resolveSave!: (response: Response) => void;
    routes({ save: () => new Promise<Response>((resolve) => { resolveSave = resolve; }) });
    renderGuardedForm();
    await fillAndReview();
    fireEvent.click(screen.getByRole("button", { name: "Save opening balance" }));
    await waitFor(() => expect(saveCalls()).toHaveLength(1));
    fireEvent.click(screen.getByRole("link", { name: /Cedar Market account/ }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();

    resolveSave(json({ success: false, error: { code: "ROLE_FORBIDDEN" } }, 403));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry same request" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Discard changes and leave" })).not.toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByText("$30.00")).toBeInTheDocument();
    expect(readPendingSupervisorOperation(supervisorId, "opening-balance-verify", { type: "customer", customerId }).status).toBe("pending");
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

  it("keeps an unresolved operation available when account loading fails", async () => {
    const operation = pendingOpeningBalance();
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === accountUrl) return json({ success: false, error: { code: "INTERNAL_ERROR" } }, 500);
      if (url === `/api/operations/${operationKey}`) {
        return json({ success: false, error: { code: "OPERATION_NOT_FOUND" } }, 404);
      }
      throw new Error(`Unexpected request ${url}`);
    });
    renderGuardedForm();

    expect(await screen.findByText("Customer unavailable")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Saved opening-balance request" })).toBeInTheDocument();
    expect(screen.getByText("$30.00")).toBeInTheDocument();
    expect(screen.getByText("Paper ledger 2025, page 14")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Retry same request" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Review" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save opening balance" })).not.toBeInTheDocument();
    expect(saveCalls()).toHaveLength(0);
    expect(readPendingSupervisorOperation(supervisorId, operation.kind, operation.resourceContext)).toMatchObject({
      status: "pending", operation,
    });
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

  it("does not persist during edit-to-review and persists the exact operation before POST", async () => {
    let savedKey = "";
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === accountUrl) return json({ success: true, data: account() });
      if (url === "/api/csrf") return json({ token: "csrf-token" });
      if (url === saveUrl) {
        savedKey = (init?.headers as Record<string, string>)["Idempotency-Key"];
        const stored = readPendingSupervisorOperation(supervisorId, "opening-balance-verify", { type: "customer", customerId });
        expect(stored).toMatchObject({ status: "pending", operation: {
          requestPayload: { amountCents: "125050", sourceReference: "Paper ledger 2025, page 14", verified: true },
        } });
        return json(saved, 201);
      }
      throw new Error(`Unexpected request ${url}`);
    });
    renderGuardedForm();
    await fillAndReview("$1,250.50", "  Paper ledger 2025, page 14  ");
    expect(readPendingSupervisorOperation(supervisorId, "opening-balance-verify", { type: "customer", customerId })).toEqual({ status: "empty" });
    expect(saveCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Save opening balance" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/customers/${customerId}/account?openingBalance=recorded`));
    expect(saveCalls()).toHaveLength(1);
    expect(saveCalls()[0]?.[1]?.body).toBe(JSON.stringify({
      amountCents: "125050", sourceReference: "Paper ledger 2025, page 14", verified: true,
    }));
    expect(savedKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(readPendingSupervisorOperation(supervisorId, "opening-balance-verify", { type: "customer", customerId })).toEqual({ status: "empty" });
  });

  it("uses ordinary unsaved navigation when persistence fails and the scope is verified empty", async () => {
    denyStorageMethod("setItem");
    routes();
    renderGuardedForm();
    await fillAndReview();
    fireEvent.click(screen.getByRole("button", { name: "Save opening balance" }));
    expect(await screen.findByText(/recovery data could not be saved/i)).toBeInTheDocument();
    expect(saveCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole("link", { name: /Cedar Market account/ }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    expect(screen.getByRole("heading", { name: "Check before saving" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: /Cedar Market account/ }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes and leave" }));
    expect(router.push).toHaveBeenCalledWith(`/customers/${customerId}/account`);
    expect(saveCalls()).toHaveLength(0);
  });

  it("blocks mutations and navigation when recovery storage is inaccessible", async () => {
    sessionStorageDescriptor = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    const storage = window.sessionStorage;
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      value: new Proxy(storage, { get(target, property) {
        if (property === "getItem") return () => { throw new Error("denied"); };
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      } }),
    });
    routes();
    renderGuardedForm();
    expect(await screen.findByText(/session storage is unavailable/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review" })).toBeDisabled();
    fireEvent.click(screen.getByRole("link", { name: /Cedar Market account/ }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
    expect(saveCalls()).toHaveLength(0);
  });

  it("restores a dropped request for a server-locked customer and retries the exact key and payload", async () => {
    let mutationCount = 0;
    let key = "";
    let accountReads = 0;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === accountUrl) {
        accountReads += 1;
        return json({ success: true, data: account(accountReads > 1 ? {
          openingBalanceCents: "3000", openingBalanceSource: "Paper ledger 2025, page 14",
          openingBalanceVerifiedBy: supervisorId, openingBalanceVerifiedAt: "2026-12-06T10:00:00.000Z",
        } : {}) });
      }
      if (url === "/api/csrf") return json({ token: "csrf-token" });
      if (url.startsWith("/api/operations/")) return json({ success: false, error: { code: "OPERATION_NOT_FOUND", retryable: false } }, 404);
      if (url === saveUrl) {
        mutationCount += 1;
        key = (init?.headers as Record<string, string>)["Idempotency-Key"];
        if (mutationCount === 1) throw new TypeError("offline");
        return json({ success: false, error: { code: "OPENING_BALANCE_LOCKED", retryable: false } }, 409);
      }
      throw new Error(`Unexpected request ${url}`);
    });
    const first = render(<OpeningBalanceForm actorId={supervisorId} customerId={customerId} />);
    await fillAndReview("$1,250.50", "Paper ledger 2025, page 14");
    fireEvent.click(screen.getByRole("button", { name: "Save opening balance" }));
    expect(await screen.findByText(/could not confirm whether the opening balance was saved/i)).toBeInTheDocument();
    const original = readPendingSupervisorOperation(supervisorId, "opening-balance-verify", { type: "customer", customerId });
    expect(original).toMatchObject({ status: "pending", operation: {
      requestPayload: { amountCents: "125050", sourceReference: "Paper ledger 2025, page 14", verified: true },
    } });
    const originalBody = saveCalls()[0]?.[1]?.body;
    first.unmount();

    render(<OpeningBalanceForm actorId={supervisorId} customerId={customerId} />);
    expect(await screen.findByText(/still awaiting confirmation/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry same request" })).toBeEnabled();
    expect(saveCalls()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Retry same request" }));
    expect(await screen.findByText(/server reports this balance is locked/i)).toBeInTheDocument();
    expect(readPendingSupervisorOperation(supervisorId, "opening-balance-verify", { type: "customer", customerId })).toEqual(original);
    expect(saveCalls()).toHaveLength(2);
    expect(saveCalls().map(([, init]) => init?.body)).toEqual([originalBody, originalBody]);
    expect(saveCalls().map(([, init]) => (init?.headers as Record<string, string>)["Idempotency-Key"]))
      .toEqual([key, key]);
  });

  it("confirms a receipt without POST even when the account has become verified", async () => {
    const operation = pendingOpeningBalance();
    persistPendingSupervisorOperation(operation);
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === accountUrl) return json({ success: true, data: account({ openingBalanceVerifiedAt: "2026-12-06T10:00:00.000Z" }) });
      if (url === `/api/operations/${operationKey}`) return json(openingReceipt(operation));
      throw new Error(`Unexpected request ${url}`);
    });
    render(<OpeningBalanceForm actorId={supervisorId} customerId={customerId} />);
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/customers/${customerId}/account?openingBalance=recorded`));
    expect(saveCalls()).toHaveLength(0);
    expect(readPendingSupervisorOperation(supervisorId, "opening-balance-verify", { type: "customer", customerId })).toEqual({ status: "empty" });
  });

  it("does not confirm an opening-balance receipt shared with another customer scope", async () => {
    const operation = pendingOpeningBalance();
    const otherCustomerId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const other = pendingOpeningBalance({ customerId: otherCustomerId });
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    window.sessionStorage.setItem(
      `routebook:pending-supervisor-operation:v1:${supervisorId}:opening-balance-verify:${otherCustomerId}`,
      JSON.stringify(other),
    );
    const otherAccountUrl = `/api/customers/${otherCustomerId}/account`;
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === otherAccountUrl) return json({ success: true, data: account() });
      if (url.startsWith("/api/operations/")) return json(openingReceipt(operation));
      throw new Error(`Unexpected request ${url}`);
    });

    render(<OpeningBalanceForm actorId={supervisorId} customerId={otherCustomerId} />);
    expect(await screen.findByText(/request key is shared by multiple pending operations/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Opening debt ($)")).toBeDisabled();
    expect(fetchMock).not.toHaveBeenCalledWith(`/api/operations/${operationKey}`, expect.anything());
    expect(saveCalls()).toHaveLength(0);
    expect(readPendingSupervisorOperation(supervisorId, operation.kind, operation.resourceContext)).toMatchObject({ status: "blocked", reason: "conflict" });
    expect(window.sessionStorage.length).toBe(2);
  });

  it.each([
    ["missing", async () => json({ success: false, error: { code: "OPERATION_NOT_FOUND", retryable: false } }, 404)],
    ["unavailable", async () => { throw new TypeError("offline"); }],
    ["invalid", async () => json({ ...openingReceipt(), data: { ...openingReceipt().data, requestKey: "66666666-6666-4666-8666-666666666666" } })],
  ])("keeps a %s receipt unresolved without another POST", async (_label, receipt) => {
    const operation = pendingOpeningBalance();
    persistPendingSupervisorOperation(operation);
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === accountUrl) return json({ success: true, data: account() });
      if (url === `/api/operations/${operationKey}`) return receipt();
      throw new Error(`Unexpected request ${url}`);
    });
    render(<OpeningBalanceForm actorId={supervisorId} customerId={customerId} />);
    expect(await screen.findByText(/still awaiting confirmation/i)).toBeInTheDocument();
    expect(saveCalls()).toHaveLength(0);
    expect(readPendingSupervisorOperation(supervisorId, "opening-balance-verify", { type: "customer", customerId })).toMatchObject({ status: "pending", operation });
    expect(screen.getByRole("button", { name: "Retry same request" })).toBeEnabled();
  });

  it("isolates pending opening balances by actor and customer", async () => {
    const otherCustomer = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    persistPendingSupervisorOperation(pendingOpeningBalance({ customerId: otherCustomer }));
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === accountUrl) return json({ success: true, data: account() });
      throw new Error(`Unexpected request ${String(input)}`);
    });
    render(<OpeningBalanceForm actorId={supervisorId} customerId={customerId} />);
    expect(await screen.findByLabelText("Opening debt ($)")).toBeEnabled();
    expect(screen.getByLabelText("Opening debt ($)")).toHaveValue("");
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/api/operations/"), expect.anything());
  });

  it("preserves the pending operation after an uncertain retry is rejected as already locked", async () => {
    const operation = pendingOpeningBalance();
    persistPendingSupervisorOperation(operation);
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === accountUrl) return json({ success: true, data: account() });
      if (url === `/api/operations/${operationKey}`) return json({ success: false, error: { code: "OPERATION_NOT_FOUND", retryable: false } }, 404);
      if (url === "/api/csrf") return json({ token: "csrf-token" });
      if (url === saveUrl) return json({ success: false, error: { code: "OPENING_BALANCE_LOCKED", retryable: false } }, 409);
      throw new Error(`Unexpected request ${url}`);
    });
    render(<OpeningBalanceForm actorId={supervisorId} customerId={customerId} />);
    await screen.findByText(/still awaiting confirmation/i);
    fireEvent.click(screen.getByRole("button", { name: "Retry same request" }));
    expect(await screen.findByText(/server reports this balance is locked/i)).toBeInTheDocument();
    expect(readPendingSupervisorOperation(supervisorId, "opening-balance-verify", { type: "customer", customerId })).toEqual({ status: "pending", operation });
  });

  it("does not allow Strict Mode receipt replay to submit the mutation", async () => {
    const operation = pendingOpeningBalance();
    persistPendingSupervisorOperation(operation);
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === accountUrl) return json({ success: true, data: account() });
      if (String(input) === `/api/operations/${operationKey}`) return json(openingReceipt(operation));
      throw new Error(`Unexpected request ${String(input)}`);
    });
    render(<StrictMode><OpeningBalanceForm actorId={supervisorId} customerId={customerId} /></StrictMode>);
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/customers/${customerId}/account?openingBalance=recorded`));
    expect(saveCalls()).toHaveLength(0);
    expect(readPendingSupervisorOperation(supervisorId, "opening-balance-verify", { type: "customer", customerId })).toEqual({ status: "empty" });
  });
});
