
import { z } from "zod";

import {
  driverVisitsResponseSchema,
  type DriverVisitsResponse,
} from "./contracts/driver-visits";

import {
  driverStockResponseSchema,
  type DriverStockResponse,
} from "./contracts/driver-stock";
import {
  invoiceDetailsResponseSchema,
  type InvoiceDetailsResponse,
} from "./contracts/invoice-details";
import {
  invoiceCorrectionResponseSchema,
  type InvoiceCorrectionResponse,
} from "./contracts/invoice-correction";
import {
  customerAccountResponseSchema,
  type CustomerAccountResponse,
} from "./contracts/customer-account";
import { correctInvoiceInputSchema } from "@/lib/money";

type ApiErrorPayload = {
  error?: {
    code?: unknown;
    message?: unknown;
    retryable?: unknown;
  };
};

const saleResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    invoice: z.object({
      id: z.string().uuid(),
      number: z.string().regex(/^\d+$/),
    }),
    sale: z.object({
      productId: z.string().uuid(),
      quantity: z.number().int().positive(),
      unitPriceCents: z.number().int().positive(),
      totalCents: z.number().int().positive(),
    }),
  }),
});

export type CreateDriverSaleInput = {
  visitId: string;
  productId: string;
  quantity: number;
  requestKey: string;
};

export type PaymentResponse = {
  success: true;
  data: {
    paymentId: string;
    amountCents: string;
    invoiceVersion: number;
    totalPaidCents: string;
    balanceCents: string;
  };
};

export type OperationReceiptResponse = {
  success: true;
  data: {
    requestKey: string;
    methodRoute: string;
    originalStatus: number;
    originalResponse: unknown;
    createdAt: string;
  };
};

export type InvoiceCorrectionInput = z.input<typeof correctInvoiceInputSchema>;

export type InvoiceCorrectionRecovery =
  | { status: "confirmed"; response: InvoiceCorrectionResponse }
  | {
      status: "unresolved";
      reason: "missing" | "not_finalized" | "lookup_failed" | "invalid_receipt";
      error?: ApiClientError;
    };

export class ApiClientError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly uncertain = false,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

function isApiErrorPayload(value: unknown): value is ApiErrorPayload {
  return typeof value === "object" && value !== null && "error" in value;
}

async function readJson(
  response: Response,
  uncertain = false,
): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new ApiClientError(
      "The server returned an invalid response.",
      response.status,
      "INVALID_RESPONSE",
      uncertain,
    );
  }
}

function getApiError(
  payload: unknown,
  status: number,
  fallbackMessage: string,
  uncertainOnServerError = false,
): ApiClientError {
  const error = isApiErrorPayload(payload) ? payload.error : undefined;
  const retryable = typeof error?.retryable === "boolean"
    ? error.retryable
    : false;

  return new ApiClientError(
    typeof error?.message === "string"
      ? error.message
      : fallbackMessage,
    status,
    typeof error?.code === "string" ? error.code : "REQUEST_FAILED",
    uncertainOnServerError && (status >= 500 || retryable),
    retryable,
  );
}

export async function getDriverVisits(
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<DriverVisitsResponse> {
  let response: Response;

  try {
    response = await fetcher("/api/driver/visits", {
      method: "GET",
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw error;
    }

    throw new ApiClientError(
      "The visits service could not be reached.",
      0,
      "NETWORK_ERROR",
    );
  }

  const payload = await readJson(response);

  if (!response.ok) {
    throw getApiError(
      payload,
      response.status,
      "Assigned visits could not be loaded.",
    );
  }

  const parsed = driverVisitsResponseSchema.safeParse(payload);

  if (!parsed.success) {
    throw new ApiClientError(
      "The visits service returned an invalid response.",
      502,
      "INVALID_RESPONSE",
    );
  }

  return parsed.data;
}

export async function getCustomerAccount(
  customerId: string,
  options: {
    invoiceCursor?: string | null;
    paymentCursor?: string | null;
    signal?: AbortSignal;
  } = {},
  fetcher: typeof fetch = fetch,
): Promise<CustomerAccountResponse> {
  const query = new URLSearchParams();
  if (options.invoiceCursor) query.set("invoiceCursor", options.invoiceCursor);
  if (options.paymentCursor) query.set("paymentCursor", options.paymentCursor);
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  let response: Response;

  try {
    response = await fetcher(
      `/api/customers/${encodeURIComponent(customerId)}/account${suffix}`,
      {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: options.signal,
      },
    );
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw error;
    }

    throw new ApiClientError(
      "The customer account service could not be reached.",
      0,
      "NETWORK_ERROR",
    );
  }

  const payload = await readJson(response);
  if (!response.ok) {
    throw getApiError(
      payload,
      response.status,
      "The customer account could not be loaded.",
    );
  }

  const parsed = customerAccountResponseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiClientError(
      "The customer account service returned an invalid response.",
      502,
      "INVALID_RESPONSE",
    );
  }

  return parsed.data;
}

export async function getDriverStock(
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<DriverStockResponse> {
  let response: Response;

  try {
    response = await fetcher("/api/driver/stock", {
      method: "GET",
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw error;
    }

    throw new ApiClientError(
      "The stock service could not be reached.",
      0,
      "NETWORK_ERROR",
    );
  }

  const payload = await readJson(response);

  if (!response.ok) {
    throw getApiError(
      payload,
      response.status,
      "Van stock could not be loaded.",
    );
  }

  const parsed = driverStockResponseSchema.safeParse(payload);

  if (!parsed.success) {
    throw new ApiClientError(
      "The stock service returned an invalid response.",
      502,
      "INVALID_RESPONSE",
    );
  }

  return parsed.data;
}

export async function createDriverSale(
  input: CreateDriverSaleInput,
  fetcher: typeof fetch = fetch,
) {
  let csrfResponse: Response;

  try {
    csrfResponse = await fetcher("/api/csrf", {
      method: "GET",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
  } catch {
    throw new ApiClientError(
      "Could not obtain the security token.",
      0,
      "CSRF_NETWORK_ERROR",
    );
  }

  const csrfPayload = await readJson(csrfResponse);

  if (!csrfResponse.ok) {
    throw getApiError(
      csrfPayload,
      csrfResponse.status,
      "Could not obtain the security token.",
    );
  }

  const csrfToken =
    typeof csrfPayload === "object" &&
    csrfPayload !== null &&
    "token" in csrfPayload &&
    typeof csrfPayload.token === "string"
      ? csrfPayload.token
      : null;

  if (!csrfToken) {
    throw new ApiClientError(
      "The security token was missing.",
      502,
      "CSRF_TOKEN_MISSING",
    );
  }

  let response: Response;

  try {
    response = await fetcher("/api/driver/sales", {
      method: "POST",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
        "Idempotency-Key": input.requestKey,
      },
      body: JSON.stringify({
        visitId: input.visitId,
        productId: input.productId,
        quantity: input.quantity,
      }),
    });
  } catch {
    throw new ApiClientError(
      "The sale service could not be reached.",
      0,
      "NETWORK_ERROR",
    );
  }

  const payload = await readJson(response);

  if (!response.ok) {
    throw getApiError(
      payload,
      response.status,
      "The sale could not be created.",
    );
  }

  const parsed = saleResponseSchema.safeParse(payload);

  if (!parsed.success) {
    throw new ApiClientError(
      "The sale service returned an invalid response.",
      502,
      "INVALID_RESPONSE",
    );
  }

  return parsed.data;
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
    throw new ApiClientError(
      "The security token service could not be reached.",
      0,
      "NETWORK_ERROR",
    );
  }

  const payload = await readJson(response);

  if (!response.ok) {
    throw getApiError(payload, response.status, "Could not obtain the security token.");
  }

  if (
    typeof payload !== "object" ||
    payload === null ||
    !("token" in payload) ||
    typeof payload.token !== "string"
  ) {
    throw new ApiClientError(
      "The security token response is invalid.",
      502,
      "INVALID_RESPONSE",
    );
  }

  return payload.token;
}

export async function recordPayment(
  invoiceId: string,
  amountCents: number,
  expectedInvoiceVersion: number,
  requestKey: string,
  fetcher: typeof fetch = fetch,
): Promise<PaymentResponse> {
  const csrfToken = await getCsrfToken(fetcher);
  let response: Response;

  try {
    response = await fetcher(
      `/api/invoices/${encodeURIComponent(invoiceId)}/payments`,
      {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": requestKey,
          "X-CSRF-Token": csrfToken,
        },
        body: JSON.stringify({
          amountCents: String(amountCents),
          expectedInvoiceVersion,
        }),
      },
    );
  } catch {
    throw new ApiClientError(
      "Payment confirmation could not be received.",
      0,
      "NETWORK_ERROR",
    );
  }

  const payload = await readJson(response);

  if (!response.ok) {
    throw getApiError(payload, response.status, "The payment could not be recorded.");
  }

  const parsed = z
    .object({
      success: z.literal(true),
      data: z.object({
        paymentId: z.string().uuid(),
        amountCents: z.string().regex(/^\d+$/),
        invoiceVersion: z.number().int().positive(),
        totalPaidCents: z.string().regex(/^\d+$/),
        balanceCents: z.string().regex(/^\d+$/),
      }),
    })
    .safeParse(payload);

  if (!parsed.success) {
    throw new ApiClientError(
      "The payment service returned an invalid response.",
      502,
      "INVALID_RESPONSE",
    );
  }

  return parsed.data;
}

export async function getOperationReceipt(
  requestKey: string,
  fetcher: typeof fetch = fetch,
): Promise<OperationReceiptResponse> {
  let response: Response;

  try {
    response = await fetcher(
      `/api/operations/${encodeURIComponent(requestKey)}`,
      {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      },
    );
  } catch {
    throw new ApiClientError(
      "The operation status could not be checked.",
      0,
      "NETWORK_ERROR",
    );
  }

  const payload = await readJson(response);

  if (!response.ok) {
    throw getApiError(payload, response.status, "The operation status could not be checked.");
  }

  const parsed = z
    .object({
      success: z.literal(true),
      data: z.object({
        requestKey: z.string().uuid(),
        methodRoute: z.string(),
        originalStatus: z.number().int(),
        originalResponse: z.unknown(),
        createdAt: z.string(),
      }),
    })
    .safeParse(payload);

  if (!parsed.success) {
    throw new ApiClientError(
      "The operation receipt is invalid.",
      502,
      "INVALID_RESPONSE",
    );
  }

  return parsed.data;
}

const INVOICE_CORRECTION_METHOD_ROUTE =
  "POST /api/invoices/{id}/corrections";

/** Submit one correction using the caller's key; retries must reuse its input and key. */
export async function correctInvoice(
  invoiceId: string,
  input: InvoiceCorrectionInput,
  requestKey: string,
  fetcher: typeof fetch = fetch,
): Promise<InvoiceCorrectionResponse> {
  if (!z.string().uuid().safeParse(requestKey).success) {
    throw new ApiClientError(
      "A valid idempotency key is required.",
      422,
      "INVALID_IDEMPOTENCY_KEY",
    );
  }

  if (!correctInvoiceInputSchema.safeParse(input).success) {
    throw new ApiClientError(
      "The correction details are invalid.",
      422,
      "INVALID_REQUEST",
    );
  }

  const requestBody = JSON.stringify({
    lineId: input.lineId,
    newQuantity: input.newQuantity,
    expectedInvoiceVersion: input.expectedInvoiceVersion,
    reason: input.reason,
  });
  const csrfToken = await getCsrfToken(fetcher);

  let response: Response;
  try {
    response = await fetcher(
      `/api/invoices/${encodeURIComponent(invoiceId)}/corrections`,
      {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": requestKey,
          "X-CSRF-Token": csrfToken,
        },
        body: requestBody,
      },
    );
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    const code = name === "TimeoutError"
      ? "TIMEOUT"
      : name === "AbortError"
        ? "REQUEST_ABORTED"
        : "NETWORK_ERROR";
    const message = name === "TimeoutError"
      ? "Correction confirmation timed out. Check its operation receipt before retrying."
      : "Correction confirmation could not be received. Check its operation receipt before retrying.";
    throw new ApiClientError(message, 0, code, true);
  }

  const payload = await readJson(response, true);

  if (!response.ok) {
    throw getApiError(
      payload,
      response.status,
      "The invoice correction was rejected.",
      true,
    );
  }

  const parsed = invoiceCorrectionResponseSchema.safeParse(payload);
  if (response.status !== 200 || !parsed.success) {
    throw new ApiClientError(
      "The correction response was invalid. Check its operation receipt before retrying.",
      502,
      "INVALID_RESPONSE",
      true,
    );
  }

  return parsed.data;
}

/**
 * Resolve a possibly committed correction. A missing or unfinished receipt is
 * unresolved; it never means the mutation failed.
 */
export async function recoverInvoiceCorrection(
  invoiceId: string,
  requestKey: string,
  fetcher: typeof fetch = fetch,
): Promise<InvoiceCorrectionRecovery> {
  if (!z.string().uuid().safeParse(invoiceId).success ||
      !z.string().uuid().safeParse(requestKey).success) {
    return {
      status: "unresolved",
      reason: "invalid_receipt",
      error: new ApiClientError(
        "The correction receipt identity is invalid.",
        422,
        "INVALID_OPERATION_RECEIPT",
        true,
      ),
    };
  }

  let receipt: OperationReceiptResponse;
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
      error: new ApiClientError(
        "The correction receipt could not be checked.",
        0,
        "NETWORK_ERROR",
        true,
      ),
    };
  }

  const receiptBody = receipt.data.originalResponse;
  const parsedResponse = invoiceCorrectionResponseSchema.safeParse(receiptBody);
  if (
    receipt.data.requestKey !== requestKey ||
    receipt.data.methodRoute !== INVOICE_CORRECTION_METHOD_ROUTE ||
    receipt.data.originalStatus !== 200 ||
    !parsedResponse.success
  ) {
    return {
      status: "unresolved",
      reason: "invalid_receipt",
      error: new ApiClientError(
        "The operation receipt does not confirm this invoice correction.",
        502,
        "INVALID_OPERATION_RECEIPT",
        true,
      ),
    };
  }

  try {
    const invoice = await getInvoiceDetails(invoiceId, undefined, fetcher);
    const correctionExists = invoice.data.invoice.id === invoiceId.toLowerCase() &&
      invoice.data.invoice.version >= parsedResponse.data.data.invoiceVersion &&
      invoice.data.corrections.some(
        (correction) => correction.id === parsedResponse.data.data.correctionId,
      );
    if (!correctionExists) {
      return {
        status: "unresolved",
        reason: "invalid_receipt",
        error: new ApiClientError(
          "The receipt's correction was not found on this invoice.",
          502,
          "INVALID_OPERATION_RECEIPT",
          true,
        ),
      };
    }
  } catch (error) {
    return {
      status: "unresolved",
      reason: "lookup_failed",
      error: error instanceof ApiClientError
        ? new ApiClientError(error.message, error.status, error.code, true, error.retryable)
        : new ApiClientError("The invoice correction could not be verified.", 0, "NETWORK_ERROR", true),
    };
  }

  return { status: "confirmed", response: parsedResponse.data };
}


export async function getInvoiceDetails(
  invoiceId: string,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<InvoiceDetailsResponse> {
  let response: Response;

  try {
    response = await fetcher(
      `/api/invoices/${encodeURIComponent(invoiceId)}`,
      {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        signal,
      },
    );
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw error;
    }

    throw new ApiClientError(
      "The invoice details service could not be reached.",
      0,
      "NETWORK_ERROR",
    );
  }

  const payload = await readJson(response);

  if (!response.ok) {
    throw getApiError(
      payload,
      response.status,
      "Invoice details could not be loaded.",
    );
  }

  const parsed = invoiceDetailsResponseSchema.safeParse(payload);

  if (!parsed.success) {
    throw new ApiClientError(
      "The invoice service returned an invalid response.",
      502,
      "INVALID_RESPONSE",
    );
  }

  return parsed.data;
}
