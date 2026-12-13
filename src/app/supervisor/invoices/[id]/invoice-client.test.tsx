import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InvoiceDetailsResponse } from "@/lib/api/contracts/invoice-details";
import { ApiClientError } from "@/lib/api/client";
import { persistPendingInvoiceCorrection, readPendingInvoiceCorrection } from "@/lib/api/pending-invoice-correction";
import { RouteBookShell } from "@/app/navigation-shell";
import { SupervisorInvoiceClient } from "./invoice-client";

const { api, router } = vi.hoisted(() => ({
  api: {
    getInvoiceDetails: vi.fn(),
    correctInvoice: vi.fn(),
    recoverInvoiceCorrection: vi.fn(),
  },
  router: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() },
}));

vi.mock("next/navigation", () => ({ useRouter: () => router }));

vi.mock("next/link", () => ({
  default: ({ children, href, onNavigate, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    onNavigate?: (event: { preventDefault: () => void }) => void;
  }) => (
    <a
      href={href}
      {...props}
      onClick={(event) => {
        props.onClick?.(event);
        if (!event.defaultPrevented) {
          onNavigate?.({ preventDefault: () => event.preventDefault() });
          event.preventDefault();
        }
      }}
    >
      {children}
    </a>
  ),
}));

vi.mock("@/lib/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/client")>();
  return {
    ...actual,
    getInvoiceDetails: api.getInvoiceDetails,
    correctInvoice: api.correctInvoice,
    recoverInvoiceCorrection: api.recoverInvoiceCorrection,
  };
});

const invoiceId = "11111111-1111-4111-8111-111111111111";
const lineId = "22222222-2222-4222-8222-222222222222";
const juiceLineId = "33333333-3333-4333-8333-333333333333";
const requestKey = "44444444-4444-4444-8444-444444444444";
const correctionId = "55555555-5555-4555-8555-555555555555";
const supervisorId = "99999999-9999-4999-8999-999999999999";

const originalDetails = {
  success: true,
  data: {
    invoice: { id: invoiceId, number: "12", version: 2, createdAt: "2026-12-01T10:00:00.000Z" },
    vanDay: { id: "66666666-6666-4666-8666-666666666666", vanCode: "VAN-01", businessDate: "2026-12-01", state: "OPEN" },
    visit: { id: "77777777-7777-4777-8777-777777777777", customerName: "Cedar Market" },
    lines: [
      { id: lineId, productName: "Water", unit: "bottle", quantity: 20, unitPriceCents: "100", lineTotalCents: "2000" },
      { id: juiceLineId, productName: "Juice", unit: "case", quantity: 2, unitPriceCents: "250", lineTotalCents: "500" },
    ],
    payments: [
      { id: "88888888-8888-4888-8888-888888888888", amountCents: "2000", receivedAt: "2026-12-01T11:00:00.000Z", receivedBy: "Driver One" },
    ],
    corrections: [],
    totals: { totalCents: "2500", paidCents: "2000", outstandingCents: "500", excessPaymentCents: "0", reviewRequired: false },
  },
} satisfies InvoiceDetailsResponse;

const correctedDetails = {
  ...originalDetails,
  data: {
    ...originalDetails.data,
    invoice: { ...originalDetails.data.invoice, version: 3 },
    lines: [
      { ...originalDetails.data.lines[0], quantity: 15, lineTotalCents: "1500" },
      originalDetails.data.lines[1],
    ],
    corrections: [
      {
        id: correctionId,
        productName: "Water",
        oldQuantity: 20,
        newQuantity: 15,
        reason: "Only 15 bottles were delivered",
        correctedAt: "2026-12-01T12:00:00.000Z",
        correctedBy: "Supervisor Ava",
      },
    ],
    totals: { totalCents: "2000", paidCents: "2000", outstandingCents: "0", excessPaymentCents: "0", reviewRequired: false },
  },
} satisfies InvoiceDetailsResponse;

const correctionResponse = {
  success: true,
  data: {
    correctionId,
    invoiceVersion: 3,
    invoiceTotalCents: "2000",
    invoiceBalanceCents: "0",
    availableQuantity: 85,
    totalPaidCents: "2000",
    outstandingCents: "0",
    excessPaymentCents: "0",
    reviewRequired: false,
  },
};

let uuidMock: ReturnType<typeof vi.fn>;

function renderInvoice() {
  return render(<SupervisorInvoiceClient invoiceId={invoiceId} supervisorId={supervisorId} />);
}

function renderGuardedInvoice() {
  return render(
    <RouteBookShell role="SUPERVISOR" activePath={`/supervisor/invoices/${invoiceId}`}>
      <SupervisorInvoiceClient invoiceId={invoiceId} supervisorId={supervisorId} />
    </RouteBookShell>,
  );
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function savePendingCorrection() {
  expect(persistPendingInvoiceCorrection({
    version: 1,
    supervisorId,
    invoiceId,
    requestKey,
    input: {
      lineId,
      newQuantity: 15,
      expectedInvoiceVersion: 2,
      reason: "Only 15 bottles were delivered",
    },
    oldQuantity: 20,
    productName: "Water",
    state: "unresolved",
  })).toBe(true);
}

function statusAlert(title: string) {
  const element = screen.getByText(title).closest('[role="status"]');
  if (!element) throw new Error(`Status alert not found: ${title}`);
  return element as HTMLElement;
}

async function fillCorrection({
  quantity = "15",
  reason = "Only 15 bottles were delivered",
  line = "Water (20 bottle)",
}: { quantity?: string; reason?: string; line?: string } = {}) {
  await screen.findByRole("heading", { name: "RB-000012" });
  await waitFor(() => expect(screen.getByRole("button", { name: "Submit correction" })).toBeEnabled());
  fireEvent.change(screen.getByLabelText("Invoice line"), { target: { value: line === "Juice (2 case)" ? juiceLineId : lineId } });
  fireEvent.change(screen.getByLabelText("New quantity"), { target: { value: quantity } });
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: reason } });
}

beforeEach(() => {
  vi.clearAllMocks();
  uuidMock = vi.fn(() => requestKey);
  vi.stubGlobal("crypto", { randomUUID: uuidMock });
  api.getInvoiceDetails.mockResolvedValue(originalDetails);
  api.correctInvoice.mockResolvedValue(correctionResponse);
  api.recoverInvoiceCorrection.mockResolvedValue({ status: "unresolved", reason: "missing" });
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe("SupervisorInvoiceClient", () => {
  it("warns before leaving after selecting and editing an invoice correction", async () => {
    renderGuardedInvoice();
    await fillCorrection({ quantity: "15", reason: "  Only 15 bottles were delivered  " });

    fireEvent.click(screen.getByRole("link", { name: "Back to van days" }));

    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByLabelText("Invoice line")).toHaveValue(lineId);
    expect(screen.getByLabelText("New quantity")).toHaveValue(15);
    expect(screen.getByLabelText("Reason")).toHaveValue("  Only 15 bottles were delivered  ");
    expect(router.push).not.toHaveBeenCalled();
    expect(api.correctInvoice).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    expect(screen.getByLabelText("Invoice line")).toHaveValue(lineId);
    expect(screen.getByLabelText("New quantity")).toHaveValue(15);
    expect(screen.getByLabelText("Reason")).toHaveValue("  Only 15 bottles were delivered  ");
  });

  it("leaves an untouched invoice clean and lets the back link proceed", async () => {
    renderGuardedInvoice();
    await screen.findByRole("heading", { name: "RB-000012" });

    const unloadEvent = new Event("beforeunload", { cancelable: true });
    fireEvent(window, unloadEvent);
    expect(unloadEvent.defaultPrevented).toBe(false);
    fireEvent.click(screen.getByRole("link", { name: "Back to van days" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("protects invalid quantity and whitespace-only reason input", async () => {
    renderGuardedInvoice();
    await screen.findByRole("heading", { name: "RB-000012" });
    fireEvent.change(screen.getByLabelText("Invoice line"), { target: { value: lineId } });
    fireEvent.change(screen.getByLabelText("New quantity"), { target: { value: "1.5" } });
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("link", { name: "Back to van days" }));

    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    expect(screen.getByLabelText("Invoice line")).toHaveValue(lineId);
    expect(screen.getByLabelText("New quantity")).toHaveValue(1.5);
    expect(screen.getByLabelText("Reason")).toHaveValue("   ");
    expect(api.correctInvoice).not.toHaveBeenCalled();
  });

  it("clears dirty state when correction fields are reverted to their initial values", async () => {
    renderGuardedInvoice();
    await screen.findByRole("heading", { name: "RB-000012" });
    fireEvent.change(screen.getByLabelText("Invoice line"), { target: { value: lineId } });
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Corrected entry" } });
    fireEvent.change(screen.getByLabelText("Invoice line"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "" } });

    const unloadEvent = new Event("beforeunload", { cancelable: true });
    fireEvent(window, unloadEvent);
    expect(unloadEvent.defaultPrevented).toBe(false);
    fireEvent.click(screen.getByRole("link", { name: "Back to van days" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("discards a correction draft only after confirmation and without mutating", async () => {
    renderGuardedInvoice();
    await fillCorrection();
    fireEvent.click(screen.getByRole("link", { name: "Back to van days" }));
    await screen.findByRole("alertdialog", { name: "Unsaved changes" });
    expect(router.push).not.toHaveBeenCalled();
    expect(api.correctInvoice).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Discard changes and leave" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/van-days"));
    expect(api.correctInvoice).not.toHaveBeenCalled();
  });

  it("guards sidebar navigation and sign-out while correction fields are dirty", async () => {
    renderGuardedInvoice();
    await fillCorrection();
    fireEvent.click(screen.getByRole("link", { name: "Products" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("removes the dirty registration and beforeunload handler when the invoice unmounts", async () => {
    const view = renderGuardedInvoice();
    fireEvent.change(await screen.findByLabelText("Invoice line"), { target: { value: lineId } });
    const dirtyUnload = new Event("beforeunload", { cancelable: true });
    fireEvent(window, dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    view.unmount();
    const cleanUnload = new Event("beforeunload", { cancelable: true });
    fireEvent(window, cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);
  });

  it("does not let a late correction response clear a newer invoice draft", async () => {
    const secondInvoiceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const secondDetails: InvoiceDetailsResponse = {
      ...originalDetails,
      data: {
        ...originalDetails.data,
        invoice: { ...originalDetails.data.invoice, id: secondInvoiceId, number: "13" },
      },
    };
    let resolveCorrection!: (value: typeof correctionResponse) => void;
    api.correctInvoice.mockImplementation(() => new Promise((resolve) => { resolveCorrection = resolve; }));
    const view = render(
      <RouteBookShell role="SUPERVISOR">
        <SupervisorInvoiceClient invoiceId={invoiceId} supervisorId={supervisorId} />
      </RouteBookShell>,
    );
    await fillCorrection();
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));
    await waitFor(() => expect(api.correctInvoice).toHaveBeenCalledTimes(1));

    api.getInvoiceDetails.mockImplementation(async (requestedInvoiceId: string) =>
      requestedInvoiceId === secondInvoiceId ? secondDetails : originalDetails,
    );
    view.rerender(
      <RouteBookShell role="SUPERVISOR">
        <SupervisorInvoiceClient invoiceId={secondInvoiceId} supervisorId={supervisorId} />
      </RouteBookShell>,
    );
    expect(await screen.findByRole("heading", { name: "RB-000013" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Invoice line"), { target: { value: juiceLineId } });
    fireEvent.change(screen.getByLabelText("New quantity"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Second invoice draft" } });

    await act(async () => { resolveCorrection(correctionResponse); });

    expect(screen.getByRole("heading", { name: "RB-000013" })).toBeInTheDocument();
    expect(screen.getByLabelText("Invoice line")).toHaveValue(juiceLineId);
    expect(screen.getByLabelText("New quantity")).toHaveValue(1);
    expect(screen.getByLabelText("Reason")).toHaveValue("Second invoice draft");
    const unloadEvent = new Event("beforeunload", { cancelable: true });
    fireEvent(window, unloadEvent);
    expect(unloadEvent.defaultPrevented).toBe(true);
  });

  it("does not restore or remove another supervisor's invoice recovery and guard state", async () => {
    const secondSupervisorId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    savePendingCorrection();
    const view = render(
      <RouteBookShell role="SUPERVISOR">
        <SupervisorInvoiceClient invoiceId={invoiceId} supervisorId={supervisorId} />
      </RouteBookShell>,
    );
    expect(await screen.findByText(/No receipt is available yet/)).toBeInTheDocument();
    expect(api.correctInvoice).not.toHaveBeenCalled();

    view.rerender(
      <RouteBookShell role="SUPERVISOR">
        <SupervisorInvoiceClient invoiceId={invoiceId} supervisorId={secondSupervisorId} />
      </RouteBookShell>,
    );
    await screen.findByRole("heading", { name: "RB-000012" });
    expect(screen.queryByText("Correction outcome unresolved")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit correction" })).toBeEnabled();
    expect(router.push).not.toHaveBeenCalled();
    expect(api.recoverInvoiceCorrection).toHaveBeenCalledTimes(1);
    expect(api.correctInvoice).not.toHaveBeenCalled();
    const cleanUnload = new Event("beforeunload", { cancelable: true });
    fireEvent(window, cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);
  });

  it("loads and displays the authoritative invoice, day, lines, totals, and history", async () => {
    renderInvoice();

    expect(screen.getByRole("status")).toHaveTextContent("Loading invoice details");
    expect(await screen.findByRole("heading", { name: "RB-000012" })).toBeInTheDocument();
    expect(screen.getByText("Cedar Market")).toBeInTheDocument();
    expect(screen.getByText("OPEN", { selector: "dd" })).toBeInTheDocument();
    expect(screen.getByText("Water")).toBeInTheDocument();
    expect(screen.getByText("Juice")).toBeInTheDocument();
    expect(screen.getAllByText("$20.00")).toHaveLength(2);
    expect(screen.getAllByText("$5.00")).toHaveLength(2);
    expect(screen.getByText("No corrections recorded.")).toBeInTheDocument();
    expect(api.getInvoiceDetails).toHaveBeenCalledWith(invoiceId, expect.anything());
  });

  it("keeps the newer recovery snapshot when the initial invoice read finishes later", async () => {
    const initialRead = deferred<InvoiceDetailsResponse>();
    savePendingCorrection();
    api.getInvoiceDetails
      .mockImplementationOnce(() => initialRead.promise)
      .mockResolvedValueOnce(correctedDetails);
    api.recoverInvoiceCorrection.mockResolvedValueOnce({ status: "confirmed", response: correctionResponse });

    renderInvoice();
    await waitFor(() => expect(api.getInvoiceDetails).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Only 15 bottles were delivered")).toBeInTheDocument();
    const waterRow = screen.getByRole("row", { name: /Water/ });
    expect(waterRow).toHaveTextContent("15");
    expect(screen.getByText("Corrected by Supervisor Ava")).toBeInTheDocument();

    await act(async () => { initialRead.resolve(originalDetails); });

    expect(screen.getByRole("row", { name: /Water/ })).toHaveTextContent("15");
    expect(screen.getByText("Only 15 bottles were delivered")).toBeInTheDocument();
    await fillCorrection({ line: "Water (15 bottle)", quantity: "14" });
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));
    await waitFor(() => expect(api.correctInvoice).toHaveBeenCalledTimes(1));
    expect(api.correctInvoice).toHaveBeenCalledWith(
      invoiceId,
      expect.objectContaining({ newQuantity: 14, expectedInvoiceVersion: 3 }),
      expect.any(String),
    );
  });

  it("ignores a stale initial-read failure after recovery has loaded current invoice details", async () => {
    const initialRead = deferred<InvoiceDetailsResponse>();
    savePendingCorrection();
    api.getInvoiceDetails
      .mockImplementationOnce(() => initialRead.promise)
      .mockResolvedValueOnce(correctedDetails);
    api.recoverInvoiceCorrection.mockResolvedValueOnce({ status: "confirmed", response: correctionResponse });

    renderInvoice();
    await waitFor(() => expect(api.getInvoiceDetails).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Only 15 bottles were delivered")).toBeInTheDocument();

    await act(async () => { initialRead.reject(new Error("stale read failed")); });

    expect(screen.queryByText("Invoice details may be out of date")).not.toBeInTheDocument();
    expect(screen.getByText("Only 15 bottles were delivered")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit correction" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Refresh invoice details" })).toBeEnabled();
  });

  it("shows a retry action when invoice details cannot be loaded", async () => {
    api.getInvoiceDetails
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(originalDetails);
    renderInvoice();

    expect(await screen.findByText("Unable to load invoice")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "RB-000012" })).toBeInTheDocument();
  });

  it.each(["CLOSED", "PREPARING"] as const)("keeps a %s day read-only", async (state) => {
    api.getInvoiceDetails.mockResolvedValueOnce({
      ...originalDetails,
      data: { ...originalDetails.data, vanDay: { ...originalDetails.data.vanDay, state } },
    });
    renderGuardedInvoice();

    expect(await screen.findByRole("heading", { name: "RB-000012" })).toBeInTheDocument();
    expect(screen.getByText("Read-only invoice")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Submit correction" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("New quantity")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Back to van days" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("retains a dirty correction when refresh finds that the van day closed", async () => {
    const closedDetails: InvoiceDetailsResponse = {
      ...originalDetails,
      data: { ...originalDetails.data, vanDay: { ...originalDetails.data.vanDay, state: "CLOSED" } },
    };
    api.getInvoiceDetails.mockResolvedValueOnce(originalDetails).mockResolvedValueOnce(closedDetails);
    renderGuardedInvoice();
    await screen.findByRole("heading", { name: "RB-000012" });
    fireEvent.change(screen.getByLabelText("Invoice line"), { target: { value: lineId } });
    const dirtyUnload = new Event("beforeunload", { cancelable: true });
    fireEvent(window, dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Refresh invoice details" }));
    expect(await screen.findByText("Read-only invoice")).toBeInTheDocument();
    expect(statusAlert("Unsaved correction draft retained")).toHaveTextContent("Water: 20");
    const retainedUnload = new Event("beforeunload", { cancelable: true });
    fireEvent(window, retainedUnload);
    expect(retainedUnload.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole("link", { name: "Back to van days" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Discard changes and leave" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/supervisor/van-days"));
    expect(api.correctInvoice).not.toHaveBeenCalled();
  });

  it("requires review before a dirty correction can use a newer invoice version after refresh", async () => {
    const newerDetails: InvoiceDetailsResponse = {
      ...originalDetails,
      data: {
        ...originalDetails.data,
        invoice: { ...originalDetails.data.invoice, version: 3 },
        lines: [{ ...originalDetails.data.lines[0], quantity: 18, lineTotalCents: "1800" }, originalDetails.data.lines[1]],
        totals: { totalCents: "2300", paidCents: "2000", outstandingCents: "300", excessPaymentCents: "0", reviewRequired: false },
      },
    };
    api.getInvoiceDetails.mockResolvedValueOnce(originalDetails).mockResolvedValueOnce(newerDetails);
    renderGuardedInvoice();
    await fillCorrection({ quantity: "15", reason: "Only 15 bottles were delivered" });
    fireEvent.click(screen.getByRole("button", { name: "Refresh invoice details" }));

    expect(await screen.findByText("I reviewed the latest invoice")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit correction" })).toBeDisabled();
    expect(screen.getByRole("row", { name: /Water/ })).toHaveTextContent("18");
    expect(screen.getByText("Invoice total").parentElement).toHaveTextContent("$23.00");
    expect(screen.getByText("Total paid").parentElement).toHaveTextContent("$20.00");
    expect(screen.getByText("Outstanding").parentElement).toHaveTextContent("$3.00");
    expect(screen.getByLabelText("New quantity")).toHaveValue(15);
    expect(screen.getByLabelText("Reason")).toHaveValue("Only 15 bottles were delivered");
    expect(api.correctInvoice).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "I reviewed the latest invoice" }));
    expect(screen.getByRole("button", { name: "Submit correction" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));
    await waitFor(() => expect(api.correctInvoice).toHaveBeenCalledWith(
      invoiceId,
      expect.objectContaining({ newQuantity: 15, expectedInvoiceVersion: 3 }),
      requestKey,
    ));
  });

  it("keeps submission blocked when retrying a failed refresh reveals a newer invoice version", async () => {
    const newerDetails: InvoiceDetailsResponse = {
      ...originalDetails,
      data: { ...originalDetails.data, invoice: { ...originalDetails.data.invoice, version: 3 } },
    };
    api.getInvoiceDetails
      .mockResolvedValueOnce(originalDetails)
      .mockRejectedValueOnce(new Error("refresh unavailable"))
      .mockResolvedValueOnce(newerDetails);
    renderGuardedInvoice();
    await fillCorrection({ quantity: "15", reason: "Only 15 bottles were delivered" });
    fireEvent.click(screen.getByRole("button", { name: "Refresh invoice details" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Invoice details may be out of date");
    expect(screen.getByRole("button", { name: "Submit correction" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Try refreshing details" }));
    expect(await screen.findByText("I reviewed the latest invoice")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit correction" })).toBeDisabled();
    expect(screen.getByLabelText("New quantity")).toHaveValue(15);
    expect(api.correctInvoice).not.toHaveBeenCalled();
  });

  it("allows line selection and prefills that line's current quantity", async () => {
    renderInvoice();
    await screen.findByRole("heading", { name: "RB-000012" });

    fireEvent.change(screen.getByLabelText("Invoice line"), { target: { value: juiceLineId } });

    expect(screen.getByLabelText("New quantity")).toHaveValue(2);
  });

  it("shows quantity and reason validation errors beside their fields", async () => {
    renderGuardedInvoice();
    await screen.findByRole("heading", { name: "RB-000012" });
    fireEvent.change(screen.getByLabelText("Invoice line"), { target: { value: lineId } });
    fireEvent.change(screen.getByLabelText("New quantity"), { target: { value: "1.5" } });
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: " bad " } });
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));

    expect(screen.getByLabelText("New quantity")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Enter a whole number from 1 to 1,000,000.")).toBeInTheDocument();
    expect(screen.getByLabelText("Reason")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Enter a reason with at least 5 characters.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("New quantity")).toHaveFocus());
    expect(api.correctInvoice).not.toHaveBeenCalled();
    expect(uuidMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "Back to van days" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByLabelText("New quantity")).toHaveValue(1.5);
    expect(screen.getByLabelText("Reason")).toHaveValue(" bad ");
  });

  it("submits the selected line, entered quantity, loaded version, and one generated key", async () => {
    renderInvoice();
    await fillCorrection({ reason: "  Only 15 bottles were delivered  " });
    api.correctInvoice.mockImplementation(async () => {
      expect(readPendingInvoiceCorrection("99999999-9999-4999-8999-999999999999", invoiceId).status).toBe("pending");
      return correctionResponse;
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));

    await waitFor(() => expect(api.correctInvoice).toHaveBeenCalledWith(
      invoiceId,
      {
        lineId,
        newQuantity: 15,
        expectedInvoiceVersion: 2,
        reason: "Only 15 bottles were delivered",
      },
      requestKey,
    ));
    expect(uuidMock).toHaveBeenCalledTimes(1);
  });

  it("does not send a correction if session storage fails before submission", async () => {
    renderInvoice();
    await fillCorrection();
    const originalSessionStorage = window.sessionStorage;
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: () => { throw new Error("storage disabled"); },
        removeItem: () => undefined,
        clear: () => undefined,
        key: () => null,
        length: 0,
      } satisfies Storage,
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));
    Object.defineProperty(window, "sessionStorage", { configurable: true, value: originalSessionStorage });

    expect(await screen.findByText(/The correction was not submitted/)).toBeInTheDocument();
    expect(screen.getAllByRole("alert").some((alert) => alert.textContent?.includes("No request was sent"))).toBe(true);
    expect(api.correctInvoice).not.toHaveBeenCalled();
  });

  it("prevents duplicate button and form submissions while a correction is pending", async () => {
    let resolveCorrection!: (value: typeof correctionResponse) => void;
    api.correctInvoice.mockImplementation(() => new Promise((resolve) => { resolveCorrection = resolve; }));
    renderGuardedInvoice();
    await fillCorrection();

    const form = screen.getByRole("button", { name: "Submit correction" }).closest("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);
    fireEvent.submit(form!);

    expect(api.correctInvoice).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Submit correction" })).toBeDisabled();
    fireEvent.click(screen.getByRole("link", { name: "Back to van days" }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Discard changes and leave" })).not.toBeInTheDocument();
    resolveCorrection(correctionResponse);
    await screen.findByText("Correction confirmed");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalledWith("/supervisor/van-days");
  });

  it("shows the correction result and refreshed history, including excess review", async () => {
    api.correctInvoice.mockResolvedValue({
      ...correctionResponse,
      data: { ...correctionResponse.data, invoiceTotalCents: "1500", invoiceBalanceCents: "-500", outstandingCents: "0", excessPaymentCents: "500", reviewRequired: true },
    });
    const correctedWithExcess: InvoiceDetailsResponse = {
      ...correctedDetails,
      data: {
        ...correctedDetails.data,
        lines: [correctedDetails.data.lines[0]],
        totals: { totalCents: "1500", paidCents: "2000", outstandingCents: "0", excessPaymentCents: "500", reviewRequired: true },
      },
    };
    api.getInvoiceDetails
      .mockResolvedValueOnce(originalDetails)
      .mockResolvedValueOnce(correctedWithExcess);

    renderGuardedInvoice();
    await fillCorrection();
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));

    expect(await screen.findByText("Correction confirmed")).toBeInTheDocument();
    expect(statusAlert("Correction confirmed")).toHaveTextContent("Water: 20 to 15");
    expect(screen.getByText("New invoice total").parentElement).toHaveTextContent("$15.00");
    expect(within(statusAlert("Correction confirmed")).getByText("Outstanding").parentElement).toHaveTextContent("$0.00");
    expect(screen.getByText("Available stock after correction").parentElement).toHaveTextContent("85");
    expect(screen.getByText("Total paid (unchanged)").parentElement).toHaveTextContent("$20.00");
    expect(screen.getByText(/\$5\.00 excess payment is pending review/)).toBeInTheDocument();
    expect(screen.getByText(/Corrected by Supervisor Ava/)).toBeInTheDocument();
    expect(screen.getByText("Only 15 bottles were delivered")).toBeInTheDocument();
    expect(api.getInvoiceDetails).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: /refund|apply credit/i })).not.toBeInTheDocument();
    const cleanUnload = new Event("beforeunload", { cancelable: true });
    fireEvent(window, cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);
    fireEvent.click(screen.getByRole("link", { name: "Back to van days" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("keeps confirmed success when the detail refresh fails and only retries the read", async () => {
    api.getInvoiceDetails
      .mockResolvedValueOnce(originalDetails)
      .mockRejectedValueOnce(new Error("refresh offline"))
      .mockResolvedValueOnce(correctedDetails);
    renderInvoice();
    await fillCorrection();
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));

    expect(await screen.findByText("Correction confirmed")).toBeInTheDocument();
    expect(statusAlert("Correction confirmed")).toHaveTextContent("Water: 20 to 15");
    expect(await screen.findByRole("alert")).toHaveTextContent("Invoice details may be out of date");
    fireEvent.click(screen.getByRole("button", { name: "Try refreshing details" }));
    expect(await screen.findByText(/Corrected by Supervisor Ava/)).toBeInTheDocument();
    expect(api.correctInvoice).toHaveBeenCalledTimes(1);
  });

  it("keeps an uncertain request and blocks new correction submissions", async () => {
    api.correctInvoice.mockRejectedValueOnce(new ApiClientError(
      "network timeout",
      0,
      "TIMEOUT",
      true,
    ));
    renderInvoice();
    await fillCorrection();
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));

    expect(await screen.findByText("Correction outcome unresolved")).toBeInTheDocument();
    expect(statusAlert("Correction outcome unresolved")).toHaveTextContent("remains unresolved");
    expect(screen.getByLabelText("New quantity")).toBeDisabled();
    const form = screen.getByLabelText("Reason").closest("form");
    fireEvent.submit(form!);
    expect(api.correctInvoice).toHaveBeenCalledTimes(1);
    expect(uuidMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Check correction status" }));
    await waitFor(() => expect(api.recoverInvoiceCorrection).toHaveBeenCalledWith(invoiceId, requestKey));
    expect(await screen.findByText(/No receipt is available yet/)).toBeInTheDocument();
    expect(statusAlert("Correction outcome unresolved")).toHaveTextContent("No receipt is available yet");
    expect(api.correctInvoice).toHaveBeenCalledTimes(1);
    expect(uuidMock).toHaveBeenCalledTimes(1);
  });

  it("keeps a restored pending correction protected without offering discard or resubmitting", async () => {
    savePendingCorrection();
    renderGuardedInvoice();
    expect(await screen.findByText(/No receipt is available yet/)).toBeInTheDocument();
    expect(api.correctInvoice).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("link", { name: "Back to van days" }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Discard changes and leave" })).not.toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalled();
    expect(api.correctInvoice).not.toHaveBeenCalled();
  });

  it("preserves correction inputs and releases the navigation lock after a definitive rejection", async () => {
    api.correctInvoice.mockRejectedValueOnce(new ApiClientError("forbidden", 403, "ROLE_FORBIDDEN"));
    renderGuardedInvoice();
    await fillCorrection({ quantity: "15", reason: "  Only 15 bottles were delivered  " });
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));
    expect(await screen.findByText("You are not authorized to correct this invoice.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: "Back to van days" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByLabelText("Invoice line")).toHaveValue(lineId);
    expect(screen.getByLabelText("New quantity")).toHaveValue(15);
    expect(screen.getByLabelText("Reason")).toHaveValue("  Only 15 bottles were delivered  ");
    expect(screen.getByRole("button", { name: "Discard changes and leave" })).toBeInTheDocument();
    expect(readPendingInvoiceCorrection(supervisorId, invoiceId)).toEqual({ status: "empty" });
    expect(router.push).not.toHaveBeenCalled();
  });

  it("recovers a timed-out correction from its receipt and clears the saved operation", async () => {
    api.correctInvoice.mockRejectedValueOnce(new ApiClientError("timeout", 0, "TIMEOUT", true));
    api.recoverInvoiceCorrection.mockResolvedValueOnce({ status: "confirmed", response: correctionResponse });
    renderInvoice();
    await fillCorrection();
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));
    await screen.findByText("Correction outcome unresolved");

    fireEvent.click(screen.getByRole("button", { name: "Check correction status" }));

    expect(await screen.findByText("Correction confirmed")).toBeInTheDocument();
    expect(api.correctInvoice).toHaveBeenCalledTimes(1);
    expect(readPendingInvoiceCorrection("99999999-9999-4999-8999-999999999999", invoiceId)).toEqual({ status: "empty" });
  });

  it("retries with the original key, payload and invoice version", async () => {
    api.correctInvoice
      .mockRejectedValueOnce(new ApiClientError("timeout", 0, "TIMEOUT", true))
      .mockResolvedValueOnce(correctionResponse);
    renderInvoice();
    await fillCorrection({ reason: "  Only 15 bottles were delivered  " });
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));
    await screen.findByText("Correction outcome unresolved");
    fireEvent.click(screen.getByRole("button", { name: "Check correction status" }));
    await screen.findByText(/No receipt is available yet/);
    fireEvent.click(screen.getByRole("button", { name: "Retry same correction" }));

    expect(await screen.findByText("Correction confirmed")).toBeInTheDocument();
    expect(api.correctInvoice).toHaveBeenNthCalledWith(2, invoiceId, {
      lineId,
      newQuantity: 15,
      expectedInvoiceVersion: 2,
      reason: "Only 15 bottles were delivered",
    }, requestKey);
    expect(uuidMock).toHaveBeenCalledTimes(1);
  });

  it("restores pending state after unmount and checks the receipt without mutating on mount", async () => {
    api.correctInvoice.mockRejectedValueOnce(new ApiClientError("timeout", 0, "TIMEOUT", true));
    const first = renderInvoice();
    await fillCorrection();
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));
    await screen.findByText("Correction outcome unresolved");
    first.unmount();

    renderInvoice();
    expect(await screen.findByText(/No receipt is available yet/)).toBeInTheDocument();
    expect(api.recoverInvoiceCorrection).toHaveBeenCalledWith(invoiceId, requestKey);
    expect(api.correctInvoice).toHaveBeenCalledTimes(1);
  });

  it("blocks a damaged saved operation without overwriting or mutating it", async () => {
    window.sessionStorage.setItem(
      "routebook:pending-invoice-correction:v1:99999999-9999-4999-8999-999999999999:11111111-1111-4111-8111-111111111111",
      "{broken-json",
    );
    renderInvoice();

    expect(await screen.findByText(/saved correction record is damaged/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit correction" })).toBeDisabled();
    expect(api.correctInvoice).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem("routebook:pending-invoice-correction:v1:99999999-9999-4999-8999-999999999999:11111111-1111-4111-8111-111111111111")).toBe("{broken-json");
  });

  it("retains the original pending operation when a same-key retry is rejected", async () => {
    api.correctInvoice
      .mockRejectedValueOnce(new ApiClientError("timeout", 0, "TIMEOUT", true))
      .mockRejectedValueOnce(new ApiClientError("forbidden", 403, "ROLE_FORBIDDEN"));
    renderInvoice();
    await fillCorrection();
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));
    await screen.findByText("Correction outcome unresolved");
    fireEvent.click(screen.getByRole("button", { name: "Check correction status" }));
    await screen.findByText(/No receipt is available yet/);
    fireEvent.click(screen.getByRole("button", { name: "Retry same correction" }));

    expect(await screen.findByText(/original operation is still unresolved/)).toBeInTheDocument();
    expect(readPendingInvoiceCorrection("99999999-9999-4999-8999-999999999999", invoiceId).status).toBe("pending");
    expect(api.correctInvoice).toHaveBeenNthCalledWith(2, invoiceId, expect.objectContaining({ expectedInvoiceVersion: 2 }), requestKey);
    expect(screen.getByRole("button", { name: "Submit correction" })).toBeDisabled();
  });

  it("clears a terminal same-key rejection only after receipt lookup confirms no committed operation", async () => {
    api.correctInvoice
      .mockRejectedValueOnce(new ApiClientError("timeout", 0, "TIMEOUT", true))
      .mockRejectedValueOnce(new ApiClientError("stale", 409, "STALE_VERSION"));
    api.recoverInvoiceCorrection
      .mockResolvedValueOnce({ status: "unresolved", reason: "missing" })
      .mockResolvedValueOnce({ status: "unresolved", reason: "missing" });
    renderInvoice();
    await fillCorrection();
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));
    await screen.findByText("Correction outcome unresolved");
    fireEvent.click(screen.getByRole("button", { name: "Check correction status" }));
    await screen.findByText(/No receipt is available yet/);
    fireEvent.click(screen.getByRole("button", { name: "Retry same correction" }));

    expect(await screen.findAllByText("This invoice changed. Refresh it before correcting.")).not.toHaveLength(0);
    expect(api.recoverInvoiceCorrection).toHaveBeenCalledTimes(2);
    expect(readPendingInvoiceCorrection("99999999-9999-4999-8999-999999999999", invoiceId)).toEqual({ status: "empty" });
    expect(screen.getByRole("button", { name: "Submit correction" })).toBeDisabled();
  });

  it("prevents overlapping receipt checks and same-key retries", async () => {
    api.correctInvoice.mockRejectedValueOnce(new ApiClientError("timeout", 0, "TIMEOUT", true));
    renderInvoice();
    await fillCorrection();
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));
    await screen.findByRole("button", { name: "Check correction status" });

    let finishLookup!: (value: { status: "unresolved"; reason: "missing" }) => void;
    api.recoverInvoiceCorrection.mockImplementationOnce(() => new Promise((resolve) => { finishLookup = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "Check correction status" }));
    fireEvent.click(screen.getByRole("button", { name: "Check correction status" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry same correction" }));

    expect(api.recoverInvoiceCorrection).toHaveBeenCalledTimes(1);
    expect(api.correctInvoice).toHaveBeenCalledTimes(1);
    finishLookup({ status: "unresolved", reason: "missing" });
    expect(await screen.findByText(/No receipt is available yet/)).toBeInTheDocument();
  });

  it.each([
    new Error("network offline"),
    new ApiClientError("timeout", 0, "TIMEOUT", true),
    new ApiClientError("aborted", 0, "REQUEST_ABORTED", true),
    new ApiClientError("malformed", 502, "INVALID_RESPONSE", true),
    new ApiClientError("server unavailable", 503, "TRANSACTION_RETRYABLE", true, true),
  ])("retains the saved operation after uncertain failure: %s", async (failure) => {
    api.correctInvoice.mockRejectedValueOnce(failure);
    renderInvoice();
    await fillCorrection();
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));

    expect(await screen.findByText("Correction outcome unresolved")).toBeInTheDocument();
    expect(readPendingInvoiceCorrection("99999999-9999-4999-8999-999999999999", invoiceId).status).toBe("pending");
    expect(screen.getByRole("button", { name: "Submit correction" })).toBeDisabled();
  });

  it("requires explicit review after STALE_VERSION and reloads the latest invoice", async () => {
    api.correctInvoice.mockRejectedValueOnce(new ApiClientError("stale", 409, "STALE_VERSION"));
    api.getInvoiceDetails.mockResolvedValueOnce(originalDetails).mockResolvedValueOnce({
      ...originalDetails,
      data: { ...originalDetails.data, invoice: { ...originalDetails.data.invoice, version: 3 } },
    });
    renderGuardedInvoice();
    await fillCorrection();
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));

    expect(await screen.findAllByText("This invoice changed. Refresh it before correcting.")).not.toHaveLength(0);
    expect(await screen.findByText("I reviewed the latest invoice")).toBeInTheDocument();
    expect(api.getInvoiceDetails).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Submit correction" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "I reviewed the latest invoice" }));
    expect(screen.getByRole("button", { name: "Submit correction" })).toBeEnabled();
    fireEvent.click(screen.getByRole("link", { name: "Back to van days" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByLabelText("Invoice line")).toHaveValue(lineId);
    expect(screen.getByLabelText("New quantity")).toHaveValue(15);
    expect(screen.getByLabelText("Reason")).toHaveValue("Only 15 bottles were delivered");
  });

  it.each([
    ["NO_CHANGE", 422, "Enter a quantity different from the current quantity."],
    ["INSUFFICIENT_STOCK", 409, "There is not enough available stock for that quantity."],
    ["DAY_CLOSED", 409, "This van day is closed. Corrections are disabled."],
    ["DAY_NOT_OPEN", 409, "This van day is not open. Corrections are disabled until its status changes."],
    ["INVALID_REQUEST", 422, "Check the quantity and reason, then try again."],
    ["INVALID_CSRF_TOKEN", 403, "The security token expired. Refresh the page before trying again."],
    ["ROLE_FORBIDDEN", 403, "You are not authorized to correct this invoice."],
    ["STAFF_PROFILE_INACTIVE", 403, "Your staff profile is inactive. Contact an administrator before correcting this invoice."],
    ["UNAUTHENTICATED", 401, "Your session has expired. Sign in again before correcting this invoice."],
  ])("handles %s with safe feedback", async (code, status, message) => {
    api.correctInvoice.mockRejectedValueOnce(new ApiClientError("unsafe internal detail", status, code));
    renderInvoice();
    await fillCorrection();
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));

    expect(await screen.findAllByText(message)).not.toHaveLength(0);
    expect(screen.queryByText("unsafe internal detail")).not.toBeInTheDocument();
    expect(readPendingInvoiceCorrection("99999999-9999-4999-8999-999999999999", invoiceId)).toEqual({ status: "empty" });
    if (code === "DAY_CLOSED") {
      expect(screen.queryByRole("button", { name: "Submit correction" })).not.toBeInTheDocument();
    }
    if (code === "INVALID_REQUEST") {
      expect(screen.getByLabelText("New quantity")).not.toHaveAttribute("aria-invalid", "true");
      expect(screen.getByLabelText("Reason")).not.toHaveAttribute("aria-invalid", "true");
    }
  });

  it("uses safe generic feedback for unexpected structured errors", async () => {
    api.correctInvoice.mockRejectedValueOnce(new ApiClientError("internal database stack", 400, "UNEXPECTED_BACKEND_CODE"));
    renderInvoice();
    await fillCorrection();
    fireEvent.click(screen.getByRole("button", { name: "Submit correction" }));

    expect(await screen.findByText("The correction could not be completed. Review the invoice and try again.")).toBeInTheDocument();
    expect(screen.queryByText("internal database stack")).not.toBeInTheDocument();
  });
});
