import { afterEach, describe, expect, it, vi } from "vitest";

import {
  checkPendingSupervisorOperationKey,
  clearPendingSupervisorOperation,
  discoverPendingSupervisorOperations,
  pendingSupervisorOperationSchema,
  persistPendingSupervisorOperation,
  readPendingSupervisorOperation,
  type PendingSupervisorOperation,
  type SupervisorOperationContext,
  type SupervisorOperationKind,
} from "./pending-supervisor-operation";

const actorId = "99999999-9999-4999-8999-999999999999";
const otherActorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const customerId = "11111111-1111-4111-8111-111111111111";
const otherCustomerId = "22222222-2222-4222-8222-222222222222";
const vanDayId = "33333333-3333-4333-8333-333333333333";
const otherVanDayId = "44444444-4444-4444-8444-444444444444";
const requestKey = "55555555-5555-4555-8555-555555555555";
const otherRequestKey = "66666666-6666-4666-8666-666666666666";
const thirdRequestKey = "77777777-7777-4777-8777-777777777777";
const fourthRequestKey = "88888888-8888-4888-8888-888888888888";
const fifthRequestKey = "99999999-9999-4999-8999-999999999998";
const sixthRequestKey = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab";
const seventhRequestKey = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc";
const eighthRequestKey = "cccccccc-cccc-4ccc-8ccc-cccccccccccd";
const ninthRequestKey = "dddddddd-dddd-4ddd-8ddd-ddddddddddd1";

const collection: SupervisorOperationContext = { type: "collection" };
const customerContext: SupervisorOperationContext = { type: "customer", customerId };
const vanDayContext: SupervisorOperationContext = { type: "van-day", vanDayId };

const operations: PendingSupervisorOperation[] = [
  {
    version: 1,
    actorId,
    kind: "customer-create",
    requestKey,
    method: "POST",
    route: "POST /api/customers",
    resourceContext: collection,
    requestPayload: { name: "Cedar Market", location: "Beirut" },
    state: "unresolved",
  },
  {
    version: 1,
    actorId,
    kind: "product-create",
    requestKey: otherRequestKey,
    method: "POST",
    route: "POST /api/products",
    resourceContext: collection,
    requestPayload: { name: "Water", unit: "bottle", priceCents: "125" },
    state: "unresolved",
  },
  {
    version: 1,
    actorId,
    kind: "opening-balance-verify",
    requestKey: thirdRequestKey,
    method: "POST",
    route: "POST /api/customers/{id}/opening-balance",
    resourceContext: customerContext,
    requestPayload: { amountCents: "3000", sourceReference: "Ledger 2026-01", verified: true },
    state: "unresolved",
  },
  {
    version: 1,
    actorId,
    kind: "van-day-create",
    requestKey: fourthRequestKey,
    method: "POST",
    route: "POST /api/van-days",
    resourceContext: collection,
    requestPayload: {
      vanCode: "VAN-04",
      businessDate: "2026-12-01",
      driverId: otherActorId,
    },
    state: "unresolved",
  },
  {
    version: 1,
    actorId,
    kind: "van-day-load-replace",
    requestKey: fifthRequestKey,
    method: "PUT",
    route: "PUT /api/van-days/:id/load",
    resourceContext: vanDayContext,
    requestPayload: {
      expectedRevision: 7,
      items: [{ productId: customerId, quantity: 100 }],
    },
    state: "unresolved",
  },
  {
    version: 1,
    actorId,
    kind: "visit-assign",
    requestKey: sixthRequestKey,
    method: "POST",
    route: "POST /api/van-days/:id/visits",
    resourceContext: vanDayContext,
    requestPayload: { customerId },
    state: "unresolved",
  },
  {
    version: 1,
    actorId,
    kind: "van-day-open",
    requestKey: seventhRequestKey,
    method: "POST",
    route: "POST /api/van-days/:id/open",
    resourceContext: vanDayContext,
    requestPayload: { expectedRevision: 8 },
    state: "unresolved",
  },
];

function operationFor<K extends SupervisorOperationKind>(
  kind: K,
): Extract<PendingSupervisorOperation, { kind: K }> {
  const operation = operations.find((candidate) => candidate.kind === kind);
  if (!operation) throw new Error("Missing operation fixture.");
  return operation as Extract<PendingSupervisorOperation, { kind: K }>;
}

function storageKeyFor(operation: PendingSupervisorOperation): string {
  const resourceId = operation.resourceContext.type === "customer"
    ? operation.resourceContext.customerId
    : operation.resourceContext.type === "van-day"
      ? operation.resourceContext.vanDayId
      : "collection";
  return `routebook:pending-supervisor-operation:v1:${operation.actorId.toLowerCase()}:${operation.kind}:${resourceId.toLowerCase()}`;
}

function throwingStorage(methods: Partial<Storage> = {}): Storage {
  const storage: Storage = {
    get length() { return 0; },
    clear: () => undefined,
    key: () => null,
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  };
  Object.defineProperties(storage, Object.getOwnPropertyDescriptors(methods));
  return storage;
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("pending supervisor operation session storage", () => {
  it("saves and restores every supported, contract-validated operation", () => {
    for (const operation of operations) {
      expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
      expect(readPendingSupervisorOperation(
        operation.actorId,
        operation.kind,
        operation.resourceContext,
      )).toEqual({ status: "pending", operation });
    }
  });

  it("uses the normalized backend receipt route identity for all seven operations", () => {
    expect(operations.map(({ kind, method, route }) => ({ kind, method, route }))).toEqual([
      { kind: "customer-create", method: "POST", route: "POST /api/customers" },
      { kind: "product-create", method: "POST", route: "POST /api/products" },
      {
        kind: "opening-balance-verify",
        method: "POST",
        route: "POST /api/customers/{id}/opening-balance",
      },
      { kind: "van-day-create", method: "POST", route: "POST /api/van-days" },
      { kind: "van-day-load-replace", method: "PUT", route: "PUT /api/van-days/:id/load" },
      { kind: "visit-assign", method: "POST", route: "POST /api/van-days/:id/visits" },
      { kind: "van-day-open", method: "POST", route: "POST /api/van-days/:id/open" },
    ]);
  });

  it("recovers through a fresh utility invocation with the exact key and request payload", () => {
    const operation = operationFor("van-day-load-replace");
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });

    const restored = readPendingSupervisorOperation(actorId, operation.kind, vanDayContext);
    expect(restored).toEqual({ status: "pending", operation });
    if (restored.status === "pending") {
      expect(restored.operation.requestKey).toBe(fifthRequestKey);
      expect(restored.operation.requestPayload).toEqual({
        expectedRevision: 7,
        items: [{ productId: customerId, quantity: 100 }],
      });
    }
  });

  it("isolates records by actor, operation kind, and customer or van-day context", () => {
    const operation = operationFor("opening-balance-verify");
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    expect(readPendingSupervisorOperation(otherActorId, operation.kind, customerContext)).toEqual({ status: "empty" });
    expect(readPendingSupervisorOperation(actorId, operation.kind, { type: "customer", customerId: otherCustomerId })).toEqual({ status: "empty" });
    expect(readPendingSupervisorOperation(actorId, "customer-create", collection)).toEqual({ status: "empty" });

    const dayOperation = operationFor("van-day-open");
    expect(persistPendingSupervisorOperation(dayOperation)).toEqual({ status: "persisted" });
    expect(readPendingSupervisorOperation(actorId, dayOperation.kind, { type: "van-day", vanDayId: otherVanDayId })).toEqual({ status: "empty" });
  });

  it("isolates opening-balance recovery by customer while using a normalized receipt route", () => {
    const operation = operationFor("opening-balance-verify");
    expect(operation.route).toBe("POST /api/customers/{id}/opening-balance");
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    expect(readPendingSupervisorOperation(actorId, operation.kind, customerContext)).toEqual({ status: "pending", operation });
    expect(readPendingSupervisorOperation(actorId, operation.kind, { type: "customer", customerId: otherCustomerId })).toEqual({ status: "empty" });
  });

  it("rejects a reused key across customer scopes without changing the original record", () => {
    const original = operationFor("opening-balance-verify");
    const duplicate = {
      ...original,
      resourceContext: { type: "customer" as const, customerId: otherCustomerId },
    };
    expect(persistPendingSupervisorOperation(original)).toEqual({ status: "persisted" });
    const before = window.sessionStorage.getItem(storageKeyFor(original));

    expect(persistPendingSupervisorOperation(duplicate)).toEqual({ status: "blocked", reason: "conflict" });
    expect(window.sessionStorage.getItem(storageKeyFor(original))).toBe(before);
    expect(window.sessionStorage.getItem(storageKeyFor(duplicate))).toBeNull();
    expect(checkPendingSupervisorOperationKey(original)).toEqual({ status: "unique" });

    window.sessionStorage.setItem(storageKeyFor(duplicate), JSON.stringify(duplicate));
    expect(readPendingSupervisorOperation(actorId, original.kind, customerContext)).toMatchObject({
      status: "blocked", reason: "conflict", requestKey: original.requestKey,
    });
    expect(readPendingSupervisorOperation(actorId, duplicate.kind, duplicate.resourceContext)).toMatchObject({
      status: "blocked", reason: "conflict", requestKey: duplicate.requestKey,
    });
    expect(checkPendingSupervisorOperationKey(original)).toEqual({ status: "blocked", reason: "conflict" });
  });

  it("rejects a reused key across different operation kinds", () => {
    const customer = operationFor("customer-create");
    const product = { ...operationFor("product-create"), requestKey: customer.requestKey };
    expect(persistPendingSupervisorOperation(customer)).toEqual({ status: "persisted" });
    expect(persistPendingSupervisorOperation(product)).toEqual({ status: "blocked", reason: "conflict" });
    expect(window.sessionStorage.getItem(storageKeyFor(product))).toBeNull();

    expect(discoverPendingSupervisorOperations(actorId)).toMatchObject({
      status: "pending",
      operations: [customer],
    });

    window.sessionStorage.setItem(storageKeyFor(product), JSON.stringify(product));
    expect(discoverPendingSupervisorOperations(actorId)).toEqual({
      status: "blocked",
      reason: "conflict",
      operations: [customer, product],
      conflictingRequestKeys: [customer.requestKey],
    });
  });

  it("keeps different actors isolated when their request keys are identical", () => {
    const operation = operationFor("customer-create");
    const otherActorOperation = { ...operation, actorId: otherActorId };
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    expect(persistPendingSupervisorOperation(otherActorOperation)).toEqual({ status: "persisted" });
    expect(discoverPendingSupervisorOperations(actorId)).toEqual({ status: "pending", operations: [operation] });
    expect(discoverPendingSupervisorOperations(otherActorId)).toEqual({ status: "pending", operations: [otherActorOperation] });
  });

  it("discovers all operation kinds across van days and includes day creation", () => {
    const create = operationFor("van-day-create");
    const load = operationFor("van-day-load-replace");
    const secondLoad: PendingSupervisorOperation = {
      ...load,
      requestKey: eighthRequestKey,
      resourceContext: { type: "van-day", vanDayId: otherVanDayId },
      requestPayload: {
        expectedRevision: 12,
        items: [{ productId: customerId, quantity: 4 }],
      },
    };
    const visit = operationFor("visit-assign");
    const secondDayVisit: PendingSupervisorOperation = {
      ...visit,
      requestKey: ninthRequestKey,
      resourceContext: { type: "van-day", vanDayId: otherVanDayId },
      requestPayload: { customerId: otherCustomerId },
    };
    const open = operationFor("van-day-open");
    const secondDayOpen: PendingSupervisorOperation = {
      ...open,
      requestKey: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1",
      resourceContext: { type: "van-day", vanDayId: otherVanDayId },
      requestPayload: { expectedRevision: 15 },
    };
    const customer = operationFor("customer-create");
    for (const operation of [create, load, secondLoad, visit, secondDayVisit, open, secondDayOpen, customer]) {
      expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    }

    const discovered = discoverPendingSupervisorOperations(actorId);
    expect(discovered.status).toBe("pending");
    if (discovered.status === "pending") {
      expect(discovered.operations).toHaveLength(8);
      expect(new Set(discovered.operations.map(({ requestKey: key }) => key))).toEqual(
        new Set([requestKey, fourthRequestKey, fifthRequestKey, sixthRequestKey, seventhRequestKey, eighthRequestKey, ninthRequestKey, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1"]),
      );
      expect(new Set(discovered.operations.map(({ kind }) => kind))).toEqual(
        new Set(["van-day-create", "van-day-load-replace", "visit-assign", "van-day-open", "customer-create"]),
      );
      expect(discovered.operations.filter(({ kind }) => kind === "van-day-load-replace")).toHaveLength(2);
      expect(discovered.operations.filter(({ kind }) => kind === "visit-assign")).toHaveLength(2);
      expect(discovered.operations.filter(({ kind }) => kind === "van-day-open")).toHaveLength(2);
    }
  });

  it("returns an empty discovery result when the actor has no pending operations", () => {
    expect(discoverPendingSupervisorOperations(actorId)).toEqual({ status: "empty" });
  });

  it("does not expose another actor's operation during discovery", () => {
    const operation = operationFor("customer-create");
    const otherActorOperation = { ...operation, actorId: otherActorId };
    expect(persistPendingSupervisorOperation(otherActorOperation)).toEqual({ status: "persisted" });
    expect(discoverPendingSupervisorOperations(actorId)).toEqual({ status: "empty" });
    expect(discoverPendingSupervisorOperations(otherActorId)).toEqual({
      status: "pending",
      operations: [otherActorOperation],
    });
  });

  it("blocks discovery on malformed actor records instead of skipping them", () => {
    const valid = operationFor("customer-create");
    expect(persistPendingSupervisorOperation(valid)).toEqual({ status: "persisted" });
    const malformed = operationFor("product-create");
    window.sessionStorage.setItem(storageKeyFor(malformed), "{broken-json");

    expect(discoverPendingSupervisorOperations(actorId)).toEqual({
      status: "blocked",
      reason: "corrupt",
      operations: [valid],
    });
  });

  it("blocks discovery when a stored operation is under the wrong actor scope key", () => {
    const operation = operationFor("van-day-open");
    const wrongKey = `routebook:pending-supervisor-operation:v1:${actorId}:van-day-open:${otherVanDayId}`;
    window.sessionStorage.setItem(wrongKey, JSON.stringify(operation));
    expect(discoverPendingSupervisorOperations(actorId)).toEqual({
      status: "blocked",
      reason: "corrupt",
      operations: [],
    });
  });

  it("handles storage enumeration and record-read failures without reporting empty", () => {
    const operation = operationFor("customer-create");
    expect(discoverPendingSupervisorOperations(actorId, throwingStorage({
      get length(): number { throw new Error("denied"); },
    }))).toEqual({ status: "blocked", reason: "unavailable", operations: [] });
    expect(discoverPendingSupervisorOperations(actorId, throwingStorage({
      length: 1,
      key: () => { throw new Error("denied"); },
    }))).toEqual({ status: "blocked", reason: "unavailable", operations: [] });

    const key = storageKeyFor(operation);
    expect(discoverPendingSupervisorOperations(actorId, throwingStorage({
      length: 1,
      key: () => key,
      getItem: () => { throw new Error("denied"); },
    }))).toEqual({ status: "blocked", reason: "unavailable", operations: [] });
  });

  it("blocks malformed JSON and malformed, unsupported, or mismatched records", () => {
    const operation = operationFor("customer-create");
    const key = storageKeyFor(operation);
    window.sessionStorage.setItem(key, "{not-json");
    expect(readPendingSupervisorOperation(actorId, operation.kind, collection)).toEqual({ status: "blocked", reason: "corrupt" });

    window.sessionStorage.setItem(key, JSON.stringify({ ...operation, requestPayload: { name: "", location: "Beirut" } }));
    expect(readPendingSupervisorOperation(actorId, operation.kind, collection)).toEqual({ status: "blocked", reason: "corrupt" });

    window.sessionStorage.setItem(key, JSON.stringify({ ...operation, version: 2 }));
    expect(readPendingSupervisorOperation(actorId, operation.kind, collection)).toEqual({ status: "blocked", reason: "corrupt" });

    window.sessionStorage.setItem(key, JSON.stringify({ ...operation, actorId: otherActorId }));
    expect(readPendingSupervisorOperation(actorId, operation.kind, collection)).toEqual({ status: "blocked", reason: "corrupt" });

    window.sessionStorage.setItem(key, JSON.stringify({
      ...operation,
      resourceContext: { type: "customer", customerId },
    }));
    expect(readPendingSupervisorOperation(actorId, operation.kind, collection)).toEqual({ status: "blocked", reason: "corrupt" });
  });

  it("rejects operation payloads that are invalid or not already normalized", () => {
    const load = operationFor("van-day-load-replace");
    expect(pendingSupervisorOperationSchema.safeParse({
      ...load,
      requestPayload: { expectedRevision: 0, items: [{ productId: customerId, quantity: 1.5 }] },
    }).success).toBe(false);
    expect(persistPendingSupervisorOperation({
      ...load,
      requestPayload: { expectedRevision: 0, items: [{ productId: customerId, quantity: 1.5 }] },
    } as unknown as PendingSupervisorOperation)).toEqual({ status: "blocked", reason: "corrupt" });

    const opening = operationFor("opening-balance-verify");
    expect(pendingSupervisorOperationSchema.safeParse({
      ...opening,
      requestPayload: { ...opening.requestPayload, amountCents: "03000" },
    }).success).toBe(false);
    expect(pendingSupervisorOperationSchema.safeParse({
      ...opening,
      route: `POST /api/customers/${otherCustomerId}/opening-balance`,
    }).success).toBe(false);
  });

  it("blocks unavailable storage and safely handles denied access", () => {
    const operation = operationFor("customer-create");
    const operationKey = storageKeyFor(operation);
    expect(readPendingSupervisorOperation(actorId, operation.kind, collection, null)).toEqual({ status: "blocked", reason: "unavailable" });
    expect(persistPendingSupervisorOperation(operation, null)).toEqual({ status: "blocked", reason: "unavailable" });
    expect(readPendingSupervisorOperation(actorId, operation.kind, collection, throwingStorage({
      length: 1,
      key: () => operationKey,
      getItem: () => { throw new Error("denied"); },
    }))).toEqual({ status: "blocked", reason: "unavailable" });
    expect(persistPendingSupervisorOperation(operation, throwingStorage({
      getItem: () => { throw new Error("denied"); },
    }))).toEqual({ status: "blocked", reason: "unavailable" });
  });

  it("blocks failed writes and read-back verification without treating the request as persisted", () => {
    const operation = operationFor("product-create");
    expect(persistPendingSupervisorOperation(operation, throwingStorage({
      setItem: () => { throw new Error("quota"); },
    }))).toEqual({ status: "blocked", reason: "unavailable" });

    expect(persistPendingSupervisorOperation(operation, throwingStorage({
      setItem: () => undefined,
      getItem: () => null,
    }))).toEqual({ status: "blocked", reason: "unavailable" });

    let readCount = 0;
    expect(persistPendingSupervisorOperation(operation, throwingStorage({
      setItem: () => undefined,
      getItem: (key) => {
        if (key !== storageKeyFor(operation)) return null;
        readCount += 1;
        return readCount === 1 ? null : JSON.stringify({ ...operation, requestKey: thirdRequestKey });
      },
    }))).toEqual({ status: "blocked", reason: "unavailable" });
  });

  it("does not overwrite a different unresolved operation in the same scope", () => {
    const operation = operationFor("customer-create");
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    expect(persistPendingSupervisorOperation({
      ...operation,
      requestKey: otherRequestKey,
      requestPayload: { name: "Another Market", location: "Tripoli" },
    })).toEqual({ status: "blocked", reason: "conflict" });
    expect(persistPendingSupervisorOperation({
      ...operation,
      requestPayload: { name: "Another Market", location: "Tripoli" },
    })).toEqual({ status: "blocked", reason: "conflict" });
    expect(readPendingSupervisorOperation(actorId, operation.kind, collection)).toEqual({ status: "pending", operation });
  });

  it("allows an identical same-scope operation to be persisted again", () => {
    const operation = operationFor("customer-create");
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    expect(window.sessionStorage.length).toBe(1);
  });

  it("clears only the operation with the matching key", () => {
    const operation = operationFor("visit-assign");
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    expect(clearPendingSupervisorOperation(actorId, operation.kind, vanDayContext, otherRequestKey)).toBe(false);
    expect(readPendingSupervisorOperation(actorId, operation.kind, vanDayContext)).toEqual({ status: "pending", operation });

    expect(clearPendingSupervisorOperation(actorId, operation.kind, vanDayContext, operation.requestKey)).toBe(true);
    expect(readPendingSupervisorOperation(actorId, operation.kind, vanDayContext)).toEqual({ status: "empty" });
  });

  it("leaves a record intact when removal fails", () => {
    const operation = operationFor("van-day-open");
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "persisted" });
    const failingRemoval = throwingStorage({
      get length() { return window.sessionStorage.length; },
      key: (index) => window.sessionStorage.key(index),
      getItem: (key) => window.sessionStorage.getItem(key),
      removeItem: () => { throw new Error("denied"); },
    });

    expect(clearPendingSupervisorOperation(actorId, operation.kind, vanDayContext, operation.requestKey, failingRemoval)).toBe(false);
    expect(readPendingSupervisorOperation(actorId, operation.kind, vanDayContext)).toEqual({ status: "pending", operation });
  });

  it("does not clear either record when a key is duplicated across scopes", () => {
    const original = operationFor("visit-assign");
    const duplicate: PendingSupervisorOperation = {
      ...original,
      resourceContext: { type: "van-day", vanDayId: otherVanDayId },
    };
    expect(persistPendingSupervisorOperation(original)).toEqual({ status: "persisted" });
    window.sessionStorage.setItem(storageKeyFor(duplicate), JSON.stringify(duplicate));

    expect(clearPendingSupervisorOperation(actorId, original.kind, original.resourceContext, original.requestKey)).toBe(false);
    expect(window.sessionStorage.getItem(storageKeyFor(original))).not.toBeNull();
    expect(window.sessionStorage.getItem(storageKeyFor(duplicate))).not.toBeNull();
  });

  it("reports unavailable storage during server-side execution", () => {
    vi.stubGlobal("window", undefined);
    const operation = operationFor("customer-create");
    expect(readPendingSupervisorOperation(actorId, operation.kind, collection)).toEqual({ status: "blocked", reason: "unavailable" });
    expect(persistPendingSupervisorOperation(operation)).toEqual({ status: "blocked", reason: "unavailable" });
  });
});
