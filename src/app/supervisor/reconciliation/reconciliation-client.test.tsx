import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiClientError } from "@/lib/api/client";
import type { CloseDayResponse, ReconciliationPreviewResponse } from "@/lib/api/contracts/reconciliation";
import { persistPendingVanDayClose, readPendingVanDayClose, type PendingVanDayClose } from "@/lib/api/pending-van-day-close";
import { SupervisorReconciliationClient } from "./reconciliation-client";

const { api, navigation } = vi.hoisted(() => ({
  api: {
    getVanDays: vi.fn(),
    getVanDayReconciliation: vi.fn(),
    closeVanDay: vi.fn(),
    recoverVanDayClose: vi.fn(),
  },
  navigation: { replace: vi.fn() },
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: navigation.replace }) }));
vi.mock("@/lib/api/supervisor-van-days", () => api);

const dayId = "f1fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const otherDayId = "f2fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const waterId = "a4fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const juiceId = "a5fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const customerId = "b4fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const requestKey = "c1fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const supervisorId = "e1fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const otherSupervisorId = "e2fd4d8c-5936-4ec5-9cc9-8d7906359b3d";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function makeDay(id = dayId, vanCode = "VAN-A", state: "PREPARING" | "OPEN" | "CLOSED" = "OPEN") {
  return {
    id,
    vanCode,
    businessDate: "2026-06-01",
    state,
    revision: 3,
    driver: { id: "d1fd4d8c-5936-4ec5-9cc9-8d7906359b3d", displayName: "Driver One" },
    load: [],
    visits: [],
  };
}

const products = [
  { productId: waterId, name: "Water", unit: "bottle", openingQuantity: 100, soldQuantity: 15, expectedQuantity: 85, countedQuantity: null, differenceQuantity: null },
  { productId: juiceId, name: "Juice", unit: "case", openingQuantity: 0, soldQuantity: 0, expectedQuantity: 0, countedQuantity: null, differenceQuantity: null },
];

function openPreview(
  id = dayId,
  revision = 3,
  state: "PREPARING" | "OPEN" = "OPEN",
  dayProducts = products,
): ReconciliationPreviewResponse {
  return {
    success: true,
    data: {
      vanDay: { id, vanCode: id === dayId ? "VAN-A" : "VAN-B", businessDate: "2026-06-01", state, revision },
      status: "PREVIEW",
      expectedCashCents: "1500",
      countedCashCents: null,
      cashDifferenceCents: null,
      products: dayProducts,
      customers: [{
        customerId,
        displayName: "Cedar Market",
        openingBalanceCents: "0",
        invoiceTotalCents: "1500",
        paidCents: "1500",
        signedBalanceCents: "0",
        invoiceOutstandingTotalCents: "0",
        excessPendingReviewTotalCents: "0",
        reviewRequired: false,
      }],
      reviewRequired: false,
    },
  };
}

function excessReviewPreview(): ReconciliationPreviewResponse {
  const preview = openPreview();
  return {
    ...preview,
    data: {
      ...preview.data,
      expectedCashCents: "2000",
      customers: preview.data.customers.map((customer) => ({
        ...customer,
        paidCents: "2000",
        signedBalanceCents: "-500",
        excessPendingReviewTotalCents: "500",
        reviewRequired: true,
      })),
      reviewRequired: true,
    },
  };
}

function closedPreview(
  id = dayId,
  revision = 4,
  waterCount = 85,
  waterDifference = 0,
  countedCashCents = "1500",
  cashDifferenceCents = "0",
): ReconciliationPreviewResponse {
  return {
    ...openPreview(id, revision),
    data: {
      ...openPreview(id, revision).data,
      vanDay: { ...openPreview(id, revision).data.vanDay, state: "CLOSED" },
      status: "SAVED",
      countedCashCents,
      cashDifferenceCents,
      products: [
        { ...products[0]!, countedQuantity: waterCount, differenceQuantity: waterDifference },
        { ...products[1]!, countedQuantity: 0, differenceQuantity: 0 },
      ],
    },
  };
}

function closeResponse({
  id = dayId,
  waterCount = 85,
  waterDifference = 0,
  expectedCash = "1500",
  countedCash = "1500",
  cashDifference = "0",
}: {
  id?: string;
  waterCount?: number;
  waterDifference?: number;
  expectedCash?: string;
  countedCash?: string;
  cashDifference?: string;
} = {}): CloseDayResponse {
  return {
    success: true,
    data: {
      vanDay: { ...openPreview(id).data.vanDay, state: "CLOSED", revision: 4 },
      cash: { expectedCents: expectedCash, countedCents: countedCash, differenceCents: cashDifference },
      products: [
        { productId: waterId, expectedQuantity: 85, countedQuantity: waterCount, differenceQuantity: waterDifference },
        { productId: juiceId, expectedQuantity: 0, countedQuantity: 0, differenceQuantity: 0 },
      ],
    },
  };
}

function installApi(days = [makeDay()]) {
  api.getVanDays.mockResolvedValue({ data: { vanDays: days, staff: [], nextCursor: null } });
  api.getVanDayReconciliation.mockImplementation(async (id: string) => openPreview(id));
  api.closeVanDay.mockImplementation(async () => ({ data: closeResponse(), replayed: false }));
  api.recoverVanDayClose.mockResolvedValue({ status: "unresolved", reason: "missing" });
}

function renderScreen(initialVanDayId = dayId) {
  return render(<SupervisorReconciliationClient initialVanDayId={initialVanDayId} supervisorId={supervisorId} />);
}

function pendingOperation(overrides: Partial<PendingVanDayClose> = {}): PendingVanDayClose {
  return {
    version: 1,
    supervisorId,
    vanDayId: dayId,
    requestKey,
    expectedRevision: 3,
    request: {
      expectedRevision: 3,
      countedCashCents: "1500",
      counts: [
        { productId: waterId, countedQuantity: 85 },
        { productId: juiceId, countedQuantity: 0 },
      ],
    },
    state: "unresolved",
    ...overrides,
  };
}

async function waitForOpenPreview() {
  await screen.findByRole("heading", { name: "VAN-A" });
  await screen.findByLabelText("Counted quantity for Water");
  await screen.findByLabelText("Counted quantity for Juice");
}

function enterCounts({ water = "85", juice = "0", cash = "15.00" } = {}) {
  fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: water } });
  fireEvent.change(screen.getByLabelText("Counted quantity for Juice"), { target: { value: juice } });
  fireEvent.change(screen.getByLabelText("Counted cash (dollars)"), { target: { value: cash } });
}

async function showConfirmation(vanCode = "VAN-A") {
  fireEvent.click(screen.getByRole("button", { name: "Review closing" }));
  return screen.findByRole("heading", { name: new RegExp(`Close ${vanCode} permanently`) });
}

describe("supervisor reconciliation screen", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    window.sessionStorage.clear();
    installApi();
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(requestKey);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("loads an OPEN preview, starts counts blank, and shows current customer balances and excess review", async () => {
    api.getVanDayReconciliation.mockResolvedValueOnce(excessReviewPreview());
    renderScreen();
    await waitForOpenPreview();

    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("");
    expect(screen.getByLabelText("Counted quantity for Juice")).toHaveValue("");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("");
    expect(screen.getByText("Expected: 85 bottle")).toBeInTheDocument();
    expect(screen.getByText("Expected: 0 case")).toBeInTheDocument();
    expect(screen.getByText(/Expected cash:/)).toHaveTextContent("$20.00");
    expect(screen.getByRole("heading", { name: "Current customer account balances" })).toBeInTheDocument();
    expect(screen.getByText("Signed account balance").parentElement).toHaveTextContent("-$5.00");
    expect(screen.getByText("Outstanding invoices").parentElement).toHaveTextContent("$0.00");
    expect(screen.getByText("Excess pending review").parentElement).toHaveTextContent("$5.00");
    expect(screen.getByText("Excess payment review")).toBeInTheDocument();
    expect(screen.getByText(/These are current account summaries/)).toBeInTheDocument();
    expect(screen.getByText(/Closing records physical stock and cash differences/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /refund|apply credit/i })).not.toBeInTheDocument();
  });

  it("does not select an unrelated day when a requested day is unavailable", async () => {
    installApi([makeDay(otherDayId, "VAN-B")]);
    api.getVanDayReconciliation.mockRejectedValueOnce(new ApiClientError("Missing", 404, "NOT_FOUND"));
    renderScreen(dayId);

    expect(await screen.findByRole("option", { name: "Requested day · not listed" })).toBeInTheDocument();
    expect(await screen.findByText("Reconciliation unavailable")).toBeInTheDocument();
    expect(api.getVanDayReconciliation).toHaveBeenCalledTimes(1);
    expect(api.getVanDayReconciliation).toHaveBeenCalledWith(dayId, expect.anything());
    expect(screen.queryByRole("heading", { name: "VAN-B" })).not.toBeInTheDocument();
  });

  it("loads every paginated van-day page and updates the contextual query when selected", async () => {
    api.getVanDays
      .mockResolvedValueOnce({ data: { vanDays: [makeDay()], staff: [], nextCursor: waterId } })
      .mockResolvedValueOnce({ data: { vanDays: [makeDay(otherDayId, "VAN-B")], staff: [], nextCursor: null } });
    renderScreen("");

    const selector = await screen.findByLabelText("Van day");
    await screen.findByRole("option", { name: /VAN-B/ });
    expect(api.getVanDays).toHaveBeenNthCalledWith(1, expect.objectContaining({ cursor: null, limit: 100 }));
    expect(api.getVanDays).toHaveBeenNthCalledWith(2, expect.objectContaining({ cursor: waterId, limit: 100 }));
    fireEvent.change(selector, { target: { value: otherDayId } });
    expect(navigation.replace).toHaveBeenCalledWith(`/supervisor/reconciliation?vanDayId=${otherDayId}`, { scroll: false });
    expect(await screen.findByRole("heading", { name: "VAN-B" })).toBeInTheDocument();
  });

  it("requires a choice before switching days with unsaved counts", async () => {
    installApi([makeDay(), makeDay(otherDayId, "VAN-B")]);
    renderScreen();
    await waitForOpenPreview();
    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "84" } });
    fireEvent.change(screen.getByLabelText("Counted cash (dollars)"), { target: { value: "13" } });

    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: otherDayId } });

    expect(await screen.findByRole("heading", { name: "Unsaved counts for VAN-A" })).toBeInTheDocument();
    expect(screen.getByLabelText("Van day")).toHaveValue(dayId);
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("84");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("13");
    expect(api.getVanDayReconciliation).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Unsaved counts for VAN-A" }));

    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    expect(screen.getByLabelText("Van day")).toHaveValue(dayId);
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("84");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("13");
    expect(document.activeElement).toBe(screen.getByLabelText("Van day"));
  });

  it("switches immediately when no count values have been entered", async () => {
    installApi([makeDay(), makeDay(otherDayId, "VAN-B")]);
    renderScreen();
    await waitForOpenPreview();

    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: otherDayId } });

    expect(await screen.findByRole("heading", { name: "VAN-B" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Unsaved counts for VAN-A" })).not.toBeInTheDocument();
  });

  it("requires an unsaved-count choice when route navigation changes the selected van day", async () => {
    installApi([makeDay(), makeDay(otherDayId, "VAN-B")]);
    const { rerender } = renderScreen();
    await waitForOpenPreview();
    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "84" } });
    fireEvent.change(screen.getByLabelText("Counted cash (dollars)"), { target: { value: "13" } });

    rerender(<SupervisorReconciliationClient initialVanDayId={otherDayId} supervisorId={supervisorId} />);

    expect(await screen.findByRole("heading", { name: "Unsaved counts for VAN-A" })).toBeInTheDocument();
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("84");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("13");
    expect(screen.getByLabelText("Van day")).toHaveValue(dayId);

    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("84");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("13");
    expect(screen.getByLabelText("Van day")).toHaveFocus();
    expect(navigation.replace).toHaveBeenCalledWith(`/supervisor/reconciliation?vanDayId=${dayId}`, { scroll: false });
  });

  it("keeps a draft for its day and restores it only when returning to that day", async () => {
    installApi([makeDay(), makeDay(otherDayId, "VAN-B")]);
    renderScreen();
    await waitForOpenPreview();
    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "84" } });
    fireEvent.change(screen.getByLabelText("Counted cash (dollars)"), { target: { value: "13" } });

    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: otherDayId } });
    fireEvent.click(await screen.findByRole("button", { name: "Keep draft and switch day" }));
    await screen.findByRole("heading", { name: "VAN-B" });
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("");

    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: dayId } });
    await screen.findByRole("heading", { name: "VAN-A" });
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("84");
    expect(screen.getByLabelText("Counted quantity for Juice")).toHaveValue("");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("13");
  });

  it("discards only the selected day's draft when requested", async () => {
    installApi([makeDay(), makeDay(otherDayId, "VAN-B")]);
    renderScreen();
    await waitForOpenPreview();
    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "84" } });
    fireEvent.change(screen.getByLabelText("Counted cash (dollars)"), { target: { value: "13" } });

    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: otherDayId } });
    fireEvent.click(await screen.findByRole("button", { name: "Discard draft and switch day" }));
    await screen.findByRole("heading", { name: "VAN-B" });
    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: dayId } });
    await screen.findByRole("heading", { name: "VAN-A" });

    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("");
  });

  it("preserves explicit zero and invalid raw entries in a kept draft", async () => {
    installApi([makeDay(), makeDay(otherDayId, "VAN-B")]);
    renderScreen();
    await waitForOpenPreview();
    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Counted quantity for Juice"), { target: { value: "1.5" } });
    fireEvent.change(screen.getByLabelText("Counted cash (dollars)"), { target: { value: "0" } });

    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: otherDayId } });
    fireEvent.click(await screen.findByRole("button", { name: "Keep draft and switch day" }));
    await screen.findByRole("heading", { name: "VAN-B" });
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("");

    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: dayId } });
    await screen.findByRole("heading", { name: "VAN-A" });
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("0");
    expect(screen.getByLabelText("Counted quantity for Juice")).toHaveValue("1.5");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("0");
  });

  it("does not restore a kept draft when the van-day revision changed", async () => {
    installApi([makeDay(), makeDay(otherDayId, "VAN-B")]);
    let dayAReads = 0;
    api.getVanDayReconciliation.mockImplementation(async (id: string) => {
      if (id === dayId) {
        dayAReads += 1;
        return openPreview(dayId, dayAReads === 1 ? 3 : 4);
      }
      return openPreview(id);
    });
    renderScreen();
    await waitForOpenPreview();
    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "84" } });
    fireEvent.change(screen.getByLabelText("Counted cash (dollars)"), { target: { value: "13" } });
    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: otherDayId } });
    fireEvent.click(await screen.findByRole("button", { name: "Keep draft and switch day" }));
    await screen.findByRole("heading", { name: "VAN-B" });

    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: dayId } });
    await screen.findByRole("heading", { name: "VAN-A" });

    expect(await screen.findByText("Saved counts are outdated")).toBeInTheDocument();
    expect(screen.getByText(/revision 3; this day is now revision 4/)).toBeInTheDocument();
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("");

    fireEvent.click(screen.getByRole("button", { name: "Review closing" }));
    expect(await screen.findAllByText("Enter a whole number from 0 to 1,000,000.")).toHaveLength(2);
    expect(screen.getByText("Enter the counted cash amount, including zero if none was collected.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /Close VAN-A permanently/ })).not.toBeInTheDocument();
  });

  it("does not restore a kept draft when the loaded product set changed", async () => {
    installApi([makeDay(), makeDay(otherDayId, "VAN-B")]);
    let dayAReads = 0;
    api.getVanDayReconciliation.mockImplementation(async (id: string) => {
      if (id === dayId) {
        dayAReads += 1;
        return openPreview(dayId, 3, "OPEN", dayAReads === 1 ? products : [products[0]!]);
      }
      return openPreview(id);
    });
    renderScreen();
    await waitForOpenPreview();
    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "84" } });
    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: otherDayId } });
    fireEvent.click(await screen.findByRole("button", { name: "Keep draft and switch day" }));
    await screen.findByRole("heading", { name: "VAN-B" });

    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: dayId } });
    await screen.findByRole("heading", { name: "VAN-A" });

    expect(await screen.findByText("Saved counts are outdated")).toBeInTheDocument();
    expect(screen.getByText(/set of loaded products changed/)).toBeInTheDocument();
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("");
    expect(screen.queryByLabelText("Counted quantity for Juice")).not.toBeInTheDocument();
  });

  it("shows the authoritative CLOSED snapshot instead of restoring a retained draft", async () => {
    installApi([makeDay(), makeDay(otherDayId, "VAN-B")]);
    let dayAReads = 0;
    api.getVanDayReconciliation.mockImplementation(async (id: string) => {
      if (id === dayId) {
        dayAReads += 1;
        return dayAReads === 1 ? openPreview(dayId) : closedPreview(dayId, 4, 85, 0, "1500", "0");
      }
      return openPreview(id);
    });
    renderScreen();
    await waitForOpenPreview();
    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "84" } });
    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: otherDayId } });
    fireEvent.click(await screen.findByRole("button", { name: "Keep draft and switch day" }));
    await screen.findByRole("heading", { name: "VAN-B" });

    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: dayId } });

    expect(await screen.findByText("CLOSED · saved")).toBeInTheDocument();
    expect(screen.getByText("Counted: 85")).toBeInTheDocument();
    expect(screen.queryByLabelText("Counted quantity for Water")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Counted cash (dollars)")).not.toBeInTheDocument();
  });

  it("restores a matching draft after a failed preview is retried", async () => {
    installApi([makeDay(), makeDay(otherDayId, "VAN-B")]);
    let dayAReads = 0;
    api.getVanDayReconciliation.mockImplementation(async (id: string) => {
      if (id === dayId) {
        dayAReads += 1;
        if (dayAReads === 2) throw new ApiClientError("Unavailable", 503, "TEMPORARY");
      }
      return openPreview(id);
    });
    renderScreen();
    await waitForOpenPreview();
    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "84" } });
    fireEvent.change(screen.getByLabelText("Counted cash (dollars)"), { target: { value: "13" } });
    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: otherDayId } });
    fireEvent.click(await screen.findByRole("button", { name: "Keep draft and switch day" }));
    await screen.findByRole("heading", { name: "VAN-B" });
    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: dayId } });
    await screen.findByText("Reconciliation unavailable");

    fireEvent.click(screen.getByRole("button", { name: "Retry preview" }));
    await screen.findByRole("heading", { name: "VAN-A" });
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("84");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("13");
  });

  it("does not restore one supervisor's draft into another supervisor's view", async () => {
    installApi([makeDay(), makeDay(otherDayId, "VAN-B")]);
    const view = renderScreen();
    await waitForOpenPreview();
    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "84" } });
    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: otherDayId } });
    fireEvent.click(await screen.findByRole("button", { name: "Keep draft and switch day" }));
    await screen.findByRole("heading", { name: "VAN-B" });

    view.rerender(<SupervisorReconciliationClient initialVanDayId={otherDayId} supervisorId={otherSupervisorId} />);
    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: dayId } });
    await screen.findByRole("heading", { name: "VAN-A" });

    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("");
  });

  it("keeps day selection locked while a closing outcome is unresolved", async () => {
    persistPendingVanDayClose(pendingOperation());
    api.recoverVanDayClose.mockResolvedValue({ status: "unresolved", reason: "missing" });
    installApi([makeDay(), makeDay(otherDayId, "VAN-B")]);
    renderScreen();
    await screen.findByText("Closing outcome unresolved");

    expect(screen.getByLabelText("Van day")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Keep draft and switch day" })).not.toBeInTheDocument();
    expect(readPendingVanDayClose(supervisorId, dayId)).toMatchObject({ status: "pending", operation: { requestKey } });
  });

  it("clears only the confirmed day's draft and does not prompt when leaving its saved snapshot", async () => {
    installApi([makeDay(), makeDay(otherDayId, "VAN-B")]);
    let dayAReads = 0;
    api.getVanDayReconciliation.mockImplementation(async (id: string) => {
      if (id === dayId) {
        dayAReads += 1;
        return dayAReads === 3 ? closedPreview(dayId, 4, 84, -1, "1300", "-200") : openPreview(dayId);
      }
      return openPreview(id);
    });
    api.closeVanDay.mockResolvedValue({
      data: closeResponse({ waterCount: 84, waterDifference: -1, countedCash: "1300", cashDifference: "-200" }),
      replayed: false,
    });
    renderScreen();
    await waitForOpenPreview();

    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "84" } });
    fireEvent.change(screen.getByLabelText("Counted quantity for Juice"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Counted cash (dollars)"), { target: { value: "13" } });
    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: otherDayId } });
    fireEvent.click(await screen.findByRole("button", { name: "Keep draft and switch day" }));
    await screen.findByRole("heading", { name: "VAN-B" });
    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "33" } });
    fireEvent.change(screen.getByLabelText("Counted quantity for Juice"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Counted cash (dollars)"), { target: { value: "7" } });
    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: dayId } });
    fireEvent.click(await screen.findByRole("button", { name: "Keep draft and switch day" }));
    await screen.findByRole("heading", { name: "VAN-A" });

    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    expect(await screen.findByText("CLOSED · saved")).toBeInTheDocument();
    expect(screen.getByText("Counted: 84")).toBeInTheDocument();
    expect(screen.queryByLabelText("Counted quantity for Water")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review closing" })).not.toBeInTheDocument();
    expect(readPendingVanDayClose(supervisorId, dayId)).toEqual({ status: "empty" });

    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: otherDayId } });
    await screen.findByRole("heading", { name: "VAN-B" });
    expect(screen.queryByRole("heading", { name: "Unsaved counts for VAN-A" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("33");
    expect(screen.getByLabelText("Counted quantity for Juice")).toHaveValue("0");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("7");
  });

  it("does not let a late preview overwrite the selected day's restored draft", async () => {
    const otherDayRead = deferred<ReconciliationPreviewResponse>();
    let otherDayReadCount = 0;
    installApi([makeDay(), makeDay(otherDayId, "VAN-B")]);
    api.getVanDayReconciliation.mockImplementation((id: string) => {
      if (id === otherDayId && otherDayReadCount++ === 0) return otherDayRead.promise;
      return Promise.resolve(openPreview(id));
    });
    renderScreen();
    await waitForOpenPreview();
    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "84" } });
    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: otherDayId } });
    fireEvent.click(await screen.findByRole("button", { name: "Keep draft and switch day" }));
    await waitFor(() => expect(api.getVanDayReconciliation).toHaveBeenCalledTimes(2));

    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: dayId } });
    await screen.findByRole("heading", { name: "VAN-A" });
    await act(async () => { otherDayRead.resolve(openPreview(otherDayId)); });

    expect(screen.getByRole("heading", { name: "VAN-A" })).toBeInTheDocument();
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("84");
  });

  it("shows PREPARING previews as informational and does not expose closing controls", async () => {
    installApi([makeDay(dayId, "VAN-A", "PREPARING")]);
    api.getVanDayReconciliation.mockResolvedValue(openPreview(dayId, 3, "PREPARING"));
    renderScreen();
    await screen.findByText(/This day is still being prepared/);
    expect(screen.queryByLabelText("Counted quantity for Water")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review closing" })).not.toBeInTheDocument();
  });

  it("retries a failed preview without displaying fabricated values", async () => {
    api.getVanDayReconciliation
      .mockRejectedValueOnce(new ApiClientError("Unavailable", 503, "TEMPORARY"))
      .mockResolvedValueOnce(openPreview());
    renderScreen();
    const retry = await screen.findByRole("button", { name: "Retry preview" });
    expect(screen.queryByText(/Expected cash:/)).not.toBeInTheDocument();
    expect(screen.queryByText("Expected: 0 bottle")).not.toBeInTheDocument();
    fireEvent.click(retry);
    await waitForOpenPreview();
    expect(api.getVanDayReconciliation).toHaveBeenCalledTimes(2);
  });

  it("validates missing counts and cash beside their labeled fields and accepts explicit zero", async () => {
    renderScreen();
    await waitForOpenPreview();
    fireEvent.click(screen.getByRole("button", { name: "Review closing" }));

    expect(await screen.findAllByText("Enter a whole number from 0 to 1,000,000.")).toHaveLength(2);
    expect(screen.getByText("Enter the counted cash amount, including zero if none was collected.")).toBeInTheDocument();
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveAttribute("aria-describedby");

    enterCounts({ water: "0", juice: "0", cash: "0" });
    await showConfirmation();
    expect(screen.getByText(/Counted cash \$0\.00/)).toBeInTheDocument();
  });

  it.each(["-1", "1.5", "many", "1e3", "1000001"])("rejects invalid physical quantity %s", async (value) => {
    renderScreen();
    await waitForOpenPreview();
    enterCounts({ water: value });
    fireEvent.click(screen.getByRole("button", { name: "Review closing" }));
    expect(await screen.findByText(/whole number|must not exceed/)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /Close VAN-A permanently/ })).not.toBeInTheDocument();
  });

  it.each(["-1", "1.001", "abc", "1e3"])("rejects invalid cash %s", async (cash) => {
    renderScreen();
    await waitForOpenPreview();
    enterCounts({ cash });
    fireEvent.click(screen.getByRole("button", { name: "Review closing" }));
    expect(await screen.findByText("Enter a nonnegative dollar amount with no more than two decimal places.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /Close VAN-A permanently/ })).not.toBeInTheDocument();
  });

  it("cancels confirmation without submitting and invalidates it when counts change", async () => {
    renderScreen();
    await waitForOpenPreview();
    enterCounts();
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("heading", { name: /Close VAN-A permanently/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review closing" })).toHaveFocus();
    expect(api.closeVanDay).not.toHaveBeenCalled();

    await showConfirmation();
    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "84" } });
    expect(screen.queryByRole("heading", { name: /Close VAN-A permanently/ })).not.toBeInTheDocument();
    expect(api.closeVanDay).not.toHaveBeenCalled();
  });

  it("submits the validated revision, exact cent amount and one caller-generated UUID", async () => {
    api.getVanDayReconciliation
      .mockResolvedValueOnce(openPreview())
      .mockResolvedValueOnce(closedPreview());
    api.closeVanDay.mockResolvedValue({ data: closeResponse(), replayed: false });
    renderScreen();
    await waitForOpenPreview();
    enterCounts({ water: "85", juice: "0", cash: "$15.00" });
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    await screen.findByText(/The server confirmed this day is closed/);
    expect(api.closeVanDay).toHaveBeenCalledTimes(1);
    expect(api.closeVanDay).toHaveBeenCalledWith(dayId, {
      expectedRevision: 3,
      countedCashCents: "1500",
      counts: [
        { productId: waterId, countedQuantity: 85 },
        { productId: juiceId, countedQuantity: 0 },
      ],
    }, requestKey);
    expect(globalThis.crypto.randomUUID).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("CLOSED · saved")).toBeInTheDocument();
  });

  it("accepts form submission and locks the day against duplicate closing requests while pending", async () => {
    const pendingResult = deferred<{ data: ReturnType<typeof closeResponse>; replayed: boolean }>();
    api.getVanDayReconciliation.mockResolvedValueOnce(openPreview()).mockResolvedValueOnce(closedPreview());
    api.closeVanDay.mockReturnValue(pendingResult.promise);
    renderScreen();
    await waitForOpenPreview();
    enterCounts();
    fireEvent.submit(screen.getByRole("button", { name: "Review closing" }).closest("form")!);
    await screen.findByRole("heading", { name: /Close VAN-A permanently/ });

    const confirm = screen.getByRole("button", { name: "Confirm close permanently" });
    await act(async () => {
      fireEvent.click(confirm);
      fireEvent.click(confirm);
    });

    expect(api.closeVanDay).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Van day")).toBeDisabled();
    expect(screen.getByLabelText("Counted quantity for Water")).toBeDisabled();
    expect(screen.getByLabelText("Counted cash (dollars)")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Confirm close permanently" })).toBeDisabled();

    await act(async () => { pendingResult.resolve({ data: closeResponse(), replayed: false }); });
    expect(await screen.findByText("CLOSED · saved")).toBeInTheDocument();
    expect(api.closeVanDay).toHaveBeenCalledTimes(1);
  });

  it("persists and verifies the exact operation before dispatching the close request", async () => {
    const operation = pendingOperation();
    api.closeVanDay.mockImplementation(async (id: string, request: unknown, key: string) => {
      expect(readPendingVanDayClose(supervisorId, id)).toEqual({ status: "pending", operation: { ...operation, requestKey: key, request } });
      return { data: closeResponse(), replayed: false };
    });
    renderScreen();
    await waitForOpenPreview();
    enterCounts();
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    await screen.findByRole("heading", { name: "Closing confirmed" });
    expect(api.closeVanDay).toHaveBeenCalledTimes(1);
    expect(readPendingVanDayClose(supervisorId, dayId)).toEqual({ status: "empty" });
  });

  it("blocks dispatch when session storage cannot persist the recovery record", async () => {
    const unavailableStorage = {
      getItem: () => null,
      setItem: () => { throw new DOMException("Storage denied", "SecurityError"); },
      removeItem: () => undefined,
      clear: () => undefined,
      key: () => null,
      length: 0,
    } satisfies Storage;
    vi.spyOn(window, "sessionStorage", "get").mockReturnValue(unavailableStorage);
    renderScreen();
    await waitForOpenPreview();
    enterCounts();
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    expect(await screen.findByText("Closing blocked by recovery storage")).toBeInTheDocument();
    expect(api.closeVanDay).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Review closing" })).not.toBeInTheDocument();
  });

  it("restores a saved operation after remount, checks only its receipt, and keeps it unresolved when missing", async () => {
    const operation = pendingOperation();
    expect(persistPendingVanDayClose(operation)).toEqual({ status: "persisted" });
    api.recoverVanDayClose.mockResolvedValueOnce({ status: "unresolved", reason: "missing" });
    const view = renderScreen();

    expect(await screen.findByText("Closing outcome unresolved")).toBeInTheDocument();
    expect(api.recoverVanDayClose).toHaveBeenCalledWith(dayId, requestKey);
    expect(api.closeVanDay).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Retry the same closing request" })).toBeInTheDocument();
    expect(screen.getByText(/Keep the tab open while the outcome is unresolved/)).toBeInTheDocument();
    expect(readPendingVanDayClose(supervisorId, dayId)).toEqual({ status: "pending", operation });

    view.unmount();
    renderScreen();
    await screen.findByText("Closing outcome unresolved");
    expect(api.closeVanDay).not.toHaveBeenCalled();
    expect(globalThis.crypto.randomUUID).not.toHaveBeenCalled();
  });

  it("restores a valid receipt as confirmed, clears only its record, and loads the saved snapshot", async () => {
    expect(persistPendingVanDayClose(pendingOperation())).toEqual({ status: "persisted" });
    api.recoverVanDayClose.mockResolvedValueOnce({ status: "confirmed", response: closeResponse() });
    api.getVanDayReconciliation.mockResolvedValueOnce(openPreview()).mockResolvedValueOnce(closedPreview());

    renderScreen();

    expect(await screen.findByText("CLOSED · saved")).toBeInTheDocument();
    expect(screen.getByText("Closing confirmed")).toBeInTheDocument();
    expect(api.closeVanDay).not.toHaveBeenCalled();
    expect(readPendingVanDayClose(supervisorId, dayId)).toEqual({ status: "empty" });
    expect(screen.queryByRole("button", { name: "Review closing" })).not.toBeInTheDocument();
  });

  it("does not restore another supervisor's pending operation", async () => {
    expect(persistPendingVanDayClose(pendingOperation({ supervisorId: otherSupervisorId }))).toEqual({ status: "persisted" });

    renderScreen();
    await waitForOpenPreview();

    expect(api.recoverVanDayClose).not.toHaveBeenCalled();
    expect(api.closeVanDay).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Review closing" })).toBeEnabled();
    expect(readPendingVanDayClose(otherSupervisorId, dayId).status).toBe("pending");
  });

  it("retries a restored operation with its exact original key, counts, cash and revision", async () => {
    const operation = pendingOperation({
      expectedRevision: 2,
      request: {
        expectedRevision: 2,
        countedCashCents: "1250",
        counts: [{ productId: waterId, countedQuantity: 84 }, { productId: juiceId, countedQuantity: 0 }],
      },
    });
    expect(persistPendingVanDayClose(operation)).toEqual({ status: "persisted" });
    api.recoverVanDayClose.mockResolvedValueOnce({ status: "unresolved", reason: "missing" });
    api.closeVanDay.mockResolvedValueOnce({ data: closeResponse(), replayed: true });

    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "Retry the same closing request" }));

    await screen.findByRole("heading", { name: "Closing confirmed" });
    expect(api.closeVanDay).toHaveBeenCalledTimes(1);
    expect(api.closeVanDay).toHaveBeenCalledWith(dayId, operation.request, requestKey);
    expect(globalThis.crypto.randomUUID).not.toHaveBeenCalled();
  });

  it("prevents duplicate concurrent retries of a restored operation", async () => {
    expect(persistPendingVanDayClose(pendingOperation())).toEqual({ status: "persisted" });
    api.recoverVanDayClose.mockResolvedValueOnce({ status: "unresolved", reason: "missing" });
    const closeResult = deferred<{ data: CloseDayResponse; replayed: boolean }>();
    api.closeVanDay.mockReturnValue(closeResult.promise);

    renderScreen();
    const retry = await screen.findByRole("button", { name: "Retry the same closing request" });
    await act(async () => {
      fireEvent.click(retry);
      fireEvent.click(retry);
    });
    expect(api.closeVanDay).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Retry the same closing request" })).not.toBeInTheDocument();
    expect(screen.getByText("Submitting closing")).toBeInTheDocument();
    expect(screen.getByLabelText("Counted quantity for Water")).toBeDisabled();

    await act(async () => { closeResult.resolve({ data: closeResponse(), replayed: true }); });
    await screen.findByRole("heading", { name: "Closing confirmed" });
    expect(api.closeVanDay).toHaveBeenCalledTimes(1);
  });

  it("keeps an uncertain operation when a retry rejection cannot be matched to a receipt", async () => {
    const operation = pendingOperation();
    expect(persistPendingVanDayClose(operation)).toEqual({ status: "persisted" });
    api.recoverVanDayClose
      .mockResolvedValueOnce({ status: "unresolved", reason: "missing" })
      .mockResolvedValueOnce({ status: "unresolved", reason: "missing" });
    api.closeVanDay.mockRejectedValueOnce(new ApiClientError("Key conflict", 409, "IDEMPOTENCY_KEY_REUSED"));

    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "Retry the same closing request" }));

    await waitFor(() => expect(api.recoverVanDayClose).toHaveBeenCalledTimes(2));
    expect(readPendingVanDayClose(supervisorId, dayId)).toEqual({ status: "pending", operation });
    expect(screen.getByRole("button", { name: "Retry the same closing request" })).toBeEnabled();
  });

  it("requires receipt confirmation before accepting DAY_CLOSED from another supervisor", async () => {
    expect(persistPendingVanDayClose(pendingOperation())).toEqual({ status: "persisted" });
    api.recoverVanDayClose
      .mockResolvedValueOnce({ status: "unresolved", reason: "missing" })
      .mockResolvedValueOnce({ status: "unresolved", reason: "missing" });
    api.closeVanDay.mockRejectedValueOnce(new ApiClientError("Closed by another actor", 409, "DAY_CLOSED"));
    api.getVanDayReconciliation.mockResolvedValueOnce(openPreview()).mockResolvedValueOnce(closedPreview());

    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "Retry the same closing request" }));

    expect(await screen.findByText("CLOSED · saved")).toBeInTheDocument();
    expect(screen.getByText("Day already closed")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Closing confirmed" })).not.toBeInTheDocument();
    expect(readPendingVanDayClose(supervisorId, dayId)).toEqual({ status: "empty" });
  });

  it("resolves a stale retry without restoring rejected counts and closes only after fresh counts and confirmation", async () => {
    const originalKey = "d1fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
    const operation = pendingOperation({
      requestKey: originalKey,
      request: {
        expectedRevision: 3,
        countedCashCents: "1250",
        counts: [{ productId: waterId, countedQuantity: 84 }, { productId: juiceId, countedQuantity: 0 }],
      },
    });
    expect(persistPendingVanDayClose(operation)).toEqual({ status: "persisted" });
    api.recoverVanDayClose
      .mockResolvedValueOnce({ status: "unresolved", reason: "missing" })
      .mockResolvedValueOnce({ status: "unresolved", reason: "missing" });
    api.getVanDayReconciliation
      .mockResolvedValueOnce(openPreview(dayId, 3))
      .mockResolvedValueOnce(openPreview(dayId, 4))
      .mockResolvedValueOnce(closedPreview(dayId, 5));
    api.closeVanDay
      .mockRejectedValueOnce(new ApiClientError("Stale", 409, "STALE_REVISION"))
      .mockResolvedValueOnce({ data: closeResponse(), replayed: false });

    renderScreen();
    await screen.findByRole("heading", { name: "VAN-A" });
    fireEvent.click(await screen.findByRole("button", { name: "Retry the same closing request" }));

    await screen.findByText(/Revision 4/);
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("");
    expect(screen.getByLabelText("Counted quantity for Juice")).toHaveValue("");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("");
    expect(screen.getByRole("alert")).toHaveTextContent(/fresh physical count for every product and counted cash/i);
    expect(screen.queryByRole("heading", { name: /Close VAN-A permanently/ })).not.toBeInTheDocument();
    expect(api.closeVanDay).toHaveBeenCalledTimes(1);
    expect(api.closeVanDay).toHaveBeenCalledWith(dayId, operation.request, originalKey);
    expect(globalThis.crypto.randomUUID).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Review closing" }));
    expect(await screen.findAllByText("Enter a whole number from 0 to 1,000,000.")).toHaveLength(2);
    expect(api.closeVanDay).toHaveBeenCalledTimes(1);
    enterCounts({ water: "86", juice: "0", cash: "13.50" });
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));
    await screen.findByText("CLOSED · saved");

    expect(api.closeVanDay).toHaveBeenCalledTimes(2);
    expect(api.closeVanDay.mock.calls[1]?.[0]).toBe(dayId);
    expect(api.closeVanDay.mock.calls[1]?.[1]).toMatchObject({
      expectedRevision: 4,
      countedCashCents: "1350",
      counts: [{ productId: waterId, countedQuantity: 86 }, { productId: juiceId, countedQuantity: 0 }],
    });
    expect(api.closeVanDay.mock.calls[1]?.[2]).toBe(requestKey);
    expect(api.closeVanDay.mock.calls[1]?.[2]).not.toBe(originalKey);
    expect(globalThis.crypto.randomUUID).toHaveBeenCalledTimes(1);
  });

  it("blocks stale-revision closing when preview refresh fails and allows a read-only retry", async () => {
    const originalKey = "d1fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
    expect(persistPendingVanDayClose(pendingOperation({ requestKey: originalKey }))).toEqual({ status: "persisted" });
    api.recoverVanDayClose
      .mockResolvedValueOnce({ status: "unresolved", reason: "missing" })
      .mockResolvedValueOnce({ status: "unresolved", reason: "missing" });
    api.getVanDayReconciliation
      .mockResolvedValueOnce(openPreview())
      .mockRejectedValueOnce(new ApiClientError("Unavailable", 503, "TEMPORARY_DATABASE_FAILURE", true))
      .mockResolvedValueOnce(openPreview(dayId, 4));
    api.closeVanDay.mockRejectedValueOnce(new ApiClientError("Stale", 409, "STALE_REVISION"));

    renderScreen();
    await screen.findByRole("heading", { name: "VAN-A" });
    fireEvent.click(await screen.findByRole("button", { name: "Retry the same closing request" }));

    expect(await screen.findByText("Reconciliation unavailable")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review closing" })).not.toBeInTheDocument();
    expect(api.closeVanDay).toHaveBeenCalledTimes(1);
    expect(globalThis.crypto.randomUUID).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Retry preview" }));
    await screen.findByText(/Revision 4/);
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("");
    expect(api.closeVanDay).toHaveBeenCalledTimes(1);
  });

  it("keeps a confirmed server result visible and locked if local recovery cleanup fails", async () => {
    const records = new Map<string, string>();
    let failRemoval = true;
    const storage = {
      getItem: (key: string) => records.get(key) ?? null,
      setItem: (key: string, value: string) => { records.set(key, value); },
      removeItem: (key: string) => {
        if (failRemoval) throw new DOMException("Storage denied", "SecurityError");
        records.delete(key);
      },
      clear: () => records.clear(),
      key: (index: number) => Array.from(records.keys())[index] ?? null,
      get length() { return records.size; },
    } satisfies Storage;
    vi.spyOn(window, "sessionStorage", "get").mockReturnValue(storage);
    api.closeVanDay.mockResolvedValueOnce({ data: closeResponse(), replayed: false });
    renderScreen();
    await waitForOpenPreview();
    enterCounts();
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    expect(await screen.findByRole("button", { name: "Retry local recovery cleanup" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Closing confirmed" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review closing" })).not.toBeInTheDocument();
    failRemoval = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry local recovery cleanup" }));
    await waitFor(() => expect(readPendingVanDayClose(supervisorId, dayId)).toEqual({ status: "empty" }));
    expect(screen.queryByRole("button", { name: "Retry local recovery cleanup" })).not.toBeInTheDocument();
  });

  it("passes T-03 matching results through and displays authoritative balanced differences", async () => {
    api.getVanDayReconciliation
      .mockResolvedValueOnce(openPreview())
      .mockResolvedValueOnce(closedPreview(dayId, 4, 85, 0, "1500", "0"));
    api.closeVanDay.mockResolvedValue({ data: closeResponse(), replayed: false });
    renderScreen();
    await waitForOpenPreview();
    enterCounts({ water: "85", juice: "0", cash: "15" });
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    expect(await screen.findAllByText("Balanced: 0")).toHaveLength(2);
    expect(screen.getByText("Balanced: $0.00")).toBeInTheDocument();
    expect(screen.getByText("Counted: 85")).toBeInTheDocument();
    expect(screen.getByText("Signed account balance").parentElement).toHaveTextContent("$0.00");
    expect(screen.getByText("Outstanding invoices").parentElement).toHaveTextContent("$0.00");
    expect(screen.getByText("Excess pending review").parentElement).toHaveTextContent("$0.00");
    expect(screen.queryByText("Excess payment review")).not.toBeInTheDocument();
    expect(api.closeVanDay).toHaveBeenCalledWith(dayId, expect.objectContaining({ countedCashCents: "1500" }), requestKey);
  });

  it("passes T-10 shortage results through without changing the displayed customer balance", async () => {
    api.getVanDayReconciliation
      .mockResolvedValueOnce(openPreview())
      .mockResolvedValueOnce(closedPreview(dayId, 4, 84, -1, "1300", "-200"));
    api.closeVanDay.mockResolvedValue({
      data: closeResponse({ waterCount: 84, waterDifference: -1, countedCash: "1300", cashDifference: "-200" }),
      replayed: false,
    });
    renderScreen();
    await waitForOpenPreview();
    enterCounts({ water: "84", juice: "0", cash: "13" });
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    expect(await screen.findByText("Shortage: -1")).toBeInTheDocument();
    expect(screen.getByText("Shortage: -$2.00")).toBeInTheDocument();
    expect(screen.getByText("Signed account balance").parentElement).toHaveTextContent("$0.00");
    expect(screen.getByText(/does not change invoices, payments or customer balances/)).toBeInTheDocument();
  });

  it("shows positive results as surplus, not balanced", async () => {
    api.getVanDayReconciliation.mockResolvedValueOnce(openPreview()).mockResolvedValueOnce(closedPreview(dayId, 4, 86, 1, "1700", "200"));
    api.closeVanDay.mockResolvedValue({ data: closeResponse({ waterCount: 86, waterDifference: 1, countedCash: "1700", cashDifference: "200" }), replayed: false });
    renderScreen();
    await waitForOpenPreview();
    enterCounts({ water: "86", juice: "0", cash: "17" });
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    expect(await screen.findByText("Surplus: +1")).toBeInTheDocument();
    expect(screen.getByText("Surplus: +$2.00")).toBeInTheDocument();
  });

  it("keeps a confirmed close visible and blocks repeat submission when saved refresh fails", async () => {
    api.getVanDayReconciliation
      .mockResolvedValueOnce(openPreview())
      .mockRejectedValueOnce(new ApiClientError("Offline", 0, "NETWORK_ERROR"))
      .mockResolvedValueOnce(closedPreview());
    api.closeVanDay.mockResolvedValue({ data: closeResponse(), replayed: false });
    renderScreen();
    await waitForOpenPreview();
    enterCounts();
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    expect(await screen.findByRole("heading", { name: "Closing confirmed" })).toBeInTheDocument();
    expect(await screen.findByText("Reconciliation unavailable")).toBeInTheDocument();
    expect(screen.getByText(/Balanced: 85 expected, 85 counted \(0\)/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review closing" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Refresh saved reconciliation" }));
    expect(await screen.findByText("CLOSED · saved")).toBeInTheDocument();
    expect(api.closeVanDay).toHaveBeenCalledTimes(1);
  });

  it("renders a CLOSED saved snapshot read-only", async () => {
    installApi([makeDay(dayId, "VAN-A", "CLOSED")]);
    api.getVanDayReconciliation.mockResolvedValue(closedPreview());
    renderScreen();
    expect(await screen.findByText("CLOSED · saved")).toBeInTheDocument();
    expect(screen.getByText("Counted: 85")).toBeInTheDocument();
    expect(screen.queryByLabelText("Counted quantity for Water")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Counted cash (dollars)")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review closing" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /reopen/i })).not.toBeInTheDocument();
  });

  it("refreshes on STALE_REVISION and requires fresh counts before review at the new revision", async () => {
    api.getVanDayReconciliation
      .mockResolvedValueOnce(openPreview(dayId, 3))
      .mockResolvedValueOnce(openPreview(dayId, 4));
    api.closeVanDay
      .mockRejectedValueOnce(new ApiClientError("Stale", 409, "STALE_REVISION"))
      .mockResolvedValueOnce({ data: closeResponse(), replayed: false });
    renderScreen();
    await waitForOpenPreview();
    enterCounts();
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    await screen.findByText(/Revision 4/);
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("");
    expect(screen.getByLabelText("Counted quantity for Juice")).toHaveValue("");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("");
    expect(screen.queryByRole("heading", { name: /Close VAN-A permanently/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Review closing" }));
    expect(await screen.findAllByText("Enter a whole number from 0 to 1,000,000.")).toHaveLength(2);
    expect(api.closeVanDay).toHaveBeenCalledTimes(1);

    enterCounts();
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));
    await waitFor(() => expect(api.closeVanDay).toHaveBeenCalledTimes(2));
    expect(api.closeVanDay.mock.calls[1]?.[1]).toMatchObject({ expectedRevision: 4 });
    expect(globalThis.crypto.randomUUID).toHaveBeenCalledTimes(2);
  });

  it("requires fresh counts for the authoritative product set after STALE_REVISION", async () => {
    const newProductId = "a6fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
    const changedProducts = [products[1]!, {
      ...products[0]!, productId: newProductId, name: "New item", countedQuantity: null, differenceQuantity: null,
    }];
    api.getVanDayReconciliation
      .mockResolvedValueOnce(openPreview(dayId, 3))
      .mockResolvedValueOnce(openPreview(dayId, 4, "OPEN", changedProducts));
    api.closeVanDay.mockRejectedValueOnce(new ApiClientError("Stale", 409, "STALE_REVISION"));
    renderScreen();
    await waitForOpenPreview();
    enterCounts();
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    await screen.findByLabelText("Counted quantity for New item");
    expect(screen.queryByLabelText("Counted quantity for Water")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Counted quantity for Juice")).toHaveValue("");
    expect(screen.getByLabelText("Counted quantity for New item")).toHaveValue("");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Review closing" }));
    expect(await screen.findAllByText("Enter a whole number from 0 to 1,000,000.")).toHaveLength(2);
    expect(api.closeVanDay).toHaveBeenCalledTimes(1);
  });

  it("shows the authoritative read-only snapshot when a stale day is already closed", async () => {
    api.getVanDayReconciliation.mockResolvedValueOnce(openPreview()).mockResolvedValueOnce(closedPreview(dayId, 4, 82, -3));
    api.closeVanDay.mockRejectedValueOnce(new ApiClientError("Stale", 409, "STALE_REVISION"));
    renderScreen();
    await waitForOpenPreview();
    enterCounts();
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    expect(await screen.findByText("CLOSED · saved")).toBeInTheDocument();
    expect(screen.getByText("Counted: 82")).toBeInTheDocument();
    expect(screen.queryByLabelText("Counted quantity for Water")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Counted cash (dollars)")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review closing" })).not.toBeInTheDocument();
    expect(api.closeVanDay).toHaveBeenCalledTimes(1);
  });

  it("clears only the stale day's draft and preserves another van day's draft", async () => {
    installApi([makeDay(), makeDay(otherDayId, "VAN-B")]);
    let dayAReads = 0;
    api.getVanDayReconciliation.mockImplementation(async (id: string) => {
      if (id === dayId) {
        dayAReads += 1;
        return openPreview(dayId, dayAReads >= 3 ? 4 : 3);
      }
      return openPreview(id);
    });
    api.closeVanDay.mockRejectedValueOnce(new ApiClientError("Stale", 409, "STALE_REVISION"));
    renderScreen();
    await waitForOpenPreview();
    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "84" } });
    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: otherDayId } });
    fireEvent.click(await screen.findByRole("button", { name: "Keep draft and switch day" }));
    await screen.findByRole("heading", { name: "VAN-B" });
    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "33" } });
    fireEvent.change(screen.getByLabelText("Counted quantity for Juice"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Counted cash (dollars)"), { target: { value: "7" } });
    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: dayId } });
    fireEvent.click(await screen.findByRole("button", { name: "Keep draft and switch day" }));
    await screen.findByRole("heading", { name: "VAN-A" });

    enterCounts();
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));
    await screen.findByText(/Revision 4/);
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("");

    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: otherDayId } });
    await screen.findByRole("heading", { name: "VAN-B" });
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("33");
    expect(screen.getByLabelText("Counted quantity for Juice")).toHaveValue("0");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("7");

    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: dayId } });
    fireEvent.click(await screen.findByRole("button", { name: "Keep draft and switch day" }));
    await screen.findByRole("heading", { name: "VAN-A" });
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("");
    expect(screen.getByLabelText("Counted quantity for Juice")).toHaveValue("");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("");
  });

  it("ignores a late stale-revision reload after switching away and back", async () => {
    const staleReload = deferred<ReconciliationPreviewResponse>();
    installApi([makeDay(), makeDay(otherDayId, "VAN-B")]);
    let dayAReads = 0;
    api.getVanDayReconciliation.mockImplementation((id: string) => {
      if (id !== dayId) return Promise.resolve(openPreview(id));
      dayAReads += 1;
      if (dayAReads === 2) return staleReload.promise;
      return Promise.resolve(openPreview(dayId, dayAReads >= 3 ? 4 : 3));
    });
    api.closeVanDay.mockRejectedValueOnce(new ApiClientError("Stale", 409, "STALE_REVISION"));
    renderScreen();
    await waitForOpenPreview();
    enterCounts();
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));
    await waitFor(() => expect(api.getVanDayReconciliation).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Day changed; reload and recount")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: otherDayId } });
    await screen.findByRole("heading", { name: "VAN-B" });
    fireEvent.change(screen.getByLabelText("Van day"), { target: { value: dayId } });
    await screen.findByText(/Revision 4/);
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("");

    await act(async () => { staleReload.resolve(openPreview(dayId, 3)); });
    expect(screen.getByText(/Revision 4/)).toBeInTheDocument();
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("");
    expect(screen.getByLabelText("Counted cash (dollars)")).toHaveValue("");
  });

  it("refreshes after INCOMPLETE_COUNTS and leaves a newly loaded product blank and highlighted", async () => {
    const oneProduct = [products[0]!];
    const twoProducts = [...products];
    api.getVanDayReconciliation
      .mockResolvedValueOnce(openPreview(dayId, 3, "OPEN", oneProduct))
      .mockResolvedValueOnce(openPreview(dayId, 3, "OPEN", twoProducts));
    api.closeVanDay.mockRejectedValueOnce(new ApiClientError("Incomplete", 422, "INCOMPLETE_COUNTS"));
    renderScreen();
    await screen.findByLabelText("Counted quantity for Water");
    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "85" } });
    fireEvent.change(screen.getByLabelText("Counted cash (dollars)"), { target: { value: "15" } });
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    const newField = await screen.findByLabelText("Counted quantity for Juice");
    expect(newField).toHaveValue("");
    expect(newField).toHaveAttribute("aria-invalid", "true");
    const closeError = await screen.findByText("Closing was not accepted");
    expect(closeError.parentElement).toHaveTextContent(/Count every product in the latest preview/);
  });

  it("loads the saved snapshot after DAY_CLOSED without offering a second close", async () => {
    api.getVanDayReconciliation.mockResolvedValueOnce(openPreview()).mockResolvedValueOnce(closedPreview());
    api.closeVanDay.mockRejectedValueOnce(new ApiClientError("Closed", 409, "DAY_CLOSED"));
    renderScreen();
    await waitForOpenPreview();
    enterCounts();
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    expect(await screen.findByText("CLOSED · saved")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review closing" })).not.toBeInTheDocument();
    expect(screen.getAllByText(/already been closed/).length).toBeGreaterThan(0);
  });

  it("retains an uncertain operation and only retries explicitly with the same key and body", async () => {
    api.getVanDayReconciliation.mockResolvedValueOnce(openPreview()).mockResolvedValueOnce(closedPreview());
    api.closeVanDay
      .mockRejectedValueOnce(new ApiClientError("Uncertain", 0, "NETWORK_ERROR", true))
      .mockResolvedValueOnce({ data: closeResponse(), replayed: true });
    api.recoverVanDayClose.mockResolvedValueOnce({ status: "unresolved", reason: "missing" });
    renderScreen();
    await waitForOpenPreview();
    enterCounts();
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    const retry = await screen.findByRole("button", { name: "Retry the same closing request" });
    expect(api.recoverVanDayClose).toHaveBeenCalledWith(dayId, requestKey);
    expect(screen.getByLabelText("Counted quantity for Water")).toBeDisabled();
    fireEvent.click(retry);
    await screen.findByText(/The server confirmed this day is closed/);

    expect(api.closeVanDay).toHaveBeenCalledTimes(2);
    expect(api.closeVanDay.mock.calls[1]).toEqual(api.closeVanDay.mock.calls[0]);
    expect(api.recoverVanDayClose).toHaveBeenCalledTimes(1);
    expect(globalThis.crypto.randomUUID).toHaveBeenCalledTimes(1);
  });

  it("keeps a malformed successful close response unresolved without replacing its key", async () => {
    api.closeVanDay.mockRejectedValueOnce(new ApiClientError("Invalid close response", 502, "INVALID_RESPONSE", true));
    api.recoverVanDayClose.mockResolvedValueOnce({ status: "unresolved", reason: "invalid_receipt" });
    renderScreen();
    await waitForOpenPreview();
    enterCounts();
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    expect(await screen.findByRole("button", { name: "Retry the same closing request" })).toBeInTheDocument();
    expect(readPendingVanDayClose(supervisorId, dayId)).toMatchObject({ status: "pending", operation: { requestKey } });
    expect(api.closeVanDay).toHaveBeenCalledTimes(1);
    expect(globalThis.crypto.randomUUID).toHaveBeenCalledTimes(1);
  });

  it("checks only a receipt when requested and leaves missing results unresolved", async () => {
    api.closeVanDay.mockRejectedValueOnce(new ApiClientError("Uncertain", 0, "NETWORK_ERROR", true));
    api.recoverVanDayClose
      .mockResolvedValueOnce({ status: "unresolved", reason: "missing" })
      .mockResolvedValueOnce({ status: "unresolved", reason: "not_finalized" });
    renderScreen();
    await waitForOpenPreview();
    enterCounts();
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));
    fireEvent.click(await screen.findByRole("button", { name: "Check operation receipt" }));

    expect(await screen.findByText(/No receipt is available yet/)).toBeInTheDocument();
    expect(api.closeVanDay).toHaveBeenCalledTimes(1);
    expect(api.recoverVanDayClose).toHaveBeenCalledTimes(2);
  });

  it("keeps an uncertain close actionable when the receipt lookup fails", async () => {
    api.closeVanDay
      .mockRejectedValueOnce(new ApiClientError("Uncertain", 0, "NETWORK_ERROR", true))
      .mockResolvedValueOnce({ data: closeResponse(), replayed: true });
    api.recoverVanDayClose.mockRejectedValueOnce(new ApiClientError("Receipt unavailable", 503, "TEMPORARY"));
    renderScreen();
    await waitForOpenPreview();
    enterCounts();
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    expect(await screen.findByRole("button", { name: "Retry the same closing request" })).toBeInTheDocument();
    expect(await screen.findByText(/exact saved request remains unchanged/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry the same closing request" }));
    expect(await screen.findByRole("heading", { name: "Closing confirmed" })).toBeInTheDocument();

    expect(api.closeVanDay).toHaveBeenCalledTimes(2);
    expect(api.closeVanDay.mock.calls[1]).toEqual(api.closeVanDay.mock.calls[0]);
    expect(globalThis.crypto.randomUUID).toHaveBeenCalledTimes(1);
  });

  it("does not let a late preview from a previous day overwrite the selected day's data or error state", async () => {
    const first = deferred<ReconciliationPreviewResponse>();
    const second = deferred<ReconciliationPreviewResponse>();
    api.getVanDays.mockResolvedValue({ data: { vanDays: [makeDay(), makeDay(otherDayId, "VAN-B")], staff: [], nextCursor: null } });
    api.getVanDayReconciliation.mockImplementation((id: string) => id === dayId ? first.promise : second.promise);
    renderScreen(dayId);

    fireEvent.change(await screen.findByLabelText("Van day"), { target: { value: otherDayId } });
    await act(async () => { second.resolve(openPreview(otherDayId)); });
    expect(await screen.findByRole("heading", { name: "VAN-B" })).toBeInTheDocument();
    await act(async () => { first.reject(new ApiClientError("Old day failed", 404, "NOT_FOUND")); });

    expect(screen.getByRole("heading", { name: "VAN-B" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Reconciliation unavailable" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Counted quantity for Water")).toHaveValue("");
    expect(navigation.replace).toHaveBeenCalledWith(`/supervisor/reconciliation?vanDayId=${otherDayId}`, { scroll: false });
  });

  it("displays authoritative closing results after the initial preview loads", async () => {
    const initial = deferred<ReconciliationPreviewResponse>();
    api.getVanDayReconciliation
      .mockReturnValueOnce(initial.promise)
      .mockResolvedValueOnce(closedPreview());
    api.closeVanDay.mockResolvedValue({ data: closeResponse({ waterCount: 84, waterDifference: -1, countedCash: "1300", cashDifference: "-200" }), replayed: false });
    renderScreen();

    // The initial preview must resolve before the form is usable. This test starts a newer read
    // through a manual refresh, then completes the close and resolves the older request last.
    await act(async () => { initial.resolve(openPreview()); });
    await waitForOpenPreview();
    enterCounts({ water: "84", juice: "0", cash: "13" });
    await showConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));
    expect(await screen.findByText("CLOSED · saved")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review closing" })).not.toBeInTheDocument();
  });

  it("does not let an older initial preview replace a confirmed closing result", async () => {
    const oldDayRead = deferred<ReconciliationPreviewResponse>();
    const selectedDayRead = deferred<ReconciliationPreviewResponse>();
    let selectedDayReadCount = 0;
    api.getVanDays.mockResolvedValue({ data: { vanDays: [makeDay(), makeDay(otherDayId, "VAN-B")], staff: [], nextCursor: null } });
    api.getVanDayReconciliation.mockImplementation((id: string) => {
      if (id === dayId) return oldDayRead.promise;
      selectedDayReadCount += 1;
      return selectedDayReadCount === 1
        ? selectedDayRead.promise
        : Promise.resolve(closedPreview(otherDayId));
    });
    api.closeVanDay.mockResolvedValue({
      data: closeResponse({ id: otherDayId, waterCount: 84, waterDifference: -1, countedCash: "1300", cashDifference: "-200" }),
      replayed: false,
    });
    renderScreen(dayId);

    fireEvent.change(await screen.findByLabelText("Van day"), { target: { value: otherDayId } });
    await act(async () => { selectedDayRead.resolve(openPreview(otherDayId)); });
    await screen.findByRole("heading", { name: "VAN-B" });
    fireEvent.change(screen.getByLabelText("Counted quantity for Water"), { target: { value: "84" } });
    fireEvent.change(screen.getByLabelText("Counted quantity for Juice"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Counted cash (dollars)"), { target: { value: "13" } });
    await showConfirmation("VAN-B");
    fireEvent.click(screen.getByRole("button", { name: "Confirm close permanently" }));

    expect(await screen.findByText("CLOSED · saved")).toBeInTheDocument();
    await act(async () => { oldDayRead.resolve(openPreview(dayId)); });
    expect(screen.getByRole("heading", { name: "VAN-B" })).toBeInTheDocument();
    expect(screen.getByText("CLOSED · saved")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review closing" })).not.toBeInTheDocument();
  });
});
