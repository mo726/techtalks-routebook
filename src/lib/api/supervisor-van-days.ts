import { z } from "zod";
import {
  ApiClientError,
  getOperationReceipt,
} from "./client";
import {
  closeDayResponseSchema,
  reconciliationPreviewResponseSchema,
  type CloseDayResponse,
  type ReconciliationPreviewResponse,
} from "./contracts/reconciliation";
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
import { closeDayInputSchema } from "@/lib/money";

export type VanDayRecord = z.infer<typeof vanDaySchema>;
export type VanDayPage = z.infer<typeof vanDaysResponseSchema>["data"];
export type CustomerPage = z.infer<typeof customersListResponseSchema>["data"];
export type ProductPage = z.infer<typeof productsListResponseSchema>["data"];

type ReadOptions = { signal?: AbortSignal; fetcher?: typeof fetch };
type MutationResult<T> = { data: T; replayed: boolean };
type MutationOptions = ReadOptions & {
  expectedStatus?: number;
  uncertainOnAbort?: boolean;
};

export type CloseDayPayload = z.input<typeof closeDayInputSchema>;

export type CloseDayRecovery =
  | { status: "confirmed"; response: CloseDayResponse }
  | {
      status: "unresolved";
      reason: "missing" | "not_finalized" | "lookup_failed" | "invalid_receipt";
      error?: ApiClientError;
    };

const CLOSE_DAY_METHOD_ROUTE = "POST /api/van-days/{id}/close";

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

function structuredApiError(
  payload: unknown,
  status: number,
  fallbackMessage: string,
  uncertain = false,
  uncertainOnRetryable = false,
): ApiClientError {
  const apiError = typeof payload === "object" && payload !== null &&
      "error" in payload && typeof payload.error === "object" && payload.error !== null
    ? payload.error as { code?: unknown; message?: unknown; retryable?: unknown }
    : undefined;
  const code = typeof apiError?.code === "string" ? apiError.code : "REQUEST_FAILED";
  const message = typeof apiError?.message === "string" ? apiError.message : fallbackMessage;
  const retryable = typeof apiError?.retryable === "boolean" ? apiError.retryable : false;
  return new ApiClientError(
    message,
    status,
    code,
    uncertain || (uncertainOnRetryable && retryable),
    retryable,
  );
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
  if (!response.ok) throw structuredApiError(payload, response.status, message);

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

export async function getVanDayReconciliation(
  vanDayId: string,
  options: ReadOptions = {},
): Promise<ReconciliationPreviewResponse> {
  const parsedId = z.uuid().safeParse(vanDayId);
  if (!parsedId.success) {
    throw new ApiClientError("Van day ID must be a valid UUID.", 422, "INVALID_REQUEST");
  }

  const normalizedId = parsedId.data.toLowerCase();
  const response = await fetchJson(
    `/api/van-days/${encodeURIComponent(normalizedId)}/reconciliation`,
    reconciliationPreviewResponseSchema,
    "The reconciliation could not be loaded.",
    options,
  );
  const { vanDay, status, products } = response.data;
  const productIds = new Set<string>();
  const hasDuplicateProducts = products.some(({ productId }) => {
    const normalizedProductId = productId.toLowerCase();
    if (productIds.has(normalizedProductId)) return true;
    productIds.add(normalizedProductId);
    return false;
  });

  if (
    vanDay.id.toLowerCase() !== normalizedId ||
    (vanDay.state === "CLOSED") !== (status === "SAVED") ||
    hasDuplicateProducts
  ) {
    throw new ApiClientError(
      "The service returned a mismatched reconciliation snapshot.",
      502,
      "INVALID_RESPONSE",
    );
  }

  return response;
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
    throw structuredApiError(payload, response.status, "Secure request preparation failed. Try again.");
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
  { fetcher = fetch, signal, expectedStatus, uncertainOnAbort = false }: MutationOptions = {},
): Promise<MutationResult<z.infer<TSchema>>> {
  let serializedBody: string;
  try {
    serializedBody = JSON.stringify(body);
  } catch {
    throw new ApiClientError("The request body is invalid.", 422, "INVALID_REQUEST");
  }
  if (typeof serializedBody !== "string") {
    throw new ApiClientError("The request body is invalid.", 422, "INVALID_REQUEST");
  }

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
      body: serializedBody,
      signal,
    });
  } catch (error) {
    if (
      typeof error === "object" && error !== null &&
      "name" in error && error.name === "AbortError"
    ) {
      if (!uncertainOnAbort) throw error;
      throw new ApiClientError(message, 0, "REQUEST_ABORTED", true);
    }
    throw new ApiClientError(message, 0, "NETWORK_ERROR", true);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiClientError(
      "The result could not be confirmed. Check the operation receipt before retrying.",
      response.status,
      "INVALID_RESPONSE",
      response.ok || response.status >= 500,
    );
  }
  if (!response.ok) {
    throw structuredApiError(payload, response.status, message, response.status >= 500, true);
  }
  if (expectedStatus !== undefined && response.status !== expectedStatus) {
    throw new ApiClientError(
      "The result could not be confirmed. Check the operation receipt before retrying.",
      response.status,
      "UNEXPECTED_STATUS",
      true,
    );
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

export async function closeVanDay(
  vanDayId: string,
  request: CloseDayPayload,
  idempotencyKey: string,
  options: ReadOptions = {},
): Promise<MutationResult<CloseDayResponse>> {
  const parsedId = z.uuid().safeParse(vanDayId);
  if (!parsedId.success) {
    throw new ApiClientError("Van day ID must be a valid UUID.", 422, "INVALID_REQUEST");
  }
  if (!z.uuid().safeParse(idempotencyKey).success) {
    throw new ApiClientError("Idempotency-Key must be a valid UUID.", 422, "INVALID_IDEMPOTENCY_KEY");
  }

  const parsedRequest = closeDayInputSchema.safeParse(request);
  if (!parsedRequest.success) {
    const issue = parsedRequest.error.issues[0];
    const code = issue?.path[0] === "expectedRevision"
      ? "INVALID_VERSION"
      : issue?.path[0] === "countedCashCents"
        ? "INVALID_AMOUNT"
        : issue?.path[0] === "counts"
          ? "INCOMPLETE_COUNTS"
          : "INVALID_REQUEST";
    throw new ApiClientError(
      issue?.message ?? "The closing request is invalid.",
      422,
      code,
    );
  }

  const result = await mutate(
    "POST",
    `/api/van-days/${encodeURIComponent(parsedId.data.toLowerCase())}/close`,
    request,
    idempotencyKey,
    closeDayResponseSchema,
    "The close request could not be confirmed. Check its operation receipt before retrying.",
    { ...options, expectedStatus: 201, uncertainOnAbort: true },
  );

  if (result.data.data.vanDay.id.toLowerCase() !== parsedId.data.toLowerCase()) {
    throw new ApiClientError(
      "The closing response belongs to a different van day. Check its operation receipt.",
      502,
      "INVALID_RESPONSE",
      true,
    );
  }

  return result;
}

export async function recoverVanDayClose(
  vanDayId: string,
  requestKey: string,
  fetcher: typeof fetch = fetch,
): Promise<CloseDayRecovery> {
  const parsedDayId = z.uuid().safeParse(vanDayId);
  const parsedKey = z.uuid().safeParse(requestKey);
  if (!parsedDayId.success || !parsedKey.success) {
    return {
      status: "unresolved",
      reason: "lookup_failed",
      error: new ApiClientError("Van day ID and operation key must be valid UUIDs.", 422, "INVALID_REQUEST", true),
    };
  }

  let receipt;
  try {
    receipt = await getOperationReceipt(requestKey, fetcher);
  } catch (error) {
    if (error instanceof ApiClientError) {
      if (error.status === 404 && error.code === "OPERATION_NOT_FOUND") {
        return { status: "unresolved", reason: "missing" };
      }
      if (error.status === 409 && error.code === "OPERATION_NOT_FINALIZED") {
        return { status: "unresolved", reason: "not_finalized" };
      }
      return {
        status: "unresolved",
        reason: "lookup_failed",
        error: new ApiClientError(error.message, error.status, error.code, true, error.retryable),
      };
    }
    return {
      status: "unresolved",
      reason: "lookup_failed",
      error: new ApiClientError("The close receipt could not be checked.", 0, "NETWORK_ERROR", true),
    };
  }

  const parsedResponse = closeDayResponseSchema.safeParse(receipt.data.originalResponse);
  if (
    receipt.data.requestKey.toLowerCase() !== parsedKey.data.toLowerCase() ||
    receipt.data.methodRoute !== CLOSE_DAY_METHOD_ROUTE ||
    receipt.data.originalStatus !== 201 ||
    !parsedResponse.success ||
    parsedResponse.data.data.vanDay.id.toLowerCase() !== parsedDayId.data.toLowerCase()
  ) {
    return {
      status: "unresolved",
      reason: "invalid_receipt",
      error: new ApiClientError(
        "The operation receipt does not confirm this van-day closing.",
        502,
        "INVALID_OPERATION_RECEIPT",
        true,
      ),
    };
  }

  return { status: "confirmed", response: parsedResponse.data };
}

export type { CustomerRecord, ProductRecord };
