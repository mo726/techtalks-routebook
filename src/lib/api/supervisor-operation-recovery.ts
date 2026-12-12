import { z } from "zod";

import {
  customerMutationResponseSchema,
  productMutationResponseSchema,
} from "@/lib/api/contracts/customer-product";
import { openingBalanceResponseSchema } from "@/lib/api/contracts/opening-balance";
import {
  ApiClientError,
  getOperationReceipt,
  type OperationReceiptResponse,
} from "@/lib/api/client";
import {
  checkPendingSupervisorOperationKey,
  pendingSupervisorOperationSchema,
  type PendingSupervisorOperation,
} from "@/lib/api/pending-supervisor-operation";

const vanDayCreateResponseSchema = z.strictObject({
  success: z.literal(true),
  data: z.strictObject({
    vanDay: z.strictObject({
      id: z.uuid(),
      vanCode: z.string(),
      businessDate: z.iso.date(),
      state: z.literal("PREPARING"),
      revision: z.number().int().positive().safe(),
      driver: z.strictObject({ id: z.uuid(), displayName: z.string() }),
    }),
  }),
});

const vanDayLoadResponseSchema = z.strictObject({
  success: z.literal(true),
  data: z.strictObject({
    vanDayId: z.uuid(),
    revision: z.number().int().positive().safe(),
    load: z.array(z.strictObject({ productId: z.uuid(), quantity: z.number().int().positive().safe() })),
  }),
});

const visitAssignmentResponseSchema = z.strictObject({
  success: z.literal(true),
  data: z.strictObject({
    visit: z.strictObject({
      id: z.uuid(),
      position: z.number().int().positive().safe(),
      customer: z.strictObject({ id: z.uuid(), name: z.string(), location: z.string() }),
    }),
    vanDayRevision: z.number().int().positive().safe(),
  }),
});

const vanDayOpenResponseSchema = z.strictObject({
  success: z.literal(true),
  data: z.strictObject({
    id: z.uuid(),
    state: z.literal("OPEN"),
    revision: z.number().int().positive().safe(),
  }),
});

type ConfirmationByKind = {
  "customer-create": z.infer<typeof customerMutationResponseSchema>;
  "product-create": z.infer<typeof productMutationResponseSchema>;
  "opening-balance-verify": z.infer<typeof openingBalanceResponseSchema>;
  "van-day-create": z.infer<typeof vanDayCreateResponseSchema>;
  "van-day-load-replace": z.infer<typeof vanDayLoadResponseSchema>;
  "visit-assign": z.infer<typeof visitAssignmentResponseSchema>;
  "van-day-open": z.infer<typeof vanDayOpenResponseSchema>;
};

export type SupervisorOperationReceiptRecovery =
  | {
      [K in keyof ConfirmationByKind]: {
        status: "confirmed";
        kind: K;
        response: ConfirmationByKind[K];
      };
    }[keyof ConfirmationByKind]
  | {
      status: "unresolved";
      reason:
        | "missing"
        | "not_finalized"
        | "lookup_failed"
        | "invalid_receipt"
        | "invalid_operation"
        | "operation_conflict"
        | "storage_corrupt"
        | "storage_unavailable";
      error?: ApiClientError;
    };

function jsonEquivalent(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) &&
      left.length === right.length && left.every((item, index) => jsonEquivalent(item, right[index]));
  }
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
    return false;
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).sort();
  const rightKeys = Object.keys(rightRecord).sort();
  return leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => key === rightKeys[index] && jsonEquivalent(leftRecord[key], rightRecord[key]));
}

function unresolved(
  reason: Extract<SupervisorOperationReceiptRecovery, { status: "unresolved" }>['reason'],
  error?: ApiClientError,
): SupervisorOperationReceiptRecovery {
  return { status: "unresolved", reason, ...(error ? { error } : {}) };
}

function lookupFailure(error: unknown): SupervisorOperationReceiptRecovery {
  if (!(error instanceof ApiClientError)) {
    return unresolved(
      "lookup_failed",
      new ApiClientError("The operation receipt could not be checked.", 0, "NETWORK_ERROR", true),
    );
  }

  if (error.status === 404 && error.code === "OPERATION_NOT_FOUND") {
    return unresolved("missing");
  }
  if (error.status === 409 && error.code === "OPERATION_NOT_FINALIZED") {
    return unresolved("not_finalized");
  }
  if (error.code === "INVALID_RESPONSE") {
    return unresolved(
      "invalid_receipt",
      new ApiClientError("The operation receipt response was invalid.", error.status, error.code, true),
    );
  }

  return unresolved(
    "lookup_failed",
    new ApiClientError(
      "The operation receipt could not be checked.",
      error.status,
      error.code,
      true,
      error.retryable,
    ),
  );
}

function exactResponse<TSchema extends z.ZodType>(
  schema: TSchema,
  value: unknown,
): z.infer<TSchema> | null {
  const parsed = schema.safeParse(value);
  return parsed.success && jsonEquivalent(parsed.data, value) ? parsed.data : null;
}

function validateOperationResponse(
  operation: PendingSupervisorOperation,
  receipt: OperationReceiptResponse,
): SupervisorOperationReceiptRecovery {
  if (
    receipt.data.requestKey.toLowerCase() !== operation.requestKey.toLowerCase() ||
    receipt.data.methodRoute !== operation.route
  ) return unresolved("invalid_receipt");

  const expectedStatus = operation.kind === "van-day-load-replace" || operation.kind === "van-day-open"
    ? 200
    : 201;
  if (receipt.data.originalStatus !== expectedStatus) return unresolved("invalid_receipt");

  switch (operation.kind) {
    case "customer-create": {
      const response = exactResponse(customerMutationResponseSchema, receipt.data.originalResponse);
      if (
        !response ||
        response.data.customer.name !== operation.requestPayload.name ||
        response.data.customer.location !== operation.requestPayload.location
      ) return unresolved("invalid_receipt");
      return { status: "confirmed", kind: operation.kind, response };
    }
    case "product-create": {
      const response = exactResponse(productMutationResponseSchema, receipt.data.originalResponse);
      if (
        !response ||
        response.data.product.name !== operation.requestPayload.name ||
        response.data.product.unit !== operation.requestPayload.unit ||
        response.data.product.priceCents !== operation.requestPayload.priceCents
      ) return unresolved("invalid_receipt");
      return { status: "confirmed", kind: operation.kind, response };
    }
    case "opening-balance-verify": {
      const response = exactResponse(openingBalanceResponseSchema, receipt.data.originalResponse);
      if (
        !response ||
        response.data.amountCents !== operation.requestPayload.amountCents ||
        response.data.sourceReference !== operation.requestPayload.sourceReference
      ) return unresolved("invalid_receipt");
      return { status: "confirmed", kind: operation.kind, response };
    }
    case "van-day-create": {
      const response = exactResponse(vanDayCreateResponseSchema, receipt.data.originalResponse);
      if (
        !response ||
        response.data.vanDay.vanCode !== operation.requestPayload.vanCode ||
        response.data.vanDay.businessDate !== operation.requestPayload.businessDate ||
        response.data.vanDay.driver.id.toLowerCase() !== operation.requestPayload.driverId.toLowerCase()
      ) return unresolved("invalid_receipt");
      return { status: "confirmed", kind: operation.kind, response };
    }
    case "van-day-load-replace": {
      const response = exactResponse(vanDayLoadResponseSchema, receipt.data.originalResponse);
      const expectedLoad = operation.requestPayload.items;
      if (
        !response ||
        response.data.vanDayId.toLowerCase() !== operation.resourceContext.vanDayId.toLowerCase() ||
        response.data.revision !== operation.requestPayload.expectedRevision + 1 ||
        !jsonEquivalent(response.data.load, expectedLoad)
      ) return unresolved("invalid_receipt");
      return { status: "confirmed", kind: operation.kind, response };
    }
    case "visit-assign": {
      const response = exactResponse(visitAssignmentResponseSchema, receipt.data.originalResponse);
      if (
        !response ||
        response.data.visit.customer.id.toLowerCase() !== operation.requestPayload.customerId.toLowerCase()
      ) return unresolved("invalid_receipt");
      return { status: "confirmed", kind: operation.kind, response };
    }
    case "van-day-open": {
      const response = exactResponse(vanDayOpenResponseSchema, receipt.data.originalResponse);
      if (
        !response ||
        response.data.id.toLowerCase() !== operation.resourceContext.vanDayId.toLowerCase() ||
        response.data.revision !== operation.requestPayload.expectedRevision + 1
      ) return unresolved("invalid_receipt");
      return { status: "confirmed", kind: operation.kind, response };
    }
  }
}

/** Check the actor-scoped receipt for a saved operation; this function never submits or retries a mutation. */
export async function recoverSupervisorOperationReceipt(
  pendingOperation: PendingSupervisorOperation,
  fetcher: typeof fetch = fetch,
): Promise<SupervisorOperationReceiptRecovery> {
  const parsedOperation = pendingSupervisorOperationSchema.safeParse(pendingOperation);
  if (!parsedOperation.success || !jsonEquivalent(parsedOperation.data.requestPayload, pendingOperation.requestPayload)) {
    return unresolved("invalid_operation");
  }

  const keyCheck = checkPendingSupervisorOperationKey(parsedOperation.data);
  if (keyCheck.status === "blocked") {
    return unresolved(
      keyCheck.reason === "conflict"
        ? "operation_conflict"
        : keyCheck.reason === "corrupt"
          ? "storage_corrupt"
          : "storage_unavailable",
    );
  }

  let receipt: OperationReceiptResponse;
  try {
    receipt = await getOperationReceipt(parsedOperation.data.requestKey, fetcher);
  } catch (error) {
    return lookupFailure(error);
  }

  return validateOperationResponse(parsedOperation.data, receipt);
}
