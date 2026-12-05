import { z } from "zod";
import { ApiClientError } from "./client";
import {
  customersListResponseSchema,
  productsListResponseSchema,
  type CustomerRecord,
  type ProductRecord,
} from "./contracts/customer-product";
import {
  vanDaySchema,
  vanDayVisitsResponseSchema,
  vanDaysResponseSchema,
  type CreateVanDayRequest,
  type ReplaceVanDayLoadRequest,
} from "./contracts/van-days";
import { vanDayStockResponseSchema } from "./contracts/van-day-stock";

export type VanDayRecord = z.infer<typeof vanDaySchema>;
export type VanDayPage = z.infer<typeof vanDaysResponseSchema>["data"];
export type CustomerPage = z.infer<typeof customersListResponseSchema>["data"];
export type ProductPage = z.infer<typeof productsListResponseSchema>["data"];

type ReadOptions = { signal?: AbortSignal; fetcher?: typeof fetch };
type MutationResult<T> = { data: T; replayed: boolean };

const createResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    vanDay: z.object({
      id: z.string().uuid(),
      vanCode: z.string(),
      businessDate: z.string(),
      state: z.literal("PREPARING"),
      revision: z.number().int().positive(),
      driver: z.object({ id: z.string().uuid(), displayName: z.string() }),
    }),
  }),
});

const loadResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    vanDayId: z.string().uuid(),
    revision: z.number().int().positive(),
    load: z.array(z.object({ productId: z.string().uuid(), quantity: z.number().int().positive() })),
  }),
});

const assignVisitResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    visit: z.object({
      id: z.string().uuid(),
      position: z.number().int().positive(),
      customer: z.object({ id: z.string().uuid(), name: z.string(), location: z.string() }),
    }),
    vanDayRevision: z.number().int().positive(),
  }),
});

const openResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    id: z.string().uuid(),
    state: z.literal("OPEN"),
    revision: z.number().int().positive(),
  }),
});

const csrfResponseSchema = z.object({ token: z.string().min(1) });

function errorCode(payload: unknown): string {
  if (
    typeof payload === "object" && payload !== null &&
    "error" in payload && typeof payload.error === "object" && payload.error !== null &&
    "code" in payload.error && typeof payload.error.code === "string"
  ) return payload.error.code;
  return "REQUEST_FAILED";
}

async function fetchJson<TSchema extends z.ZodType>(
  path: string,
  schema: TSchema,
  message: string,
  { fetcher = fetch, signal }: ReadOptions = {},
): Promise<z.infer<TSchema>> {
  let response: Response;
  try {
    response = await fetcher(path, {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiClientError(message, 0, "NETWORK_ERROR");
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiClientError("The service returned an invalid response.", response.status, "INVALID_RESPONSE");
  }
  if (!response.ok) throw new ApiClientError(message, response.status, errorCode(payload));

  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw new ApiClientError("The service returned an invalid response.", 502, "INVALID_RESPONSE");
  return parsed.data;
}

export async function getVanDays(
  { cursor = null, limit = 25, ...options }: ReadOptions & { cursor?: string | null; limit?: number } = {},
) {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set("cursor", cursor);
  return fetchJson(`/api/van-days?${query}`, vanDaysResponseSchema, "Van days could not be loaded.", options);
}

export async function getCustomersPage(
  { cursor = null, limit = 100, ...options }: ReadOptions & { cursor?: string | null; limit?: number } = {},
) {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set("cursor", cursor);
  return fetchJson(`/api/customers?${query}`, customersListResponseSchema, "Customers could not be loaded.", options);
}

export async function getProductsPage(
  { cursor = null, limit = 100, ...options }: ReadOptions & { cursor?: string | null; limit?: number } = {},
) {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set("cursor", cursor);
  return fetchJson(`/api/products?${query}`, productsListResponseSchema, "Products could not be loaded.", options);
}

export async function getVanDaySnapshot(
  day: VanDayRecord,
  options: ReadOptions = {},
): Promise<VanDayRecord & { availableStock: Array<{ productId: string; quantity: number }> }> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const [stockResult, visitsResult] = await Promise.all([
      fetchJson(`/api/van-days/${day.id}/stock`, vanDayStockResponseSchema, "Van-day stock could not be loaded.", options),
      fetchJson(`/api/van-days/${day.id}/visits`, vanDayVisitsResponseSchema, "Van-day visits could not be loaded.", options),
    ]);
    const stock = stockResult.data;
    const visits = visitsResult.data;
    if (stock.vanDay.id !== day.id || visits.vanDay.id !== day.id) {
      throw new ApiClientError("The service returned a different van day than requested.", 502, "INVALID_RESPONSE");
    }
    if (
      stock.vanDay.revision === visits.vanDay.revision &&
      stock.vanDay.state === visits.vanDay.state
    ) {
      return {
        ...day,
        vanCode: stock.vanDay.vanCode,
        businessDate: stock.vanDay.businessDate,
        state: stock.vanDay.state,
        revision: stock.vanDay.revision,
        load: stock.stock.map((item) => ({
          productId: item.product.id,
          productName: item.product.name,
          unit: item.product.unit,
          quantity: item.openingQuantity,
        })),
        visits: visits.visits,
        availableStock: stock.stock.map((item) => ({
          productId: item.product.id,
          quantity: item.availableQuantity,
        })),
      };
    }
  }
  throw new ApiClientError("The van day changed while it was being refreshed. Refresh again before continuing.", 409, "INCONSISTENT_SNAPSHOT");
}

async function getCsrfToken(fetcher: typeof fetch): Promise<string> {
  let response: Response;
  try {
    response = await fetcher("/api/csrf", {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
  } catch {
    throw new ApiClientError("Secure request preparation failed. Try again.", 0, "CSRF_UNAVAILABLE");
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiClientError("Secure request preparation failed. Try again.", response.status, "CSRF_UNAVAILABLE");
  }
  const parsed = csrfResponseSchema.safeParse(payload);
  if (!response.ok || !parsed.success) {
    throw new ApiClientError("Secure request preparation failed. Try again.", response.status, errorCode(payload));
  }
  return parsed.data.token;
}

export async function mutate<TSchema extends z.ZodType>(
  method: "POST" | "PUT",
  path: string,
  body: unknown,
  idempotencyKey: string,
  schema: TSchema,
  message: string,
  { fetcher = fetch }: ReadOptions = {},
): Promise<MutationResult<z.infer<TSchema>>> {
  const csrfToken = await getCsrfToken(fetcher);
  let response: Response;
  try {
    response = await fetcher(path, {
      method,
      cache: "no-store",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify(body),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiClientError(message, 0, "NETWORK_ERROR", true);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiClientError("The result could not be confirmed. Retry the same request.", response.status, "INVALID_RESPONSE", true);
  }
  if (!response.ok) {
    throw new ApiClientError(message, response.status, errorCode(payload), response.status >= 500);
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiClientError("The result could not be confirmed. Retry the same request.", 502, "INVALID_RESPONSE", true);
  }
  return { data: parsed.data, replayed: response.headers.get("Idempotency-Replayed") === "true" };
}

export function createVanDay(
  request: CreateVanDayRequest,
  idempotencyKey: string,
  options?: ReadOptions,
) {
  return mutate("POST", "/api/van-days", request, idempotencyKey, createResponseSchema, "The van day could not be created.", options);
}

export function replaceVanDayLoad(
  vanDayId: string,
  request: ReplaceVanDayLoadRequest,
  idempotencyKey: string,
  options?: ReadOptions,
) {
  return mutate("PUT", `/api/van-days/${vanDayId}/load`, request, idempotencyKey, loadResponseSchema, "The opening load could not be saved.", options);
}

export function assignVanDayVisit(
  vanDayId: string,
  request: { customerId: string },
  idempotencyKey: string,
  options?: ReadOptions,
) {
  return mutate("POST", `/api/van-days/${vanDayId}/visits`, request, idempotencyKey, assignVisitResponseSchema, "The customer visit could not be assigned.", options);
}

export function openVanDay(
  vanDayId: string,
  request: { expectedRevision: number },
  idempotencyKey: string,
  options?: ReadOptions,
) {
  return mutate("POST", `/api/van-days/${vanDayId}/open`, request, idempotencyKey, openResponseSchema, "The van day could not be opened.", options);
}

export type { CustomerRecord, ProductRecord };
