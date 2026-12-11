import { z } from "zod";

import {
  createCustomerSchema,
  createProductSchema,
} from "@/lib/api/contracts/customer-product";
import { verifyOpeningBalanceSchema } from "@/lib/api/contracts/opening-balance";
import {
  assignVanDayVisitRequestSchema,
  createVanDayRequestSchema,
  openVanDayRequestSchema,
  replaceVanDayLoadRequestSchema,
} from "@/lib/api/contracts/van-days";

const STORAGE_PREFIX = "routebook:pending-supervisor-operation:v1";

const collectionContextSchema = z.strictObject({ type: z.literal("collection") });
const customerContextSchema = z.strictObject({
  type: z.literal("customer"),
  customerId: z.uuid(),
});
const vanDayContextSchema = z.strictObject({
  type: z.literal("van-day"),
  vanDayId: z.uuid(),
});
const operationContextSchema = z.discriminatedUnion("type", [
  collectionContextSchema,
  customerContextSchema,
  vanDayContextSchema,
]);

const commonSchema = {
  version: z.literal(1),
  actorId: z.uuid(),
  requestKey: z.uuid(),
  state: z.literal("unresolved"),
};

const customerCreateSchema = z.strictObject({
  ...commonSchema,
  kind: z.literal("customer-create"),
  method: z.literal("POST"),
  route: z.literal("POST /api/customers"),
  resourceContext: collectionContextSchema,
  requestPayload: createCustomerSchema,
});

const productCreateSchema = z.strictObject({
  ...commonSchema,
  kind: z.literal("product-create"),
  method: z.literal("POST"),
  route: z.literal("POST /api/products"),
  resourceContext: collectionContextSchema,
  requestPayload: createProductSchema,
});

const openingBalanceSchema = z.strictObject({
  ...commonSchema,
  kind: z.literal("opening-balance-verify"),
  method: z.literal("POST"),
  route: z.literal("POST /api/customers/{id}/opening-balance"),
  resourceContext: customerContextSchema,
  requestPayload: verifyOpeningBalanceSchema,
});

const vanDayCreateSchema = z.strictObject({
  ...commonSchema,
  kind: z.literal("van-day-create"),
  method: z.literal("POST"),
  route: z.literal("POST /api/van-days"),
  resourceContext: collectionContextSchema,
  requestPayload: createVanDayRequestSchema,
});

const vanDayLoadSchema = z.strictObject({
  ...commonSchema,
  kind: z.literal("van-day-load-replace"),
  method: z.literal("PUT"),
  route: z.literal("PUT /api/van-days/:id/load"),
  resourceContext: vanDayContextSchema,
  requestPayload: replaceVanDayLoadRequestSchema,
});

const visitAssignmentSchema = z.strictObject({
  ...commonSchema,
  kind: z.literal("visit-assign"),
  method: z.literal("POST"),
  route: z.literal("POST /api/van-days/:id/visits"),
  resourceContext: vanDayContextSchema,
  requestPayload: assignVanDayVisitRequestSchema,
});

const vanDayOpenSchema = z.strictObject({
  ...commonSchema,
  kind: z.literal("van-day-open"),
  method: z.literal("POST"),
  route: z.literal("POST /api/van-days/:id/open"),
  resourceContext: vanDayContextSchema,
  requestPayload: openVanDayRequestSchema,
});

export const pendingSupervisorOperationSchema = z.discriminatedUnion("kind", [
  customerCreateSchema,
  productCreateSchema,
  openingBalanceSchema,
  vanDayCreateSchema,
  vanDayLoadSchema,
  visitAssignmentSchema,
  vanDayOpenSchema,
]);

export type PendingSupervisorOperation = z.infer<typeof pendingSupervisorOperationSchema>;
export type SupervisorOperationKind = PendingSupervisorOperation["kind"];
export type SupervisorOperationContext =
  | z.infer<typeof collectionContextSchema>
  | z.infer<typeof customerContextSchema>
  | z.infer<typeof vanDayContextSchema>;

export type PendingSupervisorOperationRead =
  | { status: "empty" }
  | { status: "pending"; operation: PendingSupervisorOperation }
  | { status: "blocked"; reason: "unavailable" | "corrupt" };

export type PendingSupervisorOperationPersist =
  | { status: "persisted" }
  | { status: "blocked"; reason: "unavailable" | "corrupt" | "conflict" };

export type PendingSupervisorOperationDiscovery =
  | { status: "empty" }
  | { status: "pending"; operations: PendingSupervisorOperation[] }
  | {
      status: "blocked";
      reason: "unavailable" | "corrupt";
      operations: PendingSupervisorOperation[];
    };

function getSessionStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function isContextForKind(
  kind: SupervisorOperationKind,
  context: SupervisorOperationContext,
): boolean {
  if (kind === "opening-balance-verify") return context.type === "customer";
  if (kind === "van-day-load-replace" || kind === "visit-assign" || kind === "van-day-open") {
    return context.type === "van-day";
  }
  return context.type === "collection";
}

function scopeKey(
  actorId: string,
  kind: SupervisorOperationKind,
  context: SupervisorOperationContext,
): string {
  const resourceId = context.type === "customer"
    ? context.customerId
    : context.type === "van-day"
      ? context.vanDayId
      : "collection";
  return `${STORAGE_PREFIX}:${actorId.toLowerCase()}:${kind}:${resourceId.toLowerCase()}`;
}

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

function parseOperation(value: unknown): PendingSupervisorOperation | null {
  const parsed = pendingSupervisorOperationSchema.safeParse(value);
  if (!parsed.success) return null;

  const payload = parsed.data.requestPayload;
  const rawPayload = (value as Record<string, unknown>).requestPayload;
  if (!jsonEquivalent(payload, rawPayload)) return null;
  return parsed.data;
}

function matchesScope(
  operation: PendingSupervisorOperation,
  actorId: string,
  kind: SupervisorOperationKind,
  context: SupervisorOperationContext,
): boolean {
  if (
    operation.actorId.toLowerCase() !== actorId.toLowerCase() ||
    operation.kind !== kind ||
    !isContextForKind(kind, context)
  ) return false;

  if (operation.resourceContext.type !== context.type) return false;
  if (context.type === "customer" && operation.resourceContext.type === "customer") {
    return operation.resourceContext.customerId.toLowerCase() === context.customerId.toLowerCase();
  }
  if (context.type === "van-day" && operation.resourceContext.type === "van-day") {
    return operation.resourceContext.vanDayId.toLowerCase() === context.vanDayId.toLowerCase();
  }
  return context.type === "collection" && operation.resourceContext.type === "collection";
}

function validateScope(
  actorId: string,
  kind: SupervisorOperationKind,
  context: SupervisorOperationContext,
): boolean {
  const parsedContext = operationContextSchema.safeParse(context);
  return z.uuid().safeParse(actorId).success &&
    z.enum([
      "customer-create",
      "product-create",
      "opening-balance-verify",
      "van-day-create",
      "van-day-load-replace",
      "visit-assign",
      "van-day-open",
    ]).safeParse(kind).success &&
    parsedContext.success &&
    isContextForKind(kind, parsedContext.data);
}

/**
 * Discover all saved supervisor operations for one authenticated actor.
 * Corrupt records under that actor's key prefix block a complete result; any
 * other validated records found are returned so callers can preserve them.
 */
export function discoverPendingSupervisorOperations(
  actorId: string,
  storage: Storage | null = getSessionStorage(),
): PendingSupervisorOperationDiscovery {
  const operations: PendingSupervisorOperation[] = [];
  if (!z.uuid().safeParse(actorId).success || !storage) {
    return { status: "blocked", reason: "unavailable", operations };
  }

  const actorPrefix = `${STORAGE_PREFIX}:${actorId.toLowerCase()}:`;
  let length: number;
  try {
    length = storage.length;
    if (!Number.isSafeInteger(length) || length < 0) {
      return { status: "blocked", reason: "unavailable", operations };
    }
  } catch {
    return { status: "blocked", reason: "unavailable", operations };
  }

  let blockedReason: "unavailable" | "corrupt" | null = null;
  for (let index = 0; index < length; index += 1) {
    let key: string | null;
    try {
      key = storage.key(index);
    } catch {
      return { status: "blocked", reason: "unavailable", operations };
    }
    if (key === null) {
      return { status: "blocked", reason: "unavailable", operations };
    }
    if (!key.startsWith(actorPrefix)) continue;

    let raw: string | null;
    try {
      raw = storage.getItem(key);
    } catch {
      blockedReason = "unavailable";
      continue;
    }
    if (raw === null) {
      blockedReason = "unavailable";
      continue;
    }

    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      blockedReason ??= "corrupt";
      continue;
    }

    const operation = parseOperation(decoded);
    if (
      !operation ||
      operation.actorId.toLowerCase() !== actorId.toLowerCase() ||
      !key.startsWith(actorPrefix) ||
      scopeKey(operation.actorId, operation.kind, operation.resourceContext) !== key
    ) {
      blockedReason ??= "corrupt";
      continue;
    }
    operations.push(operation);
  }

  operations.sort((left, right) => {
    const leftContext = left.resourceContext.type === "customer"
      ? left.resourceContext.customerId
      : left.resourceContext.type === "van-day"
        ? left.resourceContext.vanDayId
        : "collection";
    const rightContext = right.resourceContext.type === "customer"
      ? right.resourceContext.customerId
      : right.resourceContext.type === "van-day"
        ? right.resourceContext.vanDayId
        : "collection";
    return left.kind.localeCompare(right.kind) ||
      leftContext.localeCompare(rightContext) ||
      left.requestKey.localeCompare(right.requestKey);
  });

  if (blockedReason) return { status: "blocked", reason: blockedReason, operations };
  return operations.length > 0
    ? { status: "pending", operations }
    : { status: "empty" };
}

export function readPendingSupervisorOperation(
  actorId: string,
  kind: SupervisorOperationKind,
  context: SupervisorOperationContext,
  storage: Storage | null = getSessionStorage(),
): PendingSupervisorOperationRead {
  if (!validateScope(actorId, kind, context) || !storage) {
    return { status: "blocked", reason: "unavailable" };
  }

  let raw: string | null;
  try {
    raw = storage.getItem(scopeKey(actorId, kind, context));
  } catch {
    return { status: "blocked", reason: "unavailable" };
  }
  if (raw === null) return { status: "empty" };

  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return { status: "blocked", reason: "corrupt" };
  }

  const operation = parseOperation(decoded);
  if (!operation || !matchesScope(operation, actorId, kind, context)) {
    return { status: "blocked", reason: "corrupt" };
  }
  return { status: "pending", operation };
}

export function persistPendingSupervisorOperation(
  operation: PendingSupervisorOperation,
  storage: Storage | null = getSessionStorage(),
): PendingSupervisorOperationPersist {
  const parsed = parseOperation(operation);
  if (!parsed || !matchesScope(parsed, parsed.actorId, parsed.kind, parsed.resourceContext)) {
    return { status: "blocked", reason: "corrupt" };
  }
  if (!storage) return { status: "blocked", reason: "unavailable" };

  const key = scopeKey(parsed.actorId, parsed.kind, parsed.resourceContext);
  try {
    const current = storage.getItem(key);
    if (current !== null) {
      let decoded: unknown;
      try {
        decoded = JSON.parse(current);
      } catch {
        return { status: "blocked", reason: "corrupt" };
      }
      const existing = parseOperation(decoded);
      if (!existing || !matchesScope(existing, parsed.actorId, parsed.kind, parsed.resourceContext)) {
        return { status: "blocked", reason: "corrupt" };
      }
      return existing.requestKey.toLowerCase() === parsed.requestKey.toLowerCase() &&
        jsonEquivalent(existing, parsed)
        ? { status: "persisted" }
        : { status: "blocked", reason: "conflict" };
    }

    const serialized = JSON.stringify(parsed);
    storage.setItem(key, serialized);
    return storage.getItem(key) === serialized
      ? { status: "persisted" }
      : { status: "blocked", reason: "unavailable" };
  } catch {
    return { status: "blocked", reason: "unavailable" };
  }
}

export function clearPendingSupervisorOperation(
  actorId: string,
  kind: SupervisorOperationKind,
  context: SupervisorOperationContext,
  expectedRequestKey: string,
  storage: Storage | null = getSessionStorage(),
): boolean {
  if (!validateScope(actorId, kind, context) || !z.uuid().safeParse(expectedRequestKey).success || !storage) {
    return false;
  }

  const key = scopeKey(actorId, kind, context);
  try {
    const current = storage.getItem(key);
    if (current === null) return true;
    let decoded: unknown;
    try {
      decoded = JSON.parse(current);
    } catch {
      return false;
    }
    const existing = parseOperation(decoded);
    if (
      !existing ||
      !matchesScope(existing, actorId, kind, context) ||
      existing.requestKey.toLowerCase() !== expectedRequestKey.toLowerCase()
    ) return false;

    storage.removeItem(key);
    return storage.getItem(key) === null;
  } catch {
    return false;
  }
}
