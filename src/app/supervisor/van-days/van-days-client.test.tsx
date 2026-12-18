import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError } from "@/lib/api/client";
import {
  persistPendingSupervisorOperation,
  type PendingSupervisorOperation,
} from "@/lib/api/pending-supervisor-operation";
import type { VanDayRecord } from "@/lib/api/supervisor-van-days";
import { SupervisorVanDaysClient } from "./van-days-client";
import { RouteBookShell } from "../../navigation-shell";

const { api, navigation } = vi.hoisted(() => ({
  api: {
    getVanDays: vi.fn(),
    getVanDaySnapshot: vi.fn(),
    getCustomersPage: vi.fn(),
    getProductsPage: vi.fn(),
    createVanDay: vi.fn(),
    replaceVanDayLoad: vi.fn(),
    assignVanDayVisit: vi.fn(),
    openVanDay: vi.fn(),
  },
  navigation: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() },
}));

vi.mock("@/lib/api/supervisor-van-days", () => api);
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
vi.mock("next/link", () => ({
  default: ({ children, href, onClick, onNavigate, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { onNavigate?: (event: { preventDefault: () => void }) => void }) => (
    <a href={href} {...props} onClick={(event) => {
      onClick?.(event);
      if (!event.defaultPrevented) onNavigate?.({ preventDefault: () => event.preventDefault() });
      if (!event.defaultPrevented) navigation.push(href);
      event.preventDefault();
    }}>{children}</a>
  ),
}));

const supervisorId = "99999999-9999-4999-8999-999999999999";
const dayId = "f1fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const secondDayId = "f2fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const thirdDayId = "f3fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const driverId = "d1fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const productId = "a4fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const secondProductId = "a5fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const customerId = "b4fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const secondCustomerId = "b5fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const recoveryKey = "55555555-5555-4555-8555-555555555555";
const otherSupervisorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function pendingLoad(vanDayId = secondDayId): Extract<PendingSupervisorOperation, { kind: "van-day-load-replace" }> {
  return {
    version: 1, actorId: supervisorId, kind: "van-day-load-replace", requestKey: recoveryKey,
    method: "PUT", route: "PUT /api/van-days/:id/load", resourceContext: { type: "van-day", vanDayId },
    requestPayload: { expectedRevision: 7, items: [{ productId, quantity: 11 }] }, state: "unresolved",
  };
}

function pendingCreate(): Extract<PendingSupervisorOperation, { kind: "van-day-create" }> {
  return {
    version: 1, actorId: supervisorId, kind: "van-day-create", requestKey: "66666666-6666-4666-8666-666666666666",
    method: "POST", route: "POST /api/van-days", resourceContext: { type: "collection" },
    requestPayload: { vanCode: "VAN-RECOVER", businessDate: "2026-06-03", driverId }, state: "unresolved",
  };
}

function pendingVisit(vanDayId = thirdDayId): Extract<PendingSupervisorOperation, { kind: "visit-assign" }> {
  return {
    version: 1, actorId: supervisorId, kind: "visit-assign", requestKey: "77777777-7777-4777-8777-777777777777",
    method: "POST", route: "POST /api/van-days/:id/visits", resourceContext: { type: "van-day", vanDayId },
    requestPayload: { customerId }, state: "unresolved",
  };
}

function pendingOpen(vanDayId = thirdDayId): Extract<PendingSupervisorOperation, { kind: "van-day-open" }> {
  return {
    version: 1, actorId: supervisorId, kind: "van-day-open", requestKey: "88888888-8888-4888-8888-888888888888",
    method: "POST", route: "POST /api/van-days/:id/open", resourceContext: { type: "van-day", vanDayId },
    requestPayload: { expectedRevision: 2 }, state: "unresolved",
  };
}

function operationReceipt(operation: Extract<PendingSupervisorOperation, { kind: "van-day-create" | "van-day-load-replace" | "visit-assign" | "van-day-open" }>) {
  let originalStatus: number;
  let originalResponse: unknown;
  switch (operation.kind) {
    case "van-day-create":
      originalStatus = 201;
      originalResponse = {
        success: true,
        data: { vanDay: {
          id: secondDayId,
          vanCode: operation.requestPayload.vanCode,
          businessDate: operation.requestPayload.businessDate,
          state: "PREPARING",
          revision: 1,
          driver: { id: driverId, displayName: "Driver One" },
        } },
      };
      break;
    case "van-day-load-replace":
      originalStatus = 200;
      originalResponse = {
        success: true,
        data: {
          vanDayId: operation.resourceContext.vanDayId,
          revision: operation.requestPayload.expectedRevision + 1,
          load: operation.requestPayload.items,
        },
      };
      break;
    case "visit-assign":
      originalStatus = 201;
      originalResponse = {
        success: true,
        data: {
          visit: {
            id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            position: 1,
            customer: { id: operation.requestPayload.customerId, name: customer.name, location: customer.location },
          },
          vanDayRevision: 2,
        },
      };
      break;
    case "van-day-open":
      originalStatus = 200;
      originalResponse = {
        success: true,
        data: { id: operation.resourceContext.vanDayId, state: "OPEN", revision: operation.requestPayload.expectedRevision + 1 },
      };
      break;
  }
  return {
    success: true,
    data: {
      requestKey: operation.requestKey,
      methodRoute: operation.route,
      originalStatus,
      originalResponse,
      createdAt: "2026-12-01T08:00:00.000Z",
    },
  };
}

function missingReceiptResponse() {
  return new Response(JSON.stringify({ success: false, error: { code: "OPERATION_NOT_FOUND", retryable: false } }), {
    status: 404,
    headers: { "Content-Type": "application/json" },
  });
}

function makeDay(id = dayId, vanCode = "VAN-A") {
  return {
    id, vanCode, businessDate: "2026-06-01", state: "PREPARING" as const, revision: 1,
    driver: { id: driverId, displayName: "Driver One" }, load: [], visits: [],
  };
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

function withStock(day: VanDayRecord) {
  return {
    ...day,
    availableStock: day.load.map((item) => ({ productId: item.productId, quantity: item.quantity })),
  };
}

const driver = { id: driverId, displayName: "Driver One" };
const product = { id: productId, name: "Water", unit: "case", priceCents: "125", active: true, createdAt: "2026-06-01T10:00:00.000Z" };
const secondProduct = { id: secondProductId, name: "Juice", unit: "bottle", priceCents: "250", active: true, createdAt: "2026-06-02T10:00:00.000Z" };
const customer = { id: customerId, name: "Corner Shop", location: "Main Street", active: true, createdAt: "2026-06-01T10:00:00.000Z" };
const secondCustomer = { id: secondCustomerId, name: "Market Shop", location: "Side Street", active: true, createdAt: "2026-06-02T10:00:00.000Z" };

let currentDays: VanDayRecord[];
let sessionStorageDescriptor: PropertyDescriptor | undefined;

function failNextStorageRemoval() {
  sessionStorageDescriptor = Object.getOwnPropertyDescriptor(window, "sessionStorage");
  const storage = window.sessionStorage;
  let fail = true;
  Object.defineProperty(window, "sessionStorage", {
    configurable: true,
    value: new Proxy(storage, {
      get(target, property) {
        if (property === "removeItem") return (key: string) => {
          if (fail) { fail = false; throw new Error("denied"); }
          return target.removeItem(key);
        };
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  });
}

function installApi(days: VanDayRecord[] = [makeDay()]) {
  currentDays = days;
  api.getVanDays.mockImplementation(async () => ({ data: { vanDays: currentDays, staff: [driver], nextCursor: null } }));
  api.getVanDaySnapshot.mockImplementation(async (day: VanDayRecord) => {
    const current = currentDays.find((item) => item.id === day.id) ?? day;
    return { ...current, availableStock: current.load.map((item) => ({ productId: item.productId, quantity: item.quantity })) };
  });
  api.getCustomersPage.mockResolvedValue({ data: { items: [customer], nextCursor: null } });
  api.getProductsPage.mockResolvedValue({ data: { items: [product], nextCursor: null } });
  api.createVanDay.mockImplementation(async (request: { vanCode: string; businessDate: string }) => {
    const created = { ...makeDay(secondDayId, request.vanCode), businessDate: request.businessDate, driver };
    currentDays = [...currentDays.filter((day) => day.id !== created.id), created];
    return { replayed: false, data: { data: { vanDay: created } } };
  });
  api.replaceVanDayLoad.mockImplementation(async (id: string, request: { expectedRevision: number; items: Array<{ productId: string; quantity: number }> }) => {
    currentDays = currentDays.map((day) => day.id === id ? {
      ...day,
      revision: day.revision + 1,
      load: request.items.map((item) => ({ ...item, productName: product.name, unit: product.unit })),
    } : day);
    return { replayed: false, data: { success: true, data: { vanDayId: id, revision: 2, load: request.items } } };
  });
  api.assignVanDayVisit.mockImplementation(async (id: string, request: { customerId: string }) => {
    currentDays = currentDays.map((day) => day.id === id ? {
      ...day,
      revision: day.revision + 1,
      visits: [...day.visits, { id: customerId, position: day.visits.length + 1, customer: { id: request.customerId, name: customer.name, location: customer.location }, invoice: null }],
    } : day);
    return { replayed: false, data: { success: true, data: { visit: { id: customerId, position: 1, customer }, vanDayRevision: 2 } } };
  });
  api.openVanDay.mockImplementation(async (id: string) => {
    currentDays = currentDays.map((day) => day.id === id ? { ...day, state: "OPEN" as const, revision: day.revision + 1 } : day);
    return { replayed: false, data: { success: true, data: { id, state: "OPEN", revision: 3 } } };
  });
}

async function addProductRow() {
  const button = screen.getByRole("button", { name: "Add product" });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorageDescriptor = undefined;
  window.sessionStorage.clear();
  let sequence = 0;
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}` });
  installApi();
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  if (sessionStorageDescriptor) Object.defineProperty(window, "sessionStorage", sessionStorageDescriptor);
  vi.unstubAllGlobals();
});

describe("SupervisorVanDaysClient", () => {
  it("links an invoice from its visit only when the selected van day is open", async () => {
    const invoiceId = "c4fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
    const withInvoice = {
      ...makeDay(),
      state: "OPEN" as const,
      visits: [{
        id: "c5fd4d8c-5936-4ec5-9cc9-8d7906359b3d",
        position: 1,
        customer: { id: customerId, name: customer.name, location: customer.location },
        invoice: { id: invoiceId, number: "42" },
      }, {
        id: "c6fd4d8c-5936-4ec5-9cc9-8d7906359b3d",
        position: 2,
        customer: { id: secondCustomerId, name: secondCustomer.name, location: secondCustomer.location },
        invoice: null,
      }],
    };
    installApi([withInvoice]);
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

    expect(await screen.findByRole("link", { name: "Open invoice RB-000042 for Corner Shop" }))
      .toHaveAttribute("href", `/supervisor/invoices/${invoiceId}`);
    expect(screen.queryByRole("link", { name: /Open invoice .*Market Shop/ })).not.toBeInTheDocument();

    installApi([{ ...withInvoice, state: "PREPARING" }]);
    cleanup();
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await waitFor(() => expect(screen.queryByRole("link", { name: "Open invoice RB-000042 for Corner Shop" })).not.toBeInTheDocument());
  });

  it("refreshes visit invoices when returning to the supervisor window", async () => {
    const invoiceId = "c4fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
    const openDayWithoutInvoice = {
      ...makeDay(),
      state: "OPEN" as const,
      visits: [{
        id: "c5fd4d8c-5936-4ec5-9cc9-8d7906359b3d",
        position: 1,
        customer: { id: customerId, name: customer.name, location: customer.location },
        invoice: null,
      }, {
        id: "c6fd4d8c-5936-4ec5-9cc9-8d7906359b3d",
        position: 2,
        customer: { id: secondCustomerId, name: secondCustomer.name, location: secondCustomer.location },
        invoice: null,
      }],
    };
    installApi([openDayWithoutInvoice]);
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

    expect(await screen.findByRole("heading", { name: "VAN-A" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Open invoice/ })).not.toBeInTheDocument();

    currentDays = [{
      ...openDayWithoutInvoice,
      visits: [
        { ...openDayWithoutInvoice.visits[0], invoice: { id: invoiceId, number: "42" } },
        openDayWithoutInvoice.visits[1],
      ],
    }];
    fireEvent(window, new Event("focus"));

    expect(await screen.findByRole("link", { name: "Open invoice RB-000042 for Corner Shop" }))
      .toHaveAttribute("href", `/supervisor/invoices/${invoiceId}`);
    expect(screen.queryByRole("link", { name: /Open invoice .*Market Shop/ })).not.toBeInTheDocument();
  });

  it("ignores an older overlapping focus snapshot after a newer read finds an invoice", async () => {
    const invoiceId = "c4fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
    const visit = {
      id: "c5fd4d8c-5936-4ec5-9cc9-8d7906359b3d",
      position: 1,
      customer: { id: customerId, name: customer.name, location: customer.location },
      invoice: null as { id: string; number: string } | null,
    };
    const openDayWithoutInvoice = { ...makeDay(), state: "OPEN" as const, visits: [visit] };
    const secondDay = {
      ...makeDay(secondDayId, "VAN-B"),
      state: "OPEN" as const,
      visits: [{
        id: "c6fd4d8c-5936-4ec5-9cc9-8d7906359b3d",
        position: 1,
        customer: { id: secondCustomerId, name: secondCustomer.name, location: secondCustomer.location },
        invoice: null,
      }],
    };
    const olderFocusRead = deferred<ReturnType<typeof withStock>>();
    installApi([openDayWithoutInvoice, secondDay]);
    let firstDayRead = 0;
    api.getVanDaySnapshot.mockImplementation(async (day: VanDayRecord) => {
      if (day.id === dayId) {
        firstDayRead += 1;
        if (firstDayRead === 1) return withStock(openDayWithoutInvoice);
        if (firstDayRead === 2) return olderFocusRead.promise;
      }
      return withStock(currentDays.find((item) => item.id === day.id) ?? day);
    });
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

    await screen.findByRole("heading", { name: "VAN-A" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh van day" })).toBeEnabled());
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(api.getVanDaySnapshot).toHaveBeenCalledTimes(2));
    fireEvent(window, new Event("focus"));
    expect(api.getVanDaySnapshot).toHaveBeenCalledTimes(2);

    const openDayWithInvoice = {
      ...openDayWithoutInvoice,
      visits: [{ ...visit, invoice: { id: invoiceId, number: "42" } }],
    };
    currentDays = [openDayWithInvoice, secondDay];
    fireEvent.click(screen.getByRole("button", { name: /VAN-B/ }));
    await screen.findByRole("heading", { name: "VAN-B" });
    fireEvent.click(screen.getByRole("button", { name: /VAN-A/ }));
    expect(await screen.findByRole("link", { name: "Open invoice RB-000042 for Corner Shop" }))
      .toHaveAttribute("href", `/supervisor/invoices/${invoiceId}`);

    await act(async () => { olderFocusRead.resolve(withStock(openDayWithoutInvoice)); });

    expect(screen.getByRole("link", { name: "Open invoice RB-000042 for Corner Shop" }))
      .toHaveAttribute("href", `/supervisor/invoices/${invoiceId}`);
  });

  it("ignores a failed focus read for a previously selected day", async () => {
    const firstDay = {
      ...makeDay(),
      state: "OPEN" as const,
      visits: [{
        id: "c5fd4d8c-5936-4ec5-9cc9-8d7906359b3d",
        position: 1,
        customer: { id: customerId, name: customer.name, location: customer.location },
        invoice: null,
      }],
    };
    const secondDay = {
      ...makeDay(secondDayId, "VAN-B"),
      state: "OPEN" as const,
      visits: [{
        id: "c6fd4d8c-5936-4ec5-9cc9-8d7906359b3d",
        position: 1,
        customer: { id: secondCustomerId, name: secondCustomer.name, location: secondCustomer.location },
        invoice: null,
      }],
    };
    const olderFocusRead = deferred<ReturnType<typeof withStock>>();
    installApi([firstDay, secondDay]);
    let firstDayRead = 0;
    api.getVanDaySnapshot.mockImplementation((day: VanDayRecord) => {
      if (day.id === dayId) {
        firstDayRead += 1;
        return firstDayRead === 1 ? Promise.resolve(withStock(firstDay)) : olderFocusRead.promise;
      }
      return Promise.resolve(withStock(secondDay));
    });
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

    await screen.findByRole("heading", { name: "VAN-A" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh van day" })).toBeEnabled());
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(api.getVanDaySnapshot).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: /VAN-B/ }));

    expect(await screen.findByRole("heading", { name: "VAN-B" })).toBeInTheDocument();
    expect(screen.getByText("Market Shop")).toBeInTheDocument();
    expect(screen.queryByText("Corner Shop")).not.toBeInTheDocument();
    await act(async () => { olderFocusRead.reject(new Error("stale read failed")); });

    expect(screen.getByRole("heading", { name: "VAN-B" })).toBeInTheDocument();
    expect(screen.getByText("Market Shop")).toBeInTheDocument();
    expect(screen.queryByText("Corner Shop")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Could not refresh van day" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh van day" })).toBeEnabled();
  });

  it("shows empty and loading results when the supervisor has no van days", async () => {
    installApi([]);
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    expect(await screen.findByRole("heading", { name: "No van days yet" })).toBeInTheDocument();
  });

  it("retries a failed van-day list request", async () => {
    api.getVanDays.mockRejectedValueOnce(new Error("temporary list failure"));
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    expect(await screen.findByText("Van days could not be loaded.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "VAN-A" })).toBeInTheDocument();
  });

  it("shows catalog loading and retries failed customer/product choices", async () => {
    api.getProductsPage.mockRejectedValueOnce(new Error("temporary catalog failure"));
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    expect(await screen.findByText("Products and customers could not be loaded.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reload choices" }));
    expect(await screen.findByLabelText("Active customer")).toBeEnabled();
    expect(api.getCustomersPage).toHaveBeenCalledTimes(2);
    expect(api.getProductsPage).toHaveBeenCalledTimes(2);
  });

  it("warns before application navigation when a PREPARING load has unsaved quantities", async () => {
    render(
      <RouteBookShell role="SUPERVISOR">
        <SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />
      </RouteBookShell>,
    );
    await screen.findByRole("heading", { name: "VAN-A" });
    await addProductRow();
    fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: productId } });
    fireEvent.change(screen.getByLabelText("Opening quantity"), { target: { value: "10" } });

    const productsLink = screen.getByRole("link", { name: "Products" });
    const unloadEvent = new Event("beforeunload", { cancelable: true });
    fireEvent(window, unloadEvent);
    expect(unloadEvent.defaultPrevented).toBe(true);
    fireEvent.click(productsLink);

    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Unsaved changes" })).toHaveFocus();
    expect(screen.getByLabelText("Opening quantity")).toHaveValue(10);
    expect(navigation.push).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    expect(productsLink).toHaveFocus();
    expect(screen.getByLabelText("Opening quantity")).toHaveValue(10);
    fireEvent.click(productsLink);
    fireEvent.click(screen.getByRole("button", { name: "Discard changes and leave" }));
    expect(navigation.push).toHaveBeenCalledWith("/supervisor/products");
    expect(api.replaceVanDayLoad).not.toHaveBeenCalled();
  });

  it.each([
    { label: "explicit zero", quantity: "0" },
    { label: "invalid raw input", quantity: "1.5" },
    { label: "incomplete input", quantity: "" },
  ])("protects $label in an unsaved load draft", async ({ quantity }) => {
    render(
      <RouteBookShell role="SUPERVISOR">
        <SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />
      </RouteBookShell>,
    );
    await screen.findByRole("heading", { name: "VAN-A" });
    await addProductRow();
    fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: productId } });
    fireEvent.change(screen.getByLabelText("Opening quantity"), { target: { value: quantity } });
    fireEvent.click(screen.getByRole("link", { name: "Products" }));

    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByLabelText("Opening quantity")).toHaveValue(quantity === "" ? null : Number(quantity));
  });

  it("does not warn for initial values or a draft reverted to its saved load, and removes beforeunload on unmount", async () => {
    const savedDay: VanDayRecord = {
      ...makeDay(),
      load: [{ productId, productName: product.name, unit: product.unit, quantity: 5 }],
    };
    installApi([savedDay]);
    const { unmount } = render(
      <RouteBookShell role="SUPERVISOR">
        <SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />
      </RouteBookShell>,
    );
    await screen.findByRole("heading", { name: "VAN-A" });
    const quantity = await screen.findByLabelText("Opening quantity");
    const cleanUnload = new Event("beforeunload", { cancelable: true });
    fireEvent(window, cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);

    fireEvent.change(quantity, { target: { value: "6" } });
    fireEvent.change(quantity, { target: { value: "5" } });
    const revertedUnload = new Event("beforeunload", { cancelable: true });
    fireEvent(window, revertedUnload);
    expect(revertedUnload.defaultPrevented).toBe(false);
    fireEvent.click(screen.getByRole("link", { name: "Products" }));
    expect(screen.queryByRole("alertdialog", { name: "Unsaved changes" })).not.toBeInTheDocument();
    expect(navigation.push).toHaveBeenCalledWith("/supervisor/products");

    unmount();
    const unmountedUnload = new Event("beforeunload", { cancelable: true });
    fireEvent(window, unmountedUnload);
    expect(unmountedUnload.defaultPrevented).toBe(false);
  });

  it("keeps other van-day drafts protected when one day's load saves successfully", async () => {
    installApi([makeDay(), makeDay(secondDayId, "VAN-B")]);
    render(
      <RouteBookShell role="SUPERVISOR">
        <SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />
      </RouteBookShell>,
    );
    await screen.findByRole("heading", { name: "VAN-A" });
    await addProductRow();
    fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: productId } });
    fireEvent.change(screen.getByLabelText("Opening quantity"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: /VAN-B/ }));
    await screen.findByRole("heading", { name: "VAN-B" });
    await addProductRow();
    fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: productId } });
    fireEvent.change(screen.getByLabelText("Opening quantity"), { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "Save opening load" }));
    expect(await screen.findByText("The full opening load has been replaced.")).toBeInTheDocument();

    const unloadEvent = new Event("beforeunload", { cancelable: true });
    fireEvent(window, unloadEvent);
    expect(unloadEvent.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole("link", { name: "Products" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    fireEvent.click(screen.getByRole("button", { name: /VAN-A/ }));
    await screen.findByRole("heading", { name: "VAN-A" });
    expect(screen.getByLabelText("Opening quantity")).toHaveValue(10);
  });

  it("keeps a draft protected when an authoritative refresh makes the van day read-only", async () => {
    render(
      <RouteBookShell role="SUPERVISOR">
        <SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />
      </RouteBookShell>,
    );
    await screen.findByRole("heading", { name: "VAN-A" });
    await addProductRow();
    fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: productId } });
    fireEvent.change(screen.getByLabelText("Opening quantity"), { target: { value: "10" } });
    currentDays = [{
      ...makeDay(),
      state: "OPEN" as const,
      revision: 2,
      load: [{ productId, quantity: 5, productName: product.name, unit: product.unit }],
    }];

    fireEvent(window, new Event("focus"));
    expect(await screen.findByText("This van day has been opened. Load and visit changes are disabled.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Opening quantity")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Products" }));

    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
  });

  it("preserves dirty state after a failed save and blocks navigation during an uncertain save", async () => {
    api.replaceVanDayLoad.mockRejectedValueOnce(new ApiClientError("Rejected", 400, "VALIDATION_ERROR"));
    render(
      <RouteBookShell role="SUPERVISOR">
        <SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />
      </RouteBookShell>,
    );
    await screen.findByRole("heading", { name: "VAN-A" });
    await addProductRow();
    fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: productId } });
    fireEvent.change(screen.getByLabelText("Opening quantity"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Save opening load" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save opening load" })).toBeEnabled());
    fireEvent.click(screen.getByRole("link", { name: "Products" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));

    api.replaceVanDayLoad.mockRejectedValueOnce(new ApiClientError("Uncertain", 0, "NETWORK_ERROR", true));
    fireEvent.click(screen.getByRole("button", { name: "Save opening load" }));
    expect(await screen.findByText("The operation remains pending because its original outcome cannot yet be ruled out. Check its receipt or retry the exact same request.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Products" }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Discard changes and leave" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry the same request" })).toBeInTheDocument();
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it.each(["OPEN", "CLOSED"] as const)("does not warn for a read-only %s van day", async (state) => {
    installApi([{ ...makeDay(), state }]);
    render(
      <RouteBookShell role="SUPERVISOR">
        <SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />
      </RouteBookShell>,
    );
    await screen.findByRole("heading", { name: "VAN-A" });
    expect(screen.queryByLabelText("Opening quantity")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Products" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(navigation.push).toHaveBeenCalledWith("/supervisor/products");
  });

  it("creates a day using the editable business date and active driver selection", async () => {
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await waitFor(() => expect(screen.getByLabelText("Active driver")).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Van code"), { target: { value: " van-new " } });
    fireEvent.change(screen.getByLabelText("Business date"), { target: { value: "2026-06-02" } });
    fireEvent.change(screen.getByLabelText("Active driver"), { target: { value: driverId } });
    fireEvent.click(screen.getByRole("button", { name: "Create van day" }));
    expect(await screen.findByRole("heading", { name: "VAN-NEW" })).toBeInTheDocument();
    expect(api.createVanDay).toHaveBeenCalledWith({ vanCode: "VAN-NEW", businessDate: "2026-06-02", driverId }, "00000000-0000-4000-8000-000000000001");
  });

  it("explains the existing van-day conflict code across its database uniqueness causes", async () => {
    api.createVanDay.mockRejectedValueOnce(new ApiClientError("conflict", 409, "VAN_DAY_CONFLICT"));
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await waitFor(() => expect(screen.getByLabelText("Active driver")).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Van code"), { target: { value: "VAN-CONFLICT" } });
    fireEvent.change(screen.getByLabelText("Active driver"), { target: { value: driverId } });
    fireEvent.click(screen.getByRole("button", { name: "Create van day" }));
    expect(await screen.findByText(
      "Unable to create the van day. A day may already exist for this van and date, or the selected van or driver may already be assigned to another active day.",
    )).toBeInTheDocument();
  });

  it("keeps a new day selected without inserting it into the wrong cursor page", async () => {
    const firstDay = makeDay();
    const secondDay = makeDay(secondDayId, "VAN-B");
    api.getVanDays.mockImplementation(async ({ cursor }: { cursor?: string | null }) => ({
      data: cursor
        ? { vanDays: [secondDay], staff: [driver], nextCursor: null }
        : { vanDays: [firstDay], staff: [driver], nextCursor: secondDayId },
    }));
    const createdDay = { ...makeDay(thirdDayId, "VAN-NEW"), driver };
    api.createVanDay.mockResolvedValue({ replayed: false, data: { data: { vanDay: createdDay } } });
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await waitFor(() => expect(screen.getByLabelText("Active driver")).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Van code"), { target: { value: "VAN-NEW" } });
    fireEvent.change(screen.getByLabelText("Active driver"), { target: { value: driverId } });
    fireEvent.click(screen.getByRole("button", { name: "Create van day" }));

    expect(await screen.findByRole("heading", { name: "VAN-NEW" })).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "Van day list" });
    await waitFor(() => expect(within(list).getAllByRole("button")).toHaveLength(1));
    expect(within(list).queryByRole("button", { name: /VAN-NEW/ })).not.toBeInTheDocument();
    await addProductRow();
    expect(screen.getByLabelText("Product 1")).toBeInTheDocument();

    await waitFor(() => expect(screen.getByRole("button", { name: "Next" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByRole("heading", { name: "VAN-B" })).toBeInTheDocument();
    expect(api.getVanDays).toHaveBeenCalledWith({ cursor: secondDayId, limit: 25 });
    expect(within(list).getAllByRole("button")).toHaveLength(1);
    expect(within(list).queryByRole("button", { name: /VAN-NEW/ })).not.toBeInTheDocument();
  });

  it("validates blank quantities, saves a full load, confirms opening without visits, and becomes read-only", async () => {
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    expect(screen.getByRole("button", { name: "Review and confirm opening" })).toBeDisabled();

    await addProductRow();
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a quantity for each load row");
    expect(screen.getByLabelText("Opening quantity")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Opening quantity").getAttribute("aria-describedby")).toContain("-error");
    fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: productId } });
    fireEvent.change(screen.getByLabelText("Opening quantity"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Save opening load" }));
    expect(await screen.findByText("Opening load saved")).toBeInTheDocument();
    expect(api.replaceVanDayLoad).toHaveBeenCalledWith(dayId, { expectedRevision: 1, items: [{ productId, quantity: 3 }] }, "00000000-0000-4000-8000-000000000002");

    fireEvent.click(screen.getByRole("button", { name: "Review and confirm opening" }));
    expect(await screen.findByRole("heading", { name: "Confirm opening VAN-A?" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm and open" }));
    expect(await screen.findByText("Read-only")).toBeInTheDocument();
    expect(api.openVanDay).toHaveBeenCalledWith(dayId, { expectedRevision: 2 }, "00000000-0000-4000-8000-000000000004");
    expect(screen.queryByLabelText("Opening quantity")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Active customer")).not.toBeInTheDocument();
  });

  it("keeps unsaved drafts separated by van day when selection changes", async () => {
    installApi([makeDay(), makeDay(secondDayId, "VAN-B")]);
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    await addProductRow();
    fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: productId } });
    fireEvent.change(screen.getByLabelText("Opening quantity"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: /VAN-B/ }));
    await screen.findByRole("heading", { name: "VAN-B" });
    fireEvent.click(screen.getByRole("button", { name: /VAN-A/ }));
    await screen.findByRole("heading", { name: "VAN-A" });
    expect(screen.getByLabelText("Opening quantity")).toHaveValue(4);
    expect(screen.getByText(/Unsaved load draft/)).toBeInTheDocument();
    expect(api.replaceVanDayLoad).not.toHaveBeenCalled();
  });

  it("keeps load validation feedback with its draft when switching van days", async () => {
    installApi([makeDay(), makeDay(secondDayId, "VAN-B")]);
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    await addProductRow();
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a quantity for each load row");

    fireEvent.click(screen.getByRole("button", { name: /VAN-B/ }));
    await screen.findByRole("heading", { name: "VAN-B" });
    expect(screen.queryByText(/Enter a quantity for each load row/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /VAN-A/ }));
    await screen.findByRole("heading", { name: "VAN-A" });
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a quantity for each load row");
    expect(screen.getByLabelText("Opening quantity")).toHaveAttribute("aria-invalid", "true");
  });

  it("prefills a saved load and sends only the remaining rows as a full replacement", async () => {
    installApi([{
      ...makeDay(),
      load: [{ productId, quantity: 5, productName: product.name, unit: product.unit }],
    }]);
    api.getProductsPage.mockResolvedValue({ data: { items: [product, secondProduct], nextCursor: null } });
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    expect(await screen.findByLabelText("Opening quantity")).toHaveValue(5);
    await addProductRow();
    fireEvent.change(screen.getByLabelText("Product 2"), { target: { value: secondProductId } });
    fireEvent.change(screen.getAllByLabelText("Opening quantity")[1], { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Remove product row 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Save opening load" }));

    expect(await screen.findByText("Opening load saved")).toBeInTheDocument();
    expect(api.replaceVanDayLoad).toHaveBeenCalledWith(
      dayId,
      { expectedRevision: 1, items: [{ productId: secondProductId, quantity: 2 }] },
      expect.any(String),
    );
    expect(screen.getByLabelText("Product 1")).toHaveValue(secondProductId);
    expect(screen.getByLabelText("Opening quantity")).toHaveValue(2);
  });

  it("loads product and customer choices from pages after the first page", async () => {
    api.getProductsPage.mockImplementation(async ({ cursor }: { cursor?: string | null }) => ({
      data: cursor
        ? { items: [secondProduct], nextCursor: null }
        : { items: [product], nextCursor: secondProductId },
    }));
    api.getCustomersPage.mockImplementation(async ({ cursor }: { cursor?: string | null }) => ({
      data: cursor
        ? { items: [secondCustomer], nextCursor: null }
        : { items: [customer], nextCursor: secondCustomerId },
    }));
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    await addProductRow();
    fireEvent.click(await screen.findByRole("button", { name: "Load more products" }));
    await screen.findByRole("option", { name: /Juice/ });
    expect(api.getProductsPage).toHaveBeenCalledWith({ cursor: secondProductId, limit: 100 });

    fireEvent.click(await screen.findByRole("button", { name: "Load more customers" }));
    await screen.findByRole("option", { name: /Market Shop/ });
    expect(api.getCustomersPage).toHaveBeenCalledWith({ cursor: secondCustomerId, limit: 100 });
  });

  it("paginates van days and selects the first day on each page", async () => {
    const firstDay = makeDay();
    const secondDay = makeDay(secondDayId, "VAN-B");
    api.getVanDays.mockImplementation(async ({ cursor }: { cursor?: string | null }) => ({
      data: cursor
        ? { vanDays: [secondDay], staff: [driver], nextCursor: null }
        : { vanDays: [firstDay], staff: [driver], nextCursor: secondDayId },
    }));
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByRole("heading", { name: "VAN-B" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(await screen.findByRole("heading", { name: "VAN-A" })).toBeInTheDocument();
  });

  it("assigns an active customer and removes an assigned duplicate from available choices", async () => {
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    fireEvent.change(await screen.findByLabelText("Active customer"), { target: { value: customerId } });
    fireEvent.click(screen.getByRole("button", { name: "Assign visit" }));
    expect(await screen.findByText("Visit assigned")).toBeInTheDocument();
    expect(screen.getByText("Corner Shop")).toBeInTheDocument();
    expect(screen.getByLabelText("Active customer")).toBeDisabled();
    expect(api.assignVanDayVisit).toHaveBeenCalledWith(dayId, { customerId }, "00000000-0000-4000-8000-000000000001");
  });

  it("keeps a pending mutation tied to its original day when the supervisor switches selection", async () => {
    installApi([makeDay(), makeDay(secondDayId, "VAN-B")]);
    let releaseWrite: (() => void) | undefined;
    api.replaceVanDayLoad.mockImplementationOnce(async (id: string, request: { items: Array<{ productId: string; quantity: number }> }) => {
      await new Promise<void>((resolve) => { releaseWrite = resolve; });
      currentDays = currentDays.map((day) => day.id === id ? {
        ...day,
        revision: day.revision + 1,
        load: request.items.map((item) => ({ ...item, productName: product.name, unit: product.unit })),
      } : day);
      return { replayed: false, data: { success: true, data: { vanDayId: id, revision: 2, load: request.items } } };
    });
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    await addProductRow();
    fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: productId } });
    fireEvent.change(screen.getByLabelText("Opening quantity"), { target: { value: "6" } });
    fireEvent.click(screen.getByRole("button", { name: "Save opening load" }));
    await waitFor(() => expect(api.replaceVanDayLoad).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /VAN-B/ }));
    expect(await screen.findByRole("heading", { name: "VAN-B" })).toBeInTheDocument();
    await act(async () => { releaseWrite?.(); });
    expect(await screen.findByText("Opening load saved")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "VAN-B" })).toBeInTheDocument();
    expect(screen.queryByText("Water")).not.toBeInTheDocument();
  });

  it("prevents an older sidebar response from overwriting a mutation-triggered refresh", async () => {
    const firstPage = { data: { vanDays: [makeDay()], staff: [driver], nextCursor: secondDayId } };
    const newerPage = { data: { vanDays: [makeDay(secondDayId, "VAN-NEWER")], staff: [driver], nextCursor: null } };
    const olderPage = { data: { vanDays: [makeDay(thirdDayId, "VAN-STALE")], staff: [driver], nextCursor: null } };
    let releaseOlder: ((value: typeof olderPage) => void) | undefined;
    api.getVanDays.mockImplementation(({ cursor }: { cursor?: string | null }) => {
      if (!cursor) return Promise.resolve(firstPage);
      if (!releaseOlder) return new Promise((resolve) => { releaseOlder = resolve; });
      return Promise.resolve(newerPage);
    });
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(releaseOlder).toBeTypeOf("function"));

    await addProductRow();
    fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: productId } });
    fireEvent.change(screen.getByLabelText("Opening quantity"), { target: { value: "6" } });
    fireEvent.click(screen.getByRole("button", { name: "Save opening load" }));
    await waitFor(() => expect(api.getVanDays).toHaveBeenCalledTimes(3));
    expect(await screen.findByText("Opening load saved")).toBeInTheDocument();

    await act(async () => { releaseOlder?.(olderPage); });
    const list = screen.getByRole("list", { name: "Van day list" });
    expect(within(list).getByRole("button", { name: /VAN-NEWER/ })).toBeInTheDocument();
    expect(within(list).queryByRole("button", { name: /VAN-STALE/ })).not.toBeInTheDocument();
  });

  it("keeps CLOSED days read-only", async () => {
    const closedDay = {
      ...makeDay(), state: "CLOSED" as const,
      load: [{ productId, quantity: 3, productName: product.name, unit: product.unit }],
    };
    installApi([closedDay]);
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    expect(await screen.findByText("Read-only")).toBeInTheDocument();
    expect(screen.getByText("Water")).toBeInTheDocument();
    expect(screen.queryByLabelText("Opening quantity")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Active customer")).not.toBeInTheDocument();
  });

  it("links an OPEN van day to its reconciliation and closing screen", async () => {
    installApi([{ ...makeDay(), state: "OPEN" as const }]);
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

    const link = await screen.findByRole("link", { name: "Close this day" });
    expect(link).toHaveAttribute("href", `/supervisor/reconciliation?vanDayId=${dayId}`);
  });

  it("links a CLOSED van day to its saved read-only reconciliation", async () => {
    installApi([{ ...makeDay(), state: "CLOSED" as const }]);
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

    const link = await screen.findByRole("link", { name: "View saved reconciliation" });
    expect(link).toHaveAttribute("href", `/supervisor/reconciliation?vanDayId=${dayId}`);
  });

  it("does not show a reconciliation close link for PREPARING days", async () => {
    installApi([makeDay()]);
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    expect(screen.queryByRole("link", { name: "Close this day" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "View saved reconciliation" })).not.toBeInTheDocument();
  });

  it("retries uncertain writes with the exact original body and idempotency key", async () => {
    api.replaceVanDayLoad.mockRejectedValueOnce(new ApiClientError("uncertain", 0, "NETWORK_ERROR", true));
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    await addProductRow();
    fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: productId } });
    fireEvent.change(screen.getByLabelText("Opening quantity"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save opening load" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry the same request" }));
    await waitFor(() => expect(api.replaceVanDayLoad).toHaveBeenCalledTimes(2));
    expect(api.replaceVanDayLoad.mock.calls[1]).toEqual(api.replaceVanDayLoad.mock.calls[0]);
    expect(await screen.findByText("Opening load saved")).toBeInTheDocument();
  });

  it("persists a revision-sensitive load request before calling the mutation API", async () => {
    let savedBeforeRequest: Record<string, unknown> | null = null;
    api.replaceVanDayLoad.mockImplementationOnce(async () => {
      expect(window.sessionStorage.length).toBe(1);
      savedBeforeRequest = JSON.parse(window.sessionStorage.getItem(window.sessionStorage.key(0)!)!) as Record<string, unknown>;
      return { replayed: false, data: { success: true, data: { vanDayId: dayId, revision: 2, load: [{ productId, quantity: 4 }] } } };
    });
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    await addProductRow();
    fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: productId } });
    fireEvent.change(screen.getByLabelText("Opening quantity"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Save opening load" }));
    expect(await screen.findByText("Opening load saved")).toBeInTheDocument();
    expect(savedBeforeRequest).toMatchObject({
      actorId: supervisorId,
      kind: "van-day-load-replace",
      requestKey: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      requestPayload: { expectedRevision: 1, items: [{ productId, quantity: 4 }] },
    });
  });

  it("discovers multiple pending operation kinds across van days and blocks new mutations", async () => {
    installApi([makeDay(), makeDay(secondDayId, "VAN-B"), makeDay(thirdDayId, "VAN-C")]);
    for (const operation of [pendingCreate(), pendingLoad(), pendingVisit()]) {
      expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    }
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

    expect(await screen.findByText(/Create VAN-RECOVER for 2026-06-03/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`van day ${secondDayId}`))).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`van day ${thirdDayId}`))).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Check saved result" })).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Create van day" })).toBeDisabled();
    expect(api.createVanDay).not.toHaveBeenCalled();
    expect(api.replaceVanDayLoad).not.toHaveBeenCalled();
    expect(api.assignVanDayVisit).not.toHaveBeenCalled();
    expect(api.openVanDay).not.toHaveBeenCalled();
  });

  it("keeps same-key visit records visible and blocks every van-day mutation", async () => {
    installApi([makeDay(), makeDay(secondDayId, "VAN-B"), makeDay(thirdDayId, "VAN-C")]);
    const first = pendingVisit(secondDayId);
    const second = pendingVisit(thirdDayId);
    expect(persistPendingSupervisorOperation(first)).toEqual({ status: "persisted" });
    const secondStorageKey = `routebook:pending-supervisor-operation:v1:${supervisorId}:visit-assign:${thirdDayId}`;
    window.sessionStorage.setItem(secondStorageKey, JSON.stringify(second));
    const receiptLookup = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", receiptLookup);

    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

    expect(await screen.findByText(/shared by multiple van-day operations/i)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`van day ${secondDayId}`))).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`van day ${thirdDayId}`))).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Check saved result" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Check saved result" }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.getAllByRole("button", { name: "Retry the same request" }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.getByRole("button", { name: "Create van day" })).toBeDisabled();
    expect(receiptLookup).not.toHaveBeenCalled();
    expect(api.createVanDay).not.toHaveBeenCalled();
    expect(api.replaceVanDayLoad).not.toHaveBeenCalled();
    expect(api.assignVanDayVisit).not.toHaveBeenCalled();
    expect(api.openVanDay).not.toHaveBeenCalled();
    expect(window.sessionStorage.length).toBe(2);
  });

  it("recovers a dropped van-day creation after remount without posting again", async () => {
    api.createVanDay.mockRejectedValueOnce(new ApiClientError("uncertain", 0, "NETWORK_ERROR", true));
    const firstRender = render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await waitFor(() => expect(screen.getByLabelText("Active driver")).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Van code"), { target: { value: "van-recover" } });
    fireEvent.change(screen.getByLabelText("Business date"), { target: { value: "2026-06-03" } });
    fireEvent.change(screen.getByLabelText("Active driver"), { target: { value: driverId } });
    fireEvent.click(screen.getByRole("button", { name: "Create van day" }));
    expect(await screen.findByRole("button", { name: "Retry the same request" })).toBeInTheDocument();
    const pending = JSON.parse(window.sessionStorage.getItem(window.sessionStorage.key(0)!)!) as Extract<PendingSupervisorOperation, { kind: "van-day-create" }>;
    firstRender.unmount();

    const created = { ...makeDay(secondDayId, pending.requestPayload.vanCode), businessDate: pending.requestPayload.businessDate, driver };
    const createdReceiptData = {
      id: secondDayId, vanCode: pending.requestPayload.vanCode, businessDate: pending.requestPayload.businessDate,
      state: "PREPARING" as const, revision: 1, driver,
    };
    const receipt = {
      success: true,
      data: {
        requestKey: pending.requestKey, methodRoute: pending.route, originalStatus: 201,
        originalResponse: { success: true, data: { vanDay: createdReceiptData } },
        createdAt: "2026-12-01T08:00:00.000Z",
      },
    };
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify(receipt), { status: 200, headers: { "Content-Type": "application/json" } }))));
    installApi([makeDay(), created]);
    api.createVanDay.mockClear();
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

    expect(await screen.findByText("Van day creation confirmed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /VAN-RECOVER/ })).toBeInTheDocument();
    expect(api.createVanDay).not.toHaveBeenCalled();
    expect(window.sessionStorage.length).toBe(0);
  });

  it("confirms a recovered visit assignment without posting again", async () => {
    const operation = pendingVisit();
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    const receipt = {
      success: true,
      data: {
        requestKey: operation.requestKey, methodRoute: operation.route, originalStatus: 201,
        originalResponse: {
          success: true,
          data: { visit: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", position: 1, customer: { id: customerId, name: customer.name, location: customer.location } }, vanDayRevision: 2 },
        },
        createdAt: "2026-12-01T08:00:00.000Z",
      },
    };
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify(receipt), { status: 200, headers: { "Content-Type": "application/json" } })));
    vi.stubGlobal("fetch", fetcher);
    installApi([makeDay(), makeDay(secondDayId, "VAN-B"), makeDay(thirdDayId, "VAN-C")]);
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

    expect(await screen.findByText("Visit assignment confirmed")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledWith(`/api/operations/${operation.requestKey}`, expect.objectContaining({ method: "GET" }));
    expect(api.assignVanDayVisit).not.toHaveBeenCalled();
    expect(window.sessionStorage.length).toBe(0);
  });

  it("confirms a recovered van-day opening without posting again", async () => {
    const operation = pendingOpen();
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    const receipt = {
      success: true,
      data: {
        requestKey: operation.requestKey, methodRoute: operation.route, originalStatus: 200,
        originalResponse: { success: true, data: { id: thirdDayId, state: "OPEN", revision: 3 } },
        createdAt: "2026-12-01T08:00:00.000Z",
      },
    };
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify(receipt), { status: 200, headers: { "Content-Type": "application/json" } })));
    vi.stubGlobal("fetch", fetcher);
    installApi([makeDay(), makeDay(secondDayId, "VAN-B"), { ...makeDay(thirdDayId, "VAN-C"), state: "OPEN", revision: 3 }]);
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

    expect(await screen.findByText("Opening confirmed")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledWith(`/api/operations/${operation.requestKey}`, expect.objectContaining({ method: "GET" }));
    expect(api.openVanDay).not.toHaveBeenCalled();
    expect(window.sessionStorage.length).toBe(0);
  });

  it.each(["create", "load", "visit", "open"] as const)(
    "recovers a dropped %s response after remount and retries only the exact original request",
    async (kind) => {
      const openDay = {
        ...makeDay(),
        load: [{ productId, quantity: 3, productName: product.name, unit: product.unit }],
      };
      const initialDays = kind === "open" ? [openDay, makeDay(secondDayId, "VAN-B")] : [makeDay()];
      installApi(initialDays);
      const mutation = kind === "create" ? api.createVanDay
        : kind === "load" ? api.replaceVanDayLoad
          : kind === "visit" ? api.assignVanDayVisit
            : api.openVanDay;
      mutation.mockRejectedValueOnce(new ApiClientError("uncertain", 0, "NETWORK_ERROR", true));

      const firstRender = render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
      await screen.findByRole("heading", { name: "VAN-A" });
      if (kind === "create") {
        await waitFor(() => expect(screen.getByLabelText("Active driver")).toBeEnabled());
        fireEvent.change(screen.getByLabelText("Van code"), { target: { value: "van-retry" } });
        fireEvent.change(screen.getByLabelText("Business date"), { target: { value: "2026-06-03" } });
        fireEvent.change(screen.getByLabelText("Active driver"), { target: { value: driverId } });
        fireEvent.click(screen.getByRole("button", { name: "Create van day" }));
      } else if (kind === "load") {
        await addProductRow();
        fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: productId } });
        fireEvent.change(screen.getByLabelText("Opening quantity"), { target: { value: "11" } });
        fireEvent.click(screen.getByRole("button", { name: "Save opening load" }));
      } else if (kind === "visit") {
        await waitFor(() => expect(screen.getByLabelText("Active customer")).toBeEnabled());
        fireEvent.change(screen.getByLabelText("Active customer"), { target: { value: customerId } });
        fireEvent.click(screen.getByRole("button", { name: "Assign visit" }));
      } else {
        const reviewButton = await screen.findByRole("button", { name: "Review and confirm opening" });
        await waitFor(() => expect(reviewButton).toBeEnabled());
        fireEvent.click(reviewButton);
        const confirmButton = await screen.findByRole("button", { name: "Confirm and open" });
        await waitFor(() => expect(confirmButton).toBeEnabled());
        fireEvent.click(confirmButton);
      }

      expect(await screen.findByRole("button", { name: "Retry the same request" })).toBeInTheDocument();
      expect(mutation).toHaveBeenCalledTimes(1);
      const storedKey = window.sessionStorage.key(0);
      expect(storedKey).not.toBeNull();
      const original = JSON.parse(window.sessionStorage.getItem(storedKey!)!) as PendingSupervisorOperation;
      expect(mutation.mock.calls[0]?.at(-1)).toBe(original.requestKey);
      const originalArguments = mutation.mock.calls[0];
      firstRender.unmount();

      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(missingReceiptResponse()));
      installApi(initialDays);
      render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
      expect(await screen.findByRole("button", { name: "Retry the same request" })).toBeInTheDocument();
      expect(mutation).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole("button", { name: "Retry the same request" }));

      await waitFor(() => expect(mutation).toHaveBeenCalledTimes(2));
      expect(mutation.mock.calls[1]).toEqual(originalArguments);
      await waitFor(() => expect(window.sessionStorage.length).toBe(0));
    },
  );

  it("blocks recovery when the actor's van-day storage is corrupt", async () => {
    window.sessionStorage.setItem(`routebook:pending-supervisor-operation:v1:${supervisorId}:van-day-open:${dayId}`, "{");
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

    expect(await screen.findByText("Van-day recovery storage contains invalid data. No van-day mutation is allowed until recovery can be verified.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create van day" })).toBeDisabled();
    expect(api.createVanDay).not.toHaveBeenCalled();
  });

  it("does not send concurrent van-day mutations after rapid repeated submits", async () => {
    const created = { ...makeDay(secondDayId, "VAN-RAPID"), driver };
    const pendingRequest = deferred<{ replayed: boolean; data: { data: { vanDay: typeof created } } }>();
    api.createVanDay.mockImplementationOnce(() => pendingRequest.promise);
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await waitFor(() => expect(screen.getByLabelText("Active driver")).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Van code"), { target: { value: "VAN-RAPID" } });
    fireEvent.change(screen.getByLabelText("Active driver"), { target: { value: driverId } });
    const submit = screen.getByRole("button", { name: "Create van day" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(api.createVanDay).toHaveBeenCalledTimes(1);
    await act(async () => {
      pendingRequest.resolve({ replayed: false, data: { data: { vanDay: created } } });
    });
    expect(await screen.findByText("Van day created")).toBeInTheDocument();
    expect(api.createVanDay).toHaveBeenCalledTimes(1);
  });

  it("confirms a recovered load receipt without resubmitting and keeps the current selection", async () => {
    const operation = pendingLoad(secondDayId);
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    const receipt = {
      success: true,
      data: {
        requestKey: operation.requestKey,
        methodRoute: operation.route,
        originalStatus: 200,
        originalResponse: {
          success: true,
          data: { vanDayId: secondDayId, revision: 8, load: operation.requestPayload.items },
        },
        createdAt: "2026-12-01T08:00:00.000Z",
      },
    };
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify(receipt), {
      status: 200, headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetcher);
    installApi([makeDay(), makeDay(secondDayId, "VAN-B")]);
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

    expect(await screen.findByText("Saved load confirmed")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledWith(`/api/operations/${operation.requestKey}`, expect.objectContaining({ method: "GET" }));
    expect(api.replaceVanDayLoad).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "VAN-A" })).toBeInTheDocument();
    expect(window.sessionStorage.length).toBe(0);
  });

  it("retains confirmed recovery when storage cleanup fails and clears only after a later confirmed check", async () => {
    const operation = pendingLoad(secondDayId);
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    const receipt = {
      success: true,
      data: {
        requestKey: operation.requestKey, methodRoute: operation.route, originalStatus: 200,
        originalResponse: { success: true, data: { vanDayId: secondDayId, revision: 8, load: operation.requestPayload.items } },
        createdAt: "2026-12-01T08:00:00.000Z",
      },
    };
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify(receipt), { status: 200, headers: { "Content-Type": "application/json" } })));
    vi.stubGlobal("fetch", fetcher);
    installApi([makeDay(), makeDay(secondDayId, "VAN-B")]);
    failNextStorageRemoval();
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

    expect(await screen.findByText("Van-day operation confirmed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh confirmed result" })).toBeInTheDocument();
    expect(window.sessionStorage.length).toBe(1);
    expect(api.replaceVanDayLoad).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Refresh confirmed result" }));
    await waitFor(() => expect(window.sessionStorage.length).toBe(0));
    expect(api.replaceVanDayLoad).not.toHaveBeenCalled();
  });

  it("keeps a confirmed operation available when authoritative refresh fails", async () => {
    const operation = pendingLoad(secondDayId);
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    const receipt = {
      success: true,
      data: {
        requestKey: operation.requestKey, methodRoute: operation.route, originalStatus: 200,
        originalResponse: { success: true, data: { vanDayId: secondDayId, revision: 8, load: operation.requestPayload.items } },
        createdAt: "2026-12-01T08:00:00.000Z",
      },
    };
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify(receipt), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetcher);
    installApi([makeDay(), makeDay(secondDayId, "VAN-B")]);
    let failTargetRefresh = true;
    api.getVanDaySnapshot.mockImplementation(async (day: VanDayRecord) => {
      if (day.id === secondDayId && failTargetRefresh) {
        failTargetRefresh = false;
        throw new Error("snapshot unavailable");
      }
      return { ...day, availableStock: day.load.map((item) => ({ productId: item.productId, quantity: item.quantity })) };
    });
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

    expect(await screen.findByText("Van-day operation confirmed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh confirmed result" })).toBeInTheDocument();
    expect(api.replaceVanDayLoad).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Refresh confirmed result" }));
    await waitFor(() => expect(screen.queryByText("Van-day operation confirmed")).not.toBeInTheDocument());
    expect(api.replaceVanDayLoad).not.toHaveBeenCalled();
  });

  it.each(["create", "load", "visit", "open"] as const)(
    "retains confirmed %s recovery when matching-record cleanup fails",
    async (kind) => {
      const operation = kind === "create" ? pendingCreate()
        : kind === "load" ? pendingLoad(secondDayId)
          : kind === "visit" ? pendingVisit(thirdDayId)
            : pendingOpen(thirdDayId);
      const targetDayId = operation.kind === "van-day-create" ? secondDayId : operation.resourceContext.vanDayId;
      const targetDay = operation.kind === "van-day-create"
        ? { ...makeDay(targetDayId, operation.requestPayload.vanCode), businessDate: operation.requestPayload.businessDate }
        : makeDay(targetDayId, targetDayId === secondDayId ? "VAN-B" : "VAN-C");
      const days = [makeDay(), targetDay];
      expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(operationReceipt(operation)), {
        status: 200, headers: { "Content-Type": "application/json" },
      })));
      installApi(days);
      failNextStorageRemoval();
      render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

      expect(await screen.findByRole("button", { name: "Refresh confirmed result" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Retry the same request" })).not.toBeInTheDocument();
      expect(window.sessionStorage.length).toBe(1);
      expect(api.createVanDay).not.toHaveBeenCalled();
      expect(api.replaceVanDayLoad).not.toHaveBeenCalled();
      expect(api.assignVanDayVisit).not.toHaveBeenCalled();
      expect(api.openVanDay).not.toHaveBeenCalled();
    },
  );

  it.each(["create", "load", "visit", "open"] as const)(
    "keeps confirmed %s recovery available when authoritative refresh fails",
    async (kind) => {
      const operation = kind === "create" ? pendingCreate()
        : kind === "load" ? pendingLoad(secondDayId)
          : kind === "visit" ? pendingVisit(thirdDayId)
            : pendingOpen(thirdDayId);
      const targetDayId = operation.kind === "van-day-create" ? secondDayId : operation.resourceContext.vanDayId;
      const targetDay = operation.kind === "van-day-create"
        ? { ...makeDay(targetDayId, operation.requestPayload.vanCode), businessDate: operation.requestPayload.businessDate }
        : makeDay(targetDayId, targetDayId === secondDayId ? "VAN-B" : "VAN-C");
      const days = [makeDay(), targetDay];
      expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(operationReceipt(operation)), {
        status: 200, headers: { "Content-Type": "application/json" },
      })));
      installApi(days);
      const originalSnapshot = api.getVanDaySnapshot.getMockImplementation();
      let failTargetRefresh = true;
      api.getVanDaySnapshot.mockImplementation(async (day: VanDayRecord) => {
        if (day.id === targetDayId && failTargetRefresh) {
          failTargetRefresh = false;
          throw new Error("authoritative snapshot unavailable");
        }
        return originalSnapshot!(day);
      });
      render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

      expect(await screen.findByRole("button", { name: "Refresh confirmed result" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Retry the same request" })).not.toBeInTheDocument();
      expect(window.sessionStorage.length).toBe(0);
      expect(api.createVanDay).not.toHaveBeenCalled();
      expect(api.replaceVanDayLoad).not.toHaveBeenCalled();
      expect(api.assignVanDayVisit).not.toHaveBeenCalled();
      expect(api.openVanDay).not.toHaveBeenCalled();
    },
  );

  it("does not clear an uncertain prior operation after a retry receives a stale-revision rejection", async () => {
    api.replaceVanDayLoad
      .mockRejectedValueOnce(new ApiClientError("uncertain", 0, "NETWORK_ERROR", true))
      .mockRejectedValueOnce(new ApiClientError("stale", 409, "STALE_REVISION"));
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    await addProductRow();
    fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: productId } });
    fireEvent.change(screen.getByLabelText("Opening quantity"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save opening load" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry the same request" }));

    await waitFor(() => expect(api.replaceVanDayLoad).toHaveBeenCalledTimes(2));
    expect(window.sessionStorage.length).toBe(1);
    expect(screen.getByRole("button", { name: "Retry the same request" })).toBeInTheDocument();
  });

  it("does not apply a late receipt result after the authenticated actor changes", async () => {
    const operation = pendingLoad(secondDayId);
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    const pendingLookup = deferred<Response>();
    const fetcher = vi.fn().mockReturnValue(pendingLookup.promise);
    vi.stubGlobal("fetch", fetcher);
    installApi([makeDay(), makeDay(secondDayId, "VAN-B")]);
    const view = render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith(`/api/operations/${operation.requestKey}`, expect.objectContaining({ method: "GET" })));

    view.rerender(<SupervisorVanDaysClient actorId={otherSupervisorId} today="2026-06-01" />);
    expect(await screen.findByRole("button", { name: "Create van day" })).toBeEnabled();
    await act(async () => {
      pendingLookup.resolve(new Response(JSON.stringify(operationReceipt(operation)), {
        status: 200, headers: { "Content-Type": "application/json" },
      }));
    });

    expect(window.sessionStorage.length).toBe(1);
    expect(screen.queryByRole("button", { name: "Retry the same request" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create van day" })).toBeEnabled();
    expect(api.createVanDay).not.toHaveBeenCalled();
  });

  it("confirms a late receipt for its original day without changing the newly selected day or another pending operation", async () => {
    const load = pendingLoad(secondDayId);
    const opening = pendingOpen(thirdDayId);
    expect(persistPendingSupervisorOperation(load)).toEqual({ status: "persisted" });
    expect(persistPendingSupervisorOperation(opening)).toEqual({ status: "persisted" });
    const pendingLookup = deferred<Response>();
    const fetcher = vi.fn((url: string | URL | Request) => String(url).endsWith(load.requestKey)
      ? pendingLookup.promise
      : Promise.resolve(missingReceiptResponse()));
    vi.stubGlobal("fetch", fetcher);
    installApi([makeDay(), makeDay(secondDayId, "VAN-B"), makeDay(thirdDayId, "VAN-C")]);
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith(`/api/operations/${load.requestKey}`, expect.objectContaining({ method: "GET" })));
    fireEvent.click(screen.getByRole("button", { name: /VAN-C/ }));
    expect(await screen.findByRole("heading", { name: "VAN-C" })).toBeInTheDocument();

    await act(async () => {
      pendingLookup.resolve(new Response(JSON.stringify(operationReceipt(load)), {
        status: 200, headers: { "Content-Type": "application/json" },
      }));
    });

    expect(screen.getByRole("heading", { name: "VAN-C" })).toBeInTheDocument();
    expect(window.sessionStorage.length).toBe(1);
    expect(window.sessionStorage.getItem(`routebook:pending-supervisor-operation:v1:${supervisorId}:van-day-open:${thirdDayId}`)).not.toBeNull();
    expect(api.replaceVanDayLoad).not.toHaveBeenCalled();
    expect(api.openVanDay).not.toHaveBeenCalled();
  });

  it("keeps a late successful mutation response scoped to its original van day", async () => {
    installApi([makeDay(), makeDay(secondDayId, "VAN-B")]);
    const mutationResponse = deferred<{ replayed: boolean; data: { success: true; data: { vanDayId: string; revision: number; load: Array<{ productId: string; quantity: number }> } } }>();
    api.replaceVanDayLoad.mockImplementationOnce(() => mutationResponse.promise);
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    await addProductRow();
    fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: productId } });
    fireEvent.change(screen.getByLabelText("Opening quantity"), { target: { value: "6" } });
    fireEvent.click(screen.getByRole("button", { name: "Save opening load" }));
    await waitFor(() => expect(api.replaceVanDayLoad).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /VAN-B/ }));
    expect(await screen.findByRole("heading", { name: "VAN-B" })).toBeInTheDocument();

    await act(async () => {
      mutationResponse.resolve({ replayed: false, data: { success: true, data: { vanDayId: dayId, revision: 2, load: [{ productId, quantity: 6 }] } } });
    });

    expect(screen.getByRole("heading", { name: "VAN-B" })).toBeInTheDocument();
    expect(window.sessionStorage.length).toBe(0);
    expect(api.replaceVanDayLoad).toHaveBeenCalledTimes(1);
  });

  it("does not let a successful mutation response for a former actor affect the new actor screen", async () => {
    installApi();
    const mutationResponse = deferred<{ replayed: boolean; data: { data: { vanDay: ReturnType<typeof makeDay> } } }>();
    api.createVanDay.mockImplementationOnce(() => mutationResponse.promise);
    const view = render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await waitFor(() => expect(screen.getByLabelText("Active driver")).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Van code"), { target: { value: "VAN-LATE" } });
    fireEvent.change(screen.getByLabelText("Active driver"), { target: { value: driverId } });
    fireEvent.click(screen.getByRole("button", { name: "Create van day" }));
    await waitFor(() => expect(api.createVanDay).toHaveBeenCalledTimes(1));
    expect(window.sessionStorage.length).toBe(1);

    view.rerender(<SupervisorVanDaysClient actorId={otherSupervisorId} today="2026-06-01" />);
    expect(await screen.findByRole("button", { name: "Create van day" })).toBeEnabled();
    await act(async () => {
      mutationResponse.resolve({ replayed: false, data: { data: { vanDay: { ...makeDay(secondDayId, "VAN-LATE"), driver } } } });
    });

    expect(screen.getByRole("button", { name: "Create van day" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Refresh confirmed result" })).not.toBeInTheDocument();
    expect(window.sessionStorage.length).toBe(0);
    expect(api.createVanDay).toHaveBeenCalledTimes(1);
  });

  it("does not submit mutations when strict-mode recovery effects replay", async () => {
    expect(persistPendingSupervisorOperation(pendingLoad())).toEqual({ status: "persisted" });
    const fetcher = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetcher);
    render(<StrictMode><SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" /></StrictMode>);

    expect(await screen.findByRole("button", { name: "Retry the same request" })).toBeInTheDocument();
    expect(fetcher.mock.calls.every(([url, options]) => String(url).startsWith("/api/operations/") && (options as RequestInit).method === "GET")).toBe(true);
    expect(api.createVanDay).not.toHaveBeenCalled();
    expect(api.replaceVanDayLoad).not.toHaveBeenCalled();
    expect(api.assignVanDayVisit).not.toHaveBeenCalled();
    expect(api.openVanDay).not.toHaveBeenCalled();
  });

  it("does not expose another actor's saved van-day operation", async () => {
    const operation = { ...pendingLoad(), actorId: otherSupervisorId };
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);

    await screen.findByRole("heading", { name: "VAN-A" });
    expect(screen.queryByRole("button", { name: "Retry the same request" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create van day" })).toBeEnabled();
    expect(api.replaceVanDayLoad).not.toHaveBeenCalled();
  });

  it("uses the latest server snapshot after a historical idempotency replay", async () => {
    api.replaceVanDayLoad
      .mockRejectedValueOnce(new ApiClientError("uncertain", 0, "NETWORK_ERROR", true))
      .mockImplementationOnce(async () => ({ replayed: true, data: { success: true, data: { vanDayId: dayId, revision: 2, load: [{ productId, quantity: 4 }] } } }));
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    await addProductRow();
    fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: productId } });
    fireEvent.change(screen.getByLabelText("Opening quantity"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Save opening load" }));
    expect(await screen.findByRole("button", { name: "Retry the same request" })).toBeInTheDocument();

    currentDays = [{
      ...makeDay(),
      revision: 5,
      load: [{ productId, quantity: 8, productName: product.name, unit: product.unit }],
    }];
    fireEvent.click(screen.getByRole("button", { name: "Retry the same request" }));
    expect(await screen.findByText("Saved load confirmed")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Revision 5. Changes are saved before the day opens.")).toBeInTheDocument());
    expect(screen.getByLabelText("Opening quantity")).toHaveValue(8);
    expect(api.replaceVanDayLoad.mock.calls[1]).toEqual(api.replaceVanDayLoad.mock.calls[0]);
  });

  it("distinguishes a successful save from a failed refresh and blocks further writes until refresh", async () => {
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    await addProductRow();
    fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: productId } });
    fireEvent.change(screen.getByLabelText("Opening quantity"), { target: { value: "9" } });
    api.getVanDaySnapshot.mockRejectedValueOnce(new Error("refresh unavailable"));
    fireEvent.click(screen.getByRole("button", { name: "Save opening load" }));
    expect(await screen.findByText("Saved, refresh needed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save opening load" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Refresh van day" }));
    await waitFor(() => expect(screen.queryByText("Refresh required")).not.toBeInTheDocument());
    expect(screen.queryByText("Draft needs review")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save opening load" })).toBeDisabled();
  });

  it("preserves a stale draft and requires explicit reapplication after refreshing the saved revision", async () => {
    installApi([{ ...makeDay(), load: [{ productId, quantity: 5, productName: product.name, unit: product.unit }] }]);
    api.replaceVanDayLoad.mockImplementationOnce(async () => {
      currentDays = [{ ...makeDay(), revision: 2, load: [{ productId, quantity: 7, productName: product.name, unit: product.unit }] }];
      throw new ApiClientError("stale", 409, "STALE_REVISION");
    });
    render(<SupervisorVanDaysClient actorId={supervisorId} today="2026-06-01" />);
    await screen.findByRole("heading", { name: "VAN-A" });
    fireEvent.change(await screen.findByLabelText("Opening quantity"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save opening load" }));
    expect(await screen.findByText("Draft needs review")).toBeInTheDocument();
    expect(screen.getByText("Water: 7 case")).toBeInTheDocument();
    expect(screen.getByLabelText("Opening quantity")).toHaveValue(2);
    expect(screen.getByRole("button", { name: "Save opening load" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Reapply my draft to the latest revision" }));
    expect(screen.getByRole("button", { name: "Save opening load" })).toBeEnabled();
    expect(api.replaceVanDayLoad).toHaveBeenCalledWith(dayId, { expectedRevision: 1, items: [{ productId, quantity: 2 }] }, "00000000-0000-4000-8000-000000000002");
  });
});
