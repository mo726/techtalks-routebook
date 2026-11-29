import { describe, expect, it, vi } from "vitest";
import { ApiClientError } from "./client";
import {
  assignVanDayVisit,
  createVanDay,
  getCustomersPage,
  getProductsPage,
  getVanDaySnapshot,
  getVanDays,
  openVanDay,
  replaceVanDayLoad,
} from "./supervisor-van-days";

const dayId = "f1fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const driverId = "d1fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const productId = "a4fd4d8c-5936-4ec5-9cc9-8d7906359b3d";
const customerId = "b4fd4d8c-5936-4ec5-9cc9-8d7906359b3d";

function jsonResponse(body: unknown, status = 200, headers?: HeadersInit) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

const dayListResponse = {
  success: true,
  data: { vanDays: [], staff: [], nextCursor: null },
};

describe("supervisor van-day API client", () => {
  it("uses same-origin no-store GET requests with encoded cursors for paginated resources", async () => {
    const fetcher = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(jsonResponse(dayListResponse))
      .mockResolvedValueOnce(jsonResponse({ success: true, data: { items: [], nextCursor: null } }))
      .mockResolvedValueOnce(jsonResponse({ success: true, data: { items: [], nextCursor: null } }));
    await getVanDays({ cursor: dayId, limit: 12, fetcher });
    await getCustomersPage({ cursor: "opaque+cursor", fetcher });
    await getProductsPage({ cursor: "opaque+cursor", fetcher });

    expect(fetcher).toHaveBeenNthCalledWith(1, `/api/van-days?limit=12&cursor=${dayId}`, expect.objectContaining({
      method: "GET", cache: "no-store", credentials: "same-origin",
    }));
    expect(fetcher.mock.calls[1]?.[0]).toBe("/api/customers?limit=100&cursor=opaque%2Bcursor");
    expect(fetcher.mock.calls[2]?.[0]).toBe("/api/products?limit=100&cursor=opaque%2Bcursor");
  });

  it("combines stock and visits only when both endpoints report the same revision and state", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ success: true, data: { vanDay: { id: dayId, vanCode: "VAN-A", businessDate: "2026-06-01", state: "PREPARING", revision: 2 }, stock: [] } }))
      .mockResolvedValueOnce(jsonResponse({ success: true, data: { vanDay: { id: dayId, state: "PREPARING", revision: 1 }, visits: [] } }))
      .mockResolvedValueOnce(jsonResponse({ success: true, data: { vanDay: { id: dayId, vanCode: "VAN-A", businessDate: "2026-06-01", state: "PREPARING", revision: 2 }, stock: [{ product: { id: productId, name: "Water", unit: "case" }, openingQuantity: 8, availableQuantity: 8 }] } }))
      .mockResolvedValueOnce(jsonResponse({ success: true, data: { vanDay: { id: dayId, state: "PREPARING", revision: 2 }, visits: [{ id: customerId, position: 1, customer: { id: customerId, name: "Shop", location: "Main Street" }, invoice: null }] } }));

    const result = await getVanDaySnapshot({
      id: dayId, vanCode: "VAN-A", businessDate: "2026-06-01", state: "PREPARING", revision: 1,
      driver: { id: driverId, displayName: "Driver" }, load: [], visits: [],
    }, { fetcher });
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(result.revision).toBe(2);
    expect(result.load).toEqual([{ productId, productName: "Water", unit: "case", quantity: 8 }]);
    expect(result.availableStock).toEqual([{ productId, quantity: 8 }]);
    expect(result.visits).toHaveLength(1);
  });

  it("rejects snapshots whose endpoint identities do not match the selected day", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ success: true, data: { vanDay: { id: driverId, vanCode: "OTHER", businessDate: "2026-06-01", state: "PREPARING", revision: 1 }, stock: [] } }))
      .mockResolvedValueOnce(jsonResponse({ success: true, data: { vanDay: { id: dayId, state: "PREPARING", revision: 1 }, visits: [] } }));
    await expect(getVanDaySnapshot({
      id: dayId, vanCode: "VAN-A", businessDate: "2026-06-01", state: "PREPARING", revision: 1,
      driver: { id: driverId, displayName: "Driver" }, load: [], visits: [],
    }, { fetcher })).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("sends create, full-replacement, visit and open contracts with CSRF and stable idempotency keys", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ token: "csrf-test" }))
      .mockResolvedValueOnce(jsonResponse({ success: true, data: { vanDay: { id: dayId, vanCode: "VAN-A", businessDate: "2026-06-01", state: "PREPARING", revision: 1, driver: { id: driverId, displayName: "Driver" } } } }, 201, { "Idempotency-Replayed": "false" }))
      .mockResolvedValueOnce(jsonResponse({ token: "csrf-test" }))
      .mockResolvedValueOnce(jsonResponse({ success: true, data: { vanDayId: dayId, revision: 2, load: [{ productId, quantity: 3 }] } }))
      .mockResolvedValueOnce(jsonResponse({ token: "csrf-test" }))
      .mockResolvedValueOnce(jsonResponse({ success: true, data: { visit: { id: customerId, position: 1, customer: { id: customerId, name: "Shop", location: "Main Street" } }, vanDayRevision: 3 } }))
      .mockResolvedValueOnce(jsonResponse({ token: "csrf-test" }))
      .mockResolvedValueOnce(jsonResponse({ success: true, data: { id: dayId, state: "OPEN", revision: 4 } }));

    await createVanDay({ vanCode: "VAN-A", businessDate: "2026-06-01", driverId }, "key-create", { fetcher });
    await replaceVanDayLoad(dayId, { expectedRevision: 1, items: [{ productId, quantity: 3 }] }, "key-load", { fetcher });
    await assignVanDayVisit(dayId, { customerId }, "key-visit", { fetcher });
    await openVanDay(dayId, { expectedRevision: 3 }, "key-open", { fetcher });

    expect(fetcher).toHaveBeenNthCalledWith(2, "/api/van-days", expect.objectContaining({
      method: "POST", body: JSON.stringify({ vanCode: "VAN-A", businessDate: "2026-06-01", driverId }),
      headers: expect.objectContaining({ "X-CSRF-Token": "csrf-test", "Idempotency-Key": "key-create" }),
    }));
    expect(fetcher).toHaveBeenNthCalledWith(4, `/api/van-days/${dayId}/load`, expect.objectContaining({ method: "PUT" }));
    expect(fetcher).toHaveBeenNthCalledWith(6, `/api/van-days/${dayId}/visits`, expect.objectContaining({ body: JSON.stringify({ customerId }) }));
    expect(fetcher).toHaveBeenNthCalledWith(8, `/api/van-days/${dayId}/open`, expect.objectContaining({ body: JSON.stringify({ expectedRevision: 3 }) }));
  });

  it("marks transport and server failures as uncertain so callers can retry the same operation", async () => {
    const networkFailure = vi.fn().mockResolvedValueOnce(jsonResponse({ token: "csrf-test" })).mockRejectedValueOnce(new TypeError("network down"));
    await expect(createVanDay({ vanCode: "VAN-A", businessDate: "2026-06-01", driverId }, "same-key", { fetcher: networkFailure })).rejects.toMatchObject({ uncertain: true, code: "NETWORK_ERROR" });

    const serverFailure = vi.fn().mockResolvedValueOnce(jsonResponse({ token: "csrf-test" })).mockResolvedValueOnce(jsonResponse({ error: { code: "INTERNAL_ERROR" } }, 500));
    await expect(openVanDay(dayId, { expectedRevision: 1 }, "same-open-key", { fetcher: serverFailure })).rejects.toMatchObject({ uncertain: true });
  });

  it("treats validation and stale revision responses as definite failures", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(jsonResponse({ token: "csrf-test" })).mockResolvedValueOnce(jsonResponse({ error: { code: "STALE_REVISION" } }, 409));
    await expect(replaceVanDayLoad(dayId, { expectedRevision: 1, items: [] }, "key", { fetcher })).rejects.toMatchObject({
      status: 409, code: "STALE_REVISION", uncertain: false,
    } satisfies Partial<ApiClientError>);
  });

  it("reports idempotency replay headers without treating the old body as authoritative", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(jsonResponse({ token: "csrf-test" })).mockResolvedValueOnce(jsonResponse(
      { success: true, data: { id: dayId, state: "OPEN", revision: 2 } }, 200, { "Idempotency-Replayed": "true" },
    ));
    const result = await openVanDay(dayId, { expectedRevision: 1 }, "replay-key", { fetcher });
    expect(result.replayed).toBe(true);
    expect(result.data.data.revision).toBe(2);
  });
});
