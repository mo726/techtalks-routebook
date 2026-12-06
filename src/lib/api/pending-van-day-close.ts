import { z } from "zod";

import { closeDayInputSchema } from "@/lib/money";
import type { CloseDayPayload } from "./supervisor-van-days";

const STORAGE_PREFIX = "routebook:pending-van-day-close";

// sessionStorage survives reloads in this tab only. It is not shared with
// other tabs and may be cleared when the tab closes.

const closeRequestSchema = z.custom<CloseDayPayload>(
  (value) => closeDayInputSchema.safeParse(value).success,
  "The saved closing request is invalid.",
);

export const pendingVanDayCloseSchema = z.strictObject({
  version: z.literal(1),
  supervisorId: z.uuid(),
  vanDayId: z.uuid(),
  requestKey: z.uuid(),
  expectedRevision: z.number().int().positive().safe(),
  request: closeRequestSchema,
  state: z.literal("unresolved"),
}).superRefine((operation, context) => {
  const request = closeDayInputSchema.safeParse(operation.request);
  if (request.success && request.data.expectedRevision !== operation.expectedRevision) {
    context.addIssue({
      code: "custom",
      path: ["expectedRevision"],
      message: "The stored revision must match the original request.",
    });
  }
});

export type PendingVanDayClose = z.infer<typeof pendingVanDayCloseSchema>;

export type PendingVanDayCloseRead =
  | { status: "empty" }
  | { status: "pending"; operation: PendingVanDayClose }
  | { status: "blocked"; reason: "unavailable" | "corrupt" };

export type PendingVanDayClosePersist =
  | { status: "persisted" }
  | { status: "blocked"; reason: "unavailable" | "corrupt" | "conflict" };

function storageKey(supervisorId: string, vanDayId: string): string {
  return `${STORAGE_PREFIX}:${supervisorId.toLowerCase()}:${vanDayId.toLowerCase()}`;
}

function getSessionStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function parseMatchingOperation(
  value: unknown,
  supervisorId: string,
  vanDayId: string,
): PendingVanDayClose | null {
  const parsed = pendingVanDayCloseSchema.safeParse(value);
  if (!parsed.success ||
      parsed.data.supervisorId.toLowerCase() !== supervisorId.toLowerCase() ||
      parsed.data.vanDayId.toLowerCase() !== vanDayId.toLowerCase()) {
    return null;
  }
  return parsed.data;
}

function sameOperation(a: PendingVanDayClose, b: PendingVanDayClose): boolean {
  return a.version === b.version &&
    a.supervisorId.toLowerCase() === b.supervisorId.toLowerCase() &&
    a.vanDayId.toLowerCase() === b.vanDayId.toLowerCase() &&
    a.requestKey.toLowerCase() === b.requestKey.toLowerCase() &&
    a.expectedRevision === b.expectedRevision &&
    a.state === b.state &&
    JSON.stringify(a.request) === JSON.stringify(b.request);
}

export function readPendingVanDayClose(
  supervisorId: string,
  vanDayId: string,
  storage: Storage | null = getSessionStorage(),
): PendingVanDayCloseRead {
  if (!z.uuid().safeParse(supervisorId).success ||
      !z.uuid().safeParse(vanDayId).success ||
      !storage) {
    return { status: "blocked", reason: "unavailable" };
  }

  let raw: string | null;
  try {
    raw = storage.getItem(storageKey(supervisorId, vanDayId));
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

  const operation = parseMatchingOperation(decoded, supervisorId, vanDayId);
  return operation
    ? { status: "pending", operation }
    : { status: "blocked", reason: "corrupt" };
}

export function persistPendingVanDayClose(
  operation: PendingVanDayClose,
  storage: Storage | null = getSessionStorage(),
): PendingVanDayClosePersist {
  const parsed = pendingVanDayCloseSchema.safeParse(operation);
  if (!parsed.success) return { status: "blocked", reason: "corrupt" };
  if (!storage) return { status: "blocked", reason: "unavailable" };

  const key = storageKey(parsed.data.supervisorId, parsed.data.vanDayId);
  try {
    const current = storage.getItem(key);
    if (current !== null) {
      let decoded: unknown;
      try {
        decoded = JSON.parse(current);
      } catch {
        return { status: "blocked", reason: "corrupt" };
      }
      const existing = parseMatchingOperation(decoded, parsed.data.supervisorId, parsed.data.vanDayId);
      if (!existing) return { status: "blocked", reason: "corrupt" };
      if (!sameOperation(existing, parsed.data)) return { status: "blocked", reason: "conflict" };
      return { status: "persisted" };
    }

    const serialized = JSON.stringify(parsed.data);
    storage.setItem(key, serialized);
    return storage.getItem(key) === serialized
      ? { status: "persisted" }
      : { status: "blocked", reason: "unavailable" };
  } catch {
    return { status: "blocked", reason: "unavailable" };
  }
}

export function clearPendingVanDayClose(
  operation: PendingVanDayClose,
  storage: Storage | null = getSessionStorage(),
): boolean {
  const parsed = pendingVanDayCloseSchema.safeParse(operation);
  if (!parsed.success || !storage) return false;

  const key = storageKey(parsed.data.supervisorId, parsed.data.vanDayId);
  try {
    const current = storage.getItem(key);
    if (current === null) return true;
    const existing = parseMatchingOperation(JSON.parse(current), parsed.data.supervisorId, parsed.data.vanDayId);
    if (!existing || !sameOperation(existing, parsed.data)) return false;

    storage.removeItem(key);
    return storage.getItem(key) === null;
  } catch {
    return false;
  }
}
