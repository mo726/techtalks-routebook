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
export const PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE =
  "A request key is shared by multiple pending operations. Neither operation can be confirmed or retried until the recovery conflict is resolved.";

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
  | { status: "blocked"; reason: "unavailable" | "corrupt" }
  | {
      status: "blocked";
      reason: "conflict";
      operations: PendingSupervisorOperation[];
      requestKey: string;
    };

export type PendingSupervisorOperationPersist =
  | { status: "persisted" }
  | { status: "blocked"; reason: "unavailable" | "corrupt" | "conflict" };

export type PendingSupervisorOperationDiscovery =
  | { status: "empty" }
  | { status: "pending"; operations: PendingSupervisorOperation[] }
  | {
      status: "blocked";
      reason: "unavailable" | "corrupt" | "conflict";
      operations: PendingSupervisorOperation[];
      conflictingRequestKeys?: string[];
    };

export type PendingSupervisorOperationKeyCheck =
  | { status: "unique" }
  | { status: "blocked"; reason: "unavailable" | "corrupt" | "conflict" };

type ActorStorageScan =
  | { status: "available"; operations: PendingSupervisorOperation[]; conflictingRequestKeys: string[] }
  | { status: "blocked"; reason: "unavailable" | "corrupt"; operations: PendingSupervisorOperation[] };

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

function sameScope(
  left: PendingSupervisorOperation,
  right: PendingSupervisorOperation,
): boolean {
  return scopeKey(left.actorId, left.kind, left.resourceContext) ===
    scopeKey(right.actorId, right.kind, right.resourceContext);
}

function scanActorStorage(
  actorId: string,
  storage: Storage | null,
): ActorStorageScan {
  const operations: PendingSupervisorOperation[] = [];
  if (!z.uuid().safeParse(actorId).success || !storage) {
    return { status: "blocked", reason: "unavailable", operations };
  }

  const actorPrefix = `${STORAGE_PREFIX}:${actorId.toLowerCase()}:`;
  let length: number;
  try {
    // Probe reads even for empty stores so a denied getItem cannot masquerade as empty.
    storage.getItem("");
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
    if (key === null) return { status: "blocked", reason: "unavailable", operations };
    if (!key.startsWith(actorPrefix)) continue;

    let raw: string | null;
    try {
      raw = storage.getItem(key);
    } catch {
      blockedReason ??= "unavailable";
      continue;
    }
    if (raw === null) {
      blockedReason ??= "unavailable";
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
      scopeKey(operation.actorId, operation.kind, operation.resourceContext) !== key
    ) {
      blockedReason ??= "corrupt";
      continue;
    }
    operations.push(operation);
  }

  if (blockedReason) return { status: "blocked", reason: blockedReason, operations };

  const counts = new Map<string, number>();
  for (const operation of operations) {
    const key = operation.requestKey.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const conflictingRequestKeys = [...counts]
    .filter(([, count]) => count > 1)
    .map(([key]) => key)
    .sort();
  return { status: "available", operations, conflictingRequestKeys };
}

function conflictOperations(
  operations: PendingSupervisorOperation[],
  requestKey: string,
): PendingSupervisorOperation[] {
  return operations.filter((operation) => operation.requestKey.toLowerCase() === requestKey.toLowerCase());
}

/**
 * Check whether a pending key is unique across this actor's validated records.
 * An operation not yet written to storage is allowed when no record uses its key.
 */
export function checkPendingSupervisorOperationKey(
  operation: PendingSupervisorOperation,
  storage: Storage | null = getSessionStorage(),
): PendingSupervisorOperationKeyCheck {
  const parsed = parseOperation(operation);
  if (!parsed || !matchesScope(parsed, parsed.actorId, parsed.kind, parsed.resourceContext)) {
    return { status: "blocked", reason: "corrupt" };
  }
  if (!storage) return { status: "blocked", reason: "unavailable" };
  const scan = scanActorStorage(parsed.actorId, storage);
  if (scan.status === "blocked") return { status: "blocked", reason: scan.reason };
  try {
    const scopedRecord = scan.operations.find((item) => sameScope(item, parsed));
    if (scopedRecord && !jsonEquivalent(scopedRecord, parsed)) {
      return { status: "blocked", reason: "conflict" };
    }
    const current = storage.getItem(scopeKey(parsed.actorId, parsed.kind, parsed.resourceContext));
    if (current !== null) {
      let decoded: unknown;
      try {
        decoded = JSON.parse(current);
      } catch {
        return { status: "blocked", reason: "corrupt" };
      }
      const stored = parseOperation(decoded);
      if (!stored || !matchesScope(stored, parsed.actorId, parsed.kind, parsed.resourceContext)) {
        return { status: "blocked", reason: "corrupt" };
      }
      if (!jsonEquivalent(stored, parsed)) return { status: "blocked", reason: "conflict" };
    }
  } catch {
    return { status: "blocked", reason: "unavailable" };
  }
  const matches = conflictOperations(scan.operations, parsed.requestKey);
  if (matches.length > 1 || (matches.length === 1 && !jsonEquivalent(matches[0], parsed))) {
    return { status: "blocked", reason: "conflict" };
  }
  return { status: "unique" };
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
  const scan = scanActorStorage(actorId, storage);
  if (scan.status === "blocked") return { status: "blocked", reason: scan.reason, operations: scan.operations };
  const { operations, conflictingRequestKeys } = scan;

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

  if (conflictingRequestKeys.length > 0) {
    return { status: "blocked", reason: "conflict", operations, conflictingRequestKeys };
  }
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

  let current: string | null;
  try {
    current = storage.getItem(scopeKey(actorId, kind, context));
  } catch {
    return { status: "blocked", reason: "unavailable" };
  }

  const scan = scanActorStorage(actorId, storage);
  if (scan.status === "blocked") return { status: "blocked", reason: scan.reason };
  const operation = scan.operations.find((item) => matchesScope(item, actorId, kind, context));
  if (!operation) return current === null ? { status: "empty" } : { status: "blocked", reason: "corrupt" };
  if (scan.conflictingRequestKeys.includes(operation.requestKey.toLowerCase())) {
    return {
      status: "blocked",
      reason: "conflict",
      operations: conflictOperations(scan.operations, operation.requestKey),
      requestKey: operation.requestKey,
    };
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
  const scan = scanActorStorage(parsed.actorId, storage);
  if (scan.status === "blocked") return { status: "blocked", reason: scan.reason };
  if (scan.conflictingRequestKeys.includes(parsed.requestKey.toLowerCase())) {
    return { status: "blocked", reason: "conflict" };
  }
  const matchingKey = conflictOperations(scan.operations, parsed.requestKey);
  if (matchingKey.length > 0 && !jsonEquivalent(matchingKey[0], parsed)) {
    return { status: "blocked", reason: "conflict" };
  }
  const existingInScope = scan.operations.find((item) => sameScope(item, parsed));
  if (existingInScope && !jsonEquivalent(existingInScope, parsed)) {
    return { status: "blocked", reason: "conflict" };
  }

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

    if (matchingKey.length > 0) return { status: "persisted" };
    if (existingInScope) return { status: "persisted" };

    const serialized = JSON.stringify(parsed);
    storage.setItem(key, serialized);
    if (storage.getItem(key) !== serialized) return { status: "blocked", reason: "unavailable" };
    const verified = scanActorStorage(parsed.actorId, storage);
    if (verified.status === "blocked") return { status: "blocked", reason: verified.reason };
    if (
      verified.conflictingRequestKeys.includes(parsed.requestKey.toLowerCase()) ||
      !verified.operations.some((item) => sameScope(item, parsed) && jsonEquivalent(item, parsed))
    ) return { status: "blocked", reason: "conflict" };
    return { status: "persisted" };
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
  let current: string | null;
  try {
    current = storage.getItem(key);
  } catch {
    return false;
  }
  const scan = scanActorStorage(actorId, storage);
  if (scan.status !== "available") return false;
  if (scan.conflictingRequestKeys.includes(expectedRequestKey.toLowerCase())) return false;
  const matchingKey = conflictOperations(scan.operations, expectedRequestKey);
  const existingInScope = scan.operations.find((operation) =>
    scopeKey(operation.actorId, operation.kind, operation.resourceContext) === key);
  if (!existingInScope) return matchingKey.length === 0 && current === null;
  if (matchingKey.length !== 1 || matchingKey[0] !== existingInScope) return false;

  try {
    if (current === null) return false;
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
      !jsonEquivalent(existing, existingInScope) ||
      existing.requestKey.toLowerCase() !== expectedRequestKey.toLowerCase()
    ) return false;

    storage.removeItem(key);
    if (storage.getItem(key) !== null) return false;
    const verified = scanActorStorage(actorId, storage);
    return verified.status === "available" &&
      !verified.conflictingRequestKeys.includes(expectedRequestKey.toLowerCase()) &&
      conflictOperations(verified.operations, expectedRequestKey).length === 0;
  } catch {
    return false;
  }
}
