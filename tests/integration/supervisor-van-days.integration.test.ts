import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffRole } from "@/lib/auth/authorization";
import { createCsrfToken } from "@/lib/security/csrf";
import {
  cleanupIntegrationFixtures,
  createIntegrationFixtures,
  getAdminPool,
  registerIntegrationFixtureCleanup,
  type IntegrationFixtures,
} from "./database";
import { getIntegrationActor, setIntegrationActor } from "./auth-context";

vi.mock("@/lib/db/pool", async () => {
  const database = await import("./database");
  return { getPool: database.getRuntimePool };
});

vi.mock("@/lib/auth/require-staff", async () => {
  const { NextResponse: MockNextResponse } = await import("next/server");
  const { resolveStaffAccess } = await import("@/lib/auth/authorization");
  const { getIntegrationActor: getActor } = await import("./auth-context");
  return {
    requireStaff: vi.fn(async (allowedRoles: readonly StaffRole[]) => {
      const access = resolveStaffAccess(getActor(), allowedRoles);
      return access.ok ? access : {
        ok: false as const,
        response: MockNextResponse.json({ error: { code: access.code } }, { status: access.status }),
      };
    }),
  };
});

import { POST as createVanDay, GET as listVanDays } from "@/app/api/van-days/route";
import { PUT as replaceLoad } from "@/app/api/van-days/[id]/load/route";
import { POST as assignVisit } from "@/app/api/van-days/[id]/visits/route";
import { GET as getVisits } from "@/app/api/van-days/[id]/visits/route";
import { POST as openVanDay } from "@/app/api/van-days/[id]/open/route";
import { GET as getDriverVisits } from "@/app/api/driver/visits/route";
import { GET as getDriverStock } from "@/app/api/driver/stock/route";
import { GET as getVanDayStock } from "@/app/api/van-days/[id]/stock/route";

const csrfSecret = "routebook-local-postgres-integration-csrf-secret";
const fixtureSuffix = randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();
const inactiveDriverId = randomUUID();
const inactiveCustomerId = randomUUID();
const activeProductId = randomUUID();
const inactiveProductId = randomUUID();
const createdDayIds = new Set<string>();
const createdDayCodes = new Set<string>();
const extraStaffIds = new Set<string>([inactiveDriverId]);
let fixtures: IntegrationFixtures;
let currentDriver: { id: string; displayName: string; role: "DRIVER"; active: true };

function writeRequest(url: string, method: "POST" | "PUT", body: unknown, key = randomUUID()) {
  const actor = getIntegrationActor();
  const nonce = randomBytes(32).toString("hex");
  return new NextRequest(url, {
    method,
    headers: {
      "content-type": "application/json",
      "idempotency-key": key,
      origin: "http://localhost:3000",
      cookie: `routebook-csrf=${nonce}`,
      "x-csrf-token": createCsrfToken(actor.id, nonce, csrfSecret),
    },
    body: JSON.stringify(body),
  });
}

function routeRequest(url: string) {
  return new NextRequest(url);
}

async function readBody<T>(response: Response) {
  return await response.json() as T;
}

function sanitizeDiagnostic(value: unknown) {
  if (typeof value !== "string") return "none";
  return value
    .slice(0, 160)
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted connection]")
    .replace(/\b(password|passwd|token|secret|authorization)\s*[:=]\s*\S+/gi, "$1=[redacted]")
    .replace(/\b(?:bearer)\s+\S+/gi, "Bearer [redacted]");
}

async function expectStatus(response: Response, expected: number, context: string) {
  let code = "none";
  let message = "none";
  try {
    const payload: unknown = await response.clone().json();
    if (typeof payload === "object" && payload !== null && "error" in payload) {
      const error = payload.error;
      if (typeof error === "object" && error !== null) {
        if ("code" in error && typeof error.code === "string") {
          code = /^[A-Z0-9_]{1,80}$/.test(error.code) ? error.code : "[redacted]";
        }
        if ("message" in error) message = sanitizeDiagnostic(error.message);
      }
    }
  } catch {
    // Keep diagnostics bounded and safe when a response is not JSON.
  }
  expect(
    response.status,
    `${context}: expected HTTP ${expected}, received HTTP ${response.status}; error.code=${code}; error.message=${message}`,
  ).toBe(expected);
}

type DayResponse = {
  success: true;
  data: { vanDay: { id: string; vanCode: string; businessDate: string; state: "PREPARING"; revision: number; driver: { id: string; displayName: string } } };
};
type ErrorResponse = { error: { code: string } };

function newDayBody(vanCode: string, driverId = currentDriver.id) {
  return { vanCode, businessDate: "2026-06-15", driverId };
}

async function createActiveDriver(label: string) {
  const id = randomUUID();
  const displayName = `${fixtures.prefix} ${label} Driver`;
  // Track the id before writing so cleanup remains safe if fixture setup fails partway.
  extraStaffIds.add(id);
  const admin = await getAdminPool().connect();
  try {
    await admin.query("BEGIN");
    await admin.query("INSERT INTO auth.users (id) VALUES ($1)", [id]);
    await admin.query(
      `INSERT INTO routebook.staff_profiles (id, display_name, role, active)
       VALUES ($1, $2, 'DRIVER', true)`,
      [id, displayName],
    );
    await admin.query("COMMIT");
  } catch (error) {
    await admin.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    admin.release();
  }
  return { id, displayName, role: "DRIVER" as const, active: true as const };
}

async function createPreparingDay(label: string) {
  const response = await createDay(newDayBody(`P21-${label}-${fixtureSuffix}`));
  await expectStatus(response, 201, `create ${label} van day`);
  const created = (await readBody<DayResponse>(response)).data.vanDay;
  expect(created.id).toMatch(/^[0-9a-f-]{36}$/i);
  expect(created.state).toBe("PREPARING");
  expect(created.revision).toBe(1);
  return created.id;
}

async function createDay(body: ReturnType<typeof newDayBody>, key = randomUUID()) {
  createdDayCodes.add(body.vanCode);
  const response = await createVanDay(writeRequest("http://localhost/api/van-days", "POST", body, key));
  if (response.status === 201) {
    const created = (await readBody<DayResponse>(response.clone())).data.vanDay;
    createdDayIds.add(created.id);
  }
  return response;
}

async function pageVanDays() {
  const ids: string[] = [];
  const visitedCursors = new Set<string>();
  let cursor: string | null = null;
  while (true) {
    if (cursor !== null) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor)) {
        throw new Error("Van-day pagination returned an invalid cursor.");
      }
      if (visitedCursors.has(cursor)) throw new Error("Van-day pagination repeated a cursor.");
      visitedCursors.add(cursor);
    }
    const query = new URLSearchParams({ limit: "100" });
    if (cursor) query.set("cursor", cursor);
    const response = await listVanDays(routeRequest(`http://localhost/api/van-days?${query}`));
    await expectStatus(response, 200, "list van days");
    const body = await readBody<{ data: { vanDays: Array<{ id: string }>; nextCursor: string | null } }>(response);
    ids.push(...body.data.vanDays.map((day) => day.id));
    const nextCursor = body.data.nextCursor;
    if (nextCursor === null) return ids;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(nextCursor)) {
      throw new Error("Van-day pagination returned an invalid next cursor.");
    }
    if (nextCursor === cursor || visitedCursors.has(nextCursor)) {
      throw new Error("Van-day pagination returned a repeated cursor.");
    }
    cursor = nextCursor;
  }
}

function dayRequest(dayId: string, operation: "load" | "visits" | "open", body: unknown, key = randomUUID()) {
  const method = operation === "load" ? "PUT" : "POST";
  const url = `http://localhost/api/van-days/${dayId}/${operation}`;
  return writeRequest(url, method, body, key);
}

describe.sequential("P-21 supervisor van-day PostgreSQL workflow", () => {
  beforeAll(async () => {
    fixtures = await createIntegrationFixtures();
    registerIntegrationFixtureCleanup(async () => {
      const admin = await getAdminPool().connect();
      let customCleanupError: unknown;
      try {
        await admin.query("BEGIN");
        const matchingDays = createdDayCodes.size
          ? await admin.query<{ id: string }>(
              `SELECT id::text AS id FROM routebook.van_days
                WHERE created_by = $1 AND van_code = ANY($2::varchar[])`,
              [fixtures.supervisor.id, [...createdDayCodes]],
            )
          : { rows: [] as Array<{ id: string }> };
        const ids = [...new Set([...createdDayIds, ...matchingDays.rows.map(({ id }) => id)])];
        if (ids.length) {
          await admin.query("DELETE FROM routebook.visits WHERE day_id = ANY($1::uuid[])", [ids]);
          await admin.query("DELETE FROM routebook.load_items WHERE day_id = ANY($1::uuid[])", [ids]);
          await admin.query("DELETE FROM routebook.van_days WHERE id = ANY($1::uuid[])", [ids]);
        }
        await admin.query("DELETE FROM routebook.products WHERE id = ANY($1::uuid[])", [[activeProductId, inactiveProductId]]);
        await admin.query("DELETE FROM routebook.customers WHERE id = $1", [inactiveCustomerId]);
        await admin.query("DELETE FROM routebook.staff_profiles WHERE id = ANY($1::uuid[])", [[...extraStaffIds]]);
        await admin.query("DELETE FROM auth.users WHERE id = ANY($1::uuid[])", [[...extraStaffIds]]);
        await admin.query("COMMIT");
      } catch (error) {
        await admin.query("ROLLBACK").catch(() => undefined);
        customCleanupError = error;
      } finally {
        admin.release();
      }

      try {
        await cleanupIntegrationFixtures(fixtures);
      } catch (baseCleanupError) {
        if (customCleanupError) {
          throw new AggregateError(
            [customCleanupError, baseCleanupError],
            "Both P-21 and shared integration fixture cleanup failed.",
          );
        }
        throw baseCleanupError;
      }
      if (customCleanupError) throw customCleanupError;
    });

    const admin = await getAdminPool().connect();
    try {
      await admin.query("BEGIN");
      await admin.query("INSERT INTO auth.users (id) VALUES ($1)", [inactiveDriverId]);
      await admin.query(
        `INSERT INTO routebook.staff_profiles (id, display_name, role, active)
         VALUES ($1, $2, 'DRIVER', false)`,
        [inactiveDriverId, `${fixtures.prefix} Inactive Driver`],
      );
      await admin.query(
        `INSERT INTO routebook.customers (id, name, location, active)
         VALUES ($1, $2, $3, false)`,
        [inactiveCustomerId, `${fixtures.prefix} Inactive Customer`, `${fixtures.prefix} Location`],
      );
      await admin.query(
        `INSERT INTO routebook.products (id, name, unit, price_cents, active)
         VALUES ($1, $2, 'case', 125, true), ($3, $4, 'case', 125, false)`,
        [activeProductId, `${fixtures.prefix} P21 Active Product`, inactiveProductId, `${fixtures.prefix} P21 Inactive Product`],
      );
      await admin.query("COMMIT");
    } catch (error) {
      await admin.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      admin.release();
    }
  });

  beforeEach(async () => {
    setIntegrationActor(fixtures.supervisor);
    currentDriver = await createActiveDriver(`Test ${randomUUID().slice(0, 8)}`);
  });

  it("creates a van day, rejects a duplicate and inactive driver, and paginates persisted days", async () => {
    const body = newDayBody(`P21-${fixtureSuffix}`);
    const create = await createDay(body);
    await expectStatus(create, 201, "create van day");
    const created = (await readBody<DayResponse>(create)).data.vanDay;
    expect(created.state).toBe("PREPARING");
    expect(created.revision).toBe(1);

    const duplicate = await createDay(body);
    await expectStatus(duplicate, 409, "duplicate van day");
    expect(await readBody<ErrorResponse>(duplicate)).toEqual({ error: { code: "VAN_DAY_CONFLICT" } });

    const availableDriver = await createActiveDriver("Active van code conflict");
    const activeVanConflict = await createDay({
      ...body,
      businessDate: "2026-06-16",
      driverId: availableDriver.id,
    });
    await expectStatus(activeVanConflict, 409, "same active van code on another business date");
    expect(await readBody<ErrorResponse>(activeVanConflict)).toEqual({ error: { code: "VAN_DAY_CONFLICT" } });

    const inactiveDriver = await createDay(newDayBody(`P21-I-${fixtureSuffix}`, inactiveDriverId));
    await expectStatus(inactiveDriver, 422, "inactive driver");
    expect(await readBody<ErrorResponse>(inactiveDriver)).toEqual({ error: { code: "DRIVER_NOT_AVAILABLE" } });

    const pagedIds = await pageVanDays();
    expect(pagedIds).toContain(created.id);
  });

  it("enforces supervisor authorization on create and driver mutation boundaries", async () => {
    const dayId = await createPreparingDay("AUTH");
    setIntegrationActor(fixtures.driverA);
    const deniedCreate = await createVanDay(writeRequest("http://localhost/api/van-days", "POST", newDayBody(`P21-D-${fixtureSuffix}`)));
    await expectStatus(deniedCreate, 403, "driver create authorization");
    const deniedLoad = await replaceLoad(dayRequest(dayId, "load", { expectedRevision: 1, items: [] }), { params: Promise.resolve({ id: dayId }) });
    await expectStatus(deniedLoad, 403, "driver load authorization");
    const deniedVisit = await assignVisit(dayRequest(dayId, "visits", { customerId: fixtures.unassignedCustomer }), { params: Promise.resolve({ id: dayId }) });
    await expectStatus(deniedVisit, 403, "driver visit authorization");
    const deniedOpen = await openVanDay(dayRequest(dayId, "open", { expectedRevision: 1 }), { params: Promise.resolve({ id: dayId }) });
    await expectStatus(deniedOpen, 403, "driver open authorization");
  });

  it("validates products and quantities, replaces the full load atomically, and rejects stale revisions", async () => {
    const dayId = await createPreparingDay("LOAD");
    const invalidProduct = await replaceLoad(
      dayRequest(dayId, "load", { expectedRevision: 1, items: [{ productId: randomUUID(), quantity: 2 }] }),
      { params: Promise.resolve({ id: dayId }) },
    );
    await expectStatus(invalidProduct, 422, "invalid product load");
    const inactiveProduct = await replaceLoad(
      dayRequest(dayId, "load", { expectedRevision: 1, items: [{ productId: inactiveProductId, quantity: 2 }] }),
      { params: Promise.resolve({ id: dayId }) },
    );
    await expectStatus(inactiveProduct, 422, "inactive product load");

    for (const quantity of [0, -1, 1.5, 1_000_001]) {
      const invalid = await replaceLoad(
        dayRequest(dayId, "load", { expectedRevision: 1, items: [{ productId: activeProductId, quantity }] }),
        { params: Promise.resolve({ id: dayId }) },
      );
      await expectStatus(invalid, 422, `invalid quantity ${quantity}`);
    }

    const saved = await replaceLoad(
      dayRequest(dayId, "load", { expectedRevision: 1, items: [{ productId: activeProductId, quantity: 10 }] }),
      { params: Promise.resolve({ id: dayId }) },
    );
    await expectStatus(saved, 200, "save opening load");
    const replaced = await replaceLoad(
      dayRequest(dayId, "load", { expectedRevision: 2, items: [{ productId: activeProductId, quantity: 6 }] }),
      { params: Promise.resolve({ id: dayId }) },
    );
    await expectStatus(replaced, 200, "replace opening load");

    const adminResult = await getAdminPool().query<{ opening_qty: number; count: string; revision: number }>(
      `SELECT item.opening_qty,
              (count(*) OVER ())::text AS count,
              day.revision
         FROM routebook.load_items AS item
         JOIN routebook.van_days AS day ON day.id = item.day_id
        WHERE item.day_id = $1`, [dayId],
    );
    expect(adminResult.rows).toEqual([{ opening_qty: 6, count: "1", revision: 3 }]);

    const rejectedReplacement = await replaceLoad(
      dayRequest(dayId, "load", {
        expectedRevision: 3,
        items: [{ productId: activeProductId, quantity: 4 }, { productId: inactiveProductId, quantity: 2 }],
      }),
        { params: Promise.resolve({ id: dayId }) },
    );
    await expectStatus(rejectedReplacement, 422, "reject invalid replacement atomically");
    const afterRejectedReplacement = await getAdminPool().query<{ opening_qty: number; revision: number }>(
      `SELECT item.opening_qty, day.revision
         FROM routebook.load_items AS item
         JOIN routebook.van_days AS day ON day.id = item.day_id
        WHERE item.day_id = $1`, [dayId],
    );
    expect(afterRejectedReplacement.rows).toEqual([{ opening_qty: 6, revision: 3 }]);

    const stale = await replaceLoad(
      dayRequest(dayId, "load", { expectedRevision: 2, items: [{ productId: activeProductId, quantity: 4 }] }),
        { params: Promise.resolve({ id: dayId }) },
    );
    await expectStatus(stale, 409, "stale load revision");
    expect(await readBody<ErrorResponse>(stale)).toEqual({ error: { code: "STALE_REVISION" } });
    const afterStale = await getAdminPool().query<{ opening_qty: number; revision: number }>(
      `SELECT item.opening_qty, day.revision
         FROM routebook.load_items AS item
         JOIN routebook.van_days AS day ON day.id = item.day_id
        WHERE item.day_id = $1`, [dayId],
    );
    expect(afterStale.rows).toEqual([{ opening_qty: 6, revision: 3 }]);

    const cleared = await replaceLoad(
      dayRequest(dayId, "load", { expectedRevision: 3, items: [] }),
      { params: Promise.resolve({ id: dayId }) },
    );
    await expectStatus(cleared, 200, "clear opening load");
    const remaining = await getAdminPool().query("SELECT 1 FROM routebook.load_items WHERE day_id = $1", [dayId]);
    expect(remaining.rowCount).toBe(0);
  });

  it("assigns visits in order and rejects inactive and duplicate customers", async () => {
    const dayId = await createPreparingDay("VISIT");
    const first = await assignVisit(
      dayRequest(dayId, "visits", { customerId: fixtures.unassignedCustomer }),
      { params: Promise.resolve({ id: dayId }) },
    );
    await expectStatus(first, 201, "assign customer visit");
    const firstBody = await readBody<{ data: { visit: { position: number }; vanDayRevision: number } }>(first);
    expect(firstBody.data.visit.position).toBe(1);
    expect(firstBody.data.vanDayRevision).toBe(2);

    const second = await assignVisit(
      dayRequest(dayId, "visits", { customerId: fixtures.customerA }),
      { params: Promise.resolve({ id: dayId }) },
    );
    await expectStatus(second, 201, "assign second customer visit");
    const secondBody = await readBody<{ data: { visit: { position: number }; vanDayRevision: number } }>(second);
    expect(secondBody.data.visit.position).toBe(2);
    expect(secondBody.data.vanDayRevision).toBe(3);

    const duplicate = await assignVisit(
      dayRequest(dayId, "visits", { customerId: fixtures.unassignedCustomer }),
      { params: Promise.resolve({ id: dayId }) },
    );
    await expectStatus(duplicate, 409, "duplicate customer assignment");
    expect(await readBody<ErrorResponse>(duplicate)).toEqual({ error: { code: "VISIT_ALREADY_ASSIGNED" } });

    const inactive = await assignVisit(
      dayRequest(dayId, "visits", { customerId: inactiveCustomerId }),
      { params: Promise.resolve({ id: dayId }) },
    );
    await expectStatus(inactive, 422, "inactive customer assignment");
    expect(await readBody<ErrorResponse>(inactive)).toEqual({ error: { code: "CUSTOMER_NOT_AVAILABLE" } });
  });

  it("serves assigned visits and opening stock to the assigned driver after opening", async () => {
    const dayId = await createPreparingDay("DRIVER-READ");
    const firstVisit = await assignVisit(
      dayRequest(dayId, "visits", { customerId: fixtures.unassignedCustomer }),
      { params: Promise.resolve({ id: dayId }) },
    );
    await expectStatus(firstVisit, 201, "assign first driver visit");
    const secondVisit = await assignVisit(
      dayRequest(dayId, "visits", { customerId: fixtures.customerA }),
      { params: Promise.resolve({ id: dayId }) },
    );
    await expectStatus(secondVisit, 201, "assign second driver visit");
    const load = await replaceLoad(
      dayRequest(dayId, "load", { expectedRevision: 3, items: [{ productId: activeProductId, quantity: 8 }] }),
      { params: Promise.resolve({ id: dayId }) },
    );
    await expectStatus(load, 200, "save driver opening stock");
    const opened = await openVanDay(
      dayRequest(dayId, "open", { expectedRevision: 4 }),
      { params: Promise.resolve({ id: dayId }) },
    );
    await expectStatus(opened, 200, "open driver van day");

    setIntegrationActor(currentDriver);
    const visitsResponse = await getDriverVisits();
    await expectStatus(visitsResponse, 200, "assigned driver visits");
    const visits = await readBody<{ data: { vanDay: { id: string; state: string } | null; visits: Array<{ position: number; customer: { id: string } }> } }>(visitsResponse);
    expect(visits.data.vanDay).toMatchObject({ id: dayId, state: "OPEN" });
    expect(visits.data.visits.map(({ position, customer: assigned }) => [position, assigned.id])).toEqual([
      [1, fixtures.unassignedCustomer],
      [2, fixtures.customerA],
    ]);

    const stockResponse = await getDriverStock();
    await expectStatus(stockResponse, 200, "assigned driver opening stock");
    const stock = await readBody<{ data: { vanDay: { id: string; state: string } | null; stock: Array<{ product: { id: string }; openingQuantity: number; availableQuantity: number }> } }>(stockResponse);
    expect(stock.data.vanDay).toMatchObject({ id: dayId, state: "OPEN" });
    expect(stock.data.stock).toEqual([
      { product: { id: activeProductId, name: `${fixtures.prefix} P21 Active Product`, unit: "case", unitPriceCents: 125 }, openingQuantity: 8, availableQuantity: 8 },
    ]);

    setIntegrationActor(fixtures.driverA);
    const deniedVisits = await getVisits(routeRequest(`http://localhost/api/van-days/${dayId}/visits`), { params: Promise.resolve({ id: dayId }) });
    await expectStatus(deniedVisits, 404, "another driver's assigned visits");
    const deniedStock = await getVanDayStock(routeRequest(`http://localhost/api/van-days/${dayId}/stock`), { params: Promise.resolve({ id: dayId }) });
    await expectStatus(deniedStock, 404, "another driver's opening stock");
  });

  it("requires a load, opens a prepared no-visit day, and rejects mutations afterward", async () => {
    const missingLoadResponse = await createDay(newDayBody(`P21-NOLOAD-${fixtureSuffix}`));
    await expectStatus(missingLoadResponse, 201, "create no-load van day");
    const missingLoadId = (await readBody<DayResponse>(missingLoadResponse)).data.vanDay.id;
    const missingLoadOpen = await openVanDay(
      dayRequest(missingLoadId, "open", { expectedRevision: 1 }),
      { params: Promise.resolve({ id: missingLoadId }) },
    );
    await expectStatus(missingLoadOpen, 409, "opening without a load");
    expect(await readBody<ErrorResponse>(missingLoadOpen)).toEqual({ error: { code: "DAY_REQUIRES_ACTIVE_DRIVER_AND_LOAD" } });

    const noVisitDriver = await createActiveDriver(`No-visit ${randomUUID().slice(0, 8)}`);
    const noVisitResponse = await createDay(newDayBody(`P21-NOVISIT-${fixtureSuffix}`, noVisitDriver.id));
    await expectStatus(noVisitResponse, 201, "create no-visit van day");
    const noVisitId = (await readBody<DayResponse>(noVisitResponse)).data.vanDay.id;
    const load = await replaceLoad(
      dayRequest(noVisitId, "load", { expectedRevision: 1, items: [{ productId: activeProductId, quantity: 2 }] }),
      { params: Promise.resolve({ id: noVisitId }) },
    );
    await expectStatus(load, 200, "load no-visit day");
    const opened = await openVanDay(
      dayRequest(noVisitId, "open", { expectedRevision: 2 }),
      { params: Promise.resolve({ id: noVisitId }) },
    );
    await expectStatus(opened, 200, "open no-visit day");

    const visits = await getVisits(routeRequest(`http://localhost/api/van-days/${noVisitId}/visits`), { params: Promise.resolve({ id: noVisitId }) });
    const visitBody = await readBody<{ data: { vanDay: { state: string }; visits: unknown[] } }>(visits);
    expect(visitBody.data.vanDay.state).toBe("OPEN");
    expect(visitBody.data.visits).toEqual([]);

    const lateLoad = await replaceLoad(
      dayRequest(noVisitId, "load", { expectedRevision: 3, items: [] }),
      { params: Promise.resolve({ id: noVisitId }) },
    );
    await expectStatus(lateLoad, 409, "load mutation after opening");
    expect(await readBody<ErrorResponse>(lateLoad)).toEqual({ error: { code: "DAY_NOT_PREPARING" } });
    const lateVisit = await assignVisit(
      dayRequest(noVisitId, "visits", { customerId: fixtures.unassignedCustomer }),
      { params: Promise.resolve({ id: noVisitId }) },
    );
    await expectStatus(lateVisit, 409, "visit mutation after opening");
  });

  it("supports concurrent same-key create replay and rejects key reuse with a changed payload", async () => {
    const key = randomUUID();
    const body = newDayBody(`P21-IDEMPOTENT-${fixtureSuffix}`);
    const [first, second] = await Promise.all([createDay(body, key), createDay(body, key)]);
    await expectStatus(first, 201, "first idempotent create");
    await expectStatus(second, 201, "concurrent idempotent replay");
    const firstDay = (await readBody<DayResponse>(first)).data.vanDay;
    const secondDay = (await readBody<DayResponse>(second)).data.vanDay;
    expect(firstDay.id).toBe(secondDay.id);
    expect(new Set(createdDayIds).has(firstDay.id)).toBe(true);
    expect(first.headers.get("Idempotency-Replayed") === "true" || second.headers.get("Idempotency-Replayed") === "true").toBe(true);

    const reused = await createDay(newDayBody(`P21-CHANGED-${fixtureSuffix}`), key);
    await expectStatus(reused, 409, "idempotency key reused with changed payload");
    expect(await readBody<ErrorResponse>(reused)).toEqual({ error: { code: "KEY_REUSED" } });
  });
});
