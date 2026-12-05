import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { StaffProfile } from "@/lib/auth/authorization";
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

// Auth identity is external; the real requireStaff and findStaffProfile still
// authorize against the staff_profiles rows in the isolated PostgreSQL DB.
vi.mock("@/lib/auth/supabase-server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: getIntegrationActor().id } }, error: null }),
    },
  })),
}));

import { POST as correctInvoice } from "@/app/api/invoices/[id]/corrections/route";
import { GET as getInvoiceDetails } from "@/app/api/invoices/[id]/route";
import { POST as recordPayment } from "@/app/api/invoices/[id]/payments/route";
import { POST as createCustomer } from "@/app/api/customers/route";
import { GET as getOperation } from "@/app/api/operations/[key]/route";

const origin = "http://localhost:3000";
const csrfSecret = "routebook-local-postgres-integration-csrf-secret";
const validCorrection = {
  newQuantity: 3,
  expectedInvoiceVersion: 1,
  reason: "Correct the entered quantity",
};
const validPayment = { amountCents: "100", expectedInvoiceVersion: 1 };
let fixtures: IntegrationFixtures;
let inactiveSupervisor: StaffProfile;
let productId: string;
let invoiceA: string;
let invoiceB: string;
let lineA: string;
let lineB: string;
let extraStaffId: string;
let operationCustomerId: string | undefined;

function headers(actor: StaffProfile, { csrf = true, key = randomUUID() }: { csrf?: boolean; key?: string } = {}) {
  const nonce = randomBytes(32).toString("hex");
  const result = new Headers({
    origin,
    "content-type": "application/json",
    "idempotency-key": key,
    cookie: `routebook-csrf=${nonce}`,
  });
  if (csrf) result.set("x-csrf-token", createCsrfToken(actor.id, nonce, csrfSecret));
  return result;
}

function post(url: string, actor: StaffProfile, body: unknown, options?: { csrf?: boolean; key?: string }) {
  return new NextRequest(url, { method: "POST", headers: headers(actor, options), body: JSON.stringify(body) });
}

function correction(invoiceId: string, lineId: string, actor: StaffProfile, options?: { csrf?: boolean }) {
  const request = post(`${origin}/api/invoices/${invoiceId}/corrections`, actor, { ...validCorrection, lineId }, options);
  return correctInvoice(request, { params: Promise.resolve({ id: invoiceId }) });
}

async function body(response: Response) {
  return await response.json() as { error?: { code?: string }; success?: boolean; data?: Record<string, unknown> };
}

async function state() {
  const result = await getAdminPool().query(
    `SELECT invoice.id::text AS invoice_id, invoice.version,
            line.id::text AS line_id, line.quantity,
            day.id::text AS day_id, day.revision,
            (SELECT count(*)::int FROM routebook.invoice_corrections c WHERE c.invoice_id = invoice.id) AS corrections,
            (SELECT count(*)::int FROM routebook.payments p WHERE p.invoice_id = invoice.id) AS payments,
            (SELECT count(*)::int FROM routebook.operations o WHERE o.actor_id = ANY($2::uuid[])) AS operations
       FROM routebook.invoices invoice
       JOIN routebook.visits visit ON visit.id = invoice.visit_id
       JOIN routebook.van_days day ON day.id = visit.day_id
       JOIN routebook.invoice_lines line ON line.invoice_id = invoice.id
      WHERE invoice.id = ANY($1::uuid[])
      ORDER BY invoice.id`,
    [[invoiceA, invoiceB], fixtures.userIds],
  );
  return result.rows;
}

describe.sequential("P-28 PostgreSQL permission integration", () => {
  beforeAll(async () => {
    fixtures = await createIntegrationFixtures();
    inactiveSupervisor = { ...fixtures.supervisor, id: randomUUID(), displayName: `${fixtures.prefix} Inactive`, active: false };
    extraStaffId = inactiveSupervisor.id;
    productId = randomUUID();
    invoiceA = randomUUID();
    invoiceB = randomUUID();
    lineA = randomUUID();
    lineB = randomUUID();
    const admin = await getAdminPool().connect();
    try {
      await admin.query("BEGIN");
      await admin.query("INSERT INTO auth.users (id) VALUES ($1)", [extraStaffId]);
      await admin.query(
        `INSERT INTO routebook.staff_profiles (id, display_name, role, active)
         VALUES ($1, $2, 'SUPERVISOR', false)`,
        [extraStaffId, inactiveSupervisor.displayName],
      );
      await admin.query(
        `INSERT INTO routebook.products (id, name, unit, price_cents)
         VALUES ($1, $2, 'case', 100)`,
        [productId, `${fixtures.prefix} P28 Product`],
      );
      await admin.query(
        `INSERT INTO routebook.load_items (day_id, product_id, opening_qty)
         VALUES ($1, $3, 20), ($2, $3, 20)`,
        [fixtures.dayA, fixtures.dayB, productId],
      );
      await admin.query(
        `INSERT INTO routebook.invoices (id, visit_id, created_by)
         VALUES ($1, $3, $4), ($2, $5, $6)`,
        [invoiceA, invoiceB, fixtures.invoiceVisit, fixtures.driverA.id, fixtures.visitIds[1], fixtures.driverB.id],
      );
      await admin.query(
        `INSERT INTO routebook.invoice_lines (id, invoice_id, product_id, quantity, unit_price_cents)
         VALUES ($1, $3, $5, 5, 100), ($2, $4, $5, 5, 100)`,
        [lineA, lineB, invoiceA, invoiceB, productId],
      );
      await admin.query("COMMIT");
    } catch (error) {
      await admin.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      admin.release();
    }
    registerIntegrationFixtureCleanup(async () => {
      const cleanup = await getAdminPool().connect();
      try {
        await cleanup.query("BEGIN");
        await cleanup.query("DELETE FROM routebook.operations WHERE actor_id = $1", [extraStaffId]);
        await cleanup.query("DELETE FROM routebook.invoice_corrections WHERE invoice_id = ANY($1::uuid[])", [[invoiceA, invoiceB]]);
        await cleanup.query("DELETE FROM routebook.payments WHERE invoice_id = ANY($1::uuid[])", [[invoiceA, invoiceB]]);
        await cleanup.query("DELETE FROM routebook.invoice_lines WHERE invoice_id = ANY($1::uuid[])", [[invoiceA, invoiceB]]);
        await cleanup.query("DELETE FROM routebook.invoices WHERE id = ANY($1::uuid[])", [[invoiceA, invoiceB]]);
        await cleanup.query("DELETE FROM routebook.load_items WHERE product_id = $1", [productId]);
        await cleanup.query("DELETE FROM routebook.products WHERE id = $1", [productId]);
        await cleanup.query("DELETE FROM routebook.staff_profiles WHERE id = $1", [extraStaffId]);
        await cleanup.query("DELETE FROM auth.users WHERE id = $1", [extraStaffId]);
        if (operationCustomerId) await cleanup.query("DELETE FROM routebook.customers WHERE id = $1", [operationCustomerId]);
        await cleanup.query("COMMIT");
      } catch (error) {
        await cleanup.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        cleanup.release();
        await cleanupIntegrationFixtures(fixtures);
      }
    });
  });

  it("denies driver invoice correction without changing invoice, audit, day, or receipt state", async () => {
    const before = await state();
    setIntegrationActor(fixtures.driverA);
    const response = await correction(invoiceA, lineA, fixtures.driverA);
    expect(response.status).toBe(403);
    expect(await body(response)).toMatchObject({ error: { code: "ROLE_FORBIDDEN" } });
    expect(await state()).toEqual(before);
  });

  it("hides another driver's invoice from payment and writes nothing", async () => {
    const before = await state();
    const key = randomUUID();
    setIntegrationActor(fixtures.driverA);
    const response = await recordPayment(
      post(`${origin}/api/invoices/${invoiceB}/payments`, fixtures.driverA, validPayment, { key }),
      { params: Promise.resolve({ id: invoiceB }) },
    );
    expect(response.status).toBe(404);
    expect(await body(response)).toMatchObject({ error: { code: "NOT_FOUND" } });
    expect(await state()).toEqual(before);
  });

  it("enforces PostgreSQL invoice detail visibility for supervisors and drivers", async () => {
    const before = await state();
    setIntegrationActor(fixtures.supervisor);
    const supervisorInvoiceA = await getInvoiceDetails(
      new NextRequest(`${origin}/api/invoices/${invoiceA}`),
      { params: Promise.resolve({ id: invoiceA }) },
    );
    expect(supervisorInvoiceA.status).toBe(200);
    expect(await body(supervisorInvoiceA)).toMatchObject({ success: true, data: { invoice: { id: invoiceA } } });

    const supervisorInvoiceB = await getInvoiceDetails(
      new NextRequest(`${origin}/api/invoices/${invoiceB}`),
      { params: Promise.resolve({ id: invoiceB }) },
    );
    expect(supervisorInvoiceB.status).toBe(200);
    expect(await body(supervisorInvoiceB)).toMatchObject({ success: true, data: { invoice: { id: invoiceB } } });

    setIntegrationActor(fixtures.driverA);
    const ownInvoice = await getInvoiceDetails(
      new NextRequest(`${origin}/api/invoices/${invoiceA}`),
      { params: Promise.resolve({ id: invoiceA }) },
    );
    expect(ownInvoice.status).toBe(200);
    expect(await body(ownInvoice)).toMatchObject({ success: true, data: { invoice: { id: invoiceA } } });

    const wrongDay = await getInvoiceDetails(
      new NextRequest(`${origin}/api/invoices/${invoiceB}`),
      { params: Promise.resolve({ id: invoiceB }) },
    );
    expect(wrongDay.status).toBe(404);
    expect(await body(wrongDay)).toMatchObject({ error: { code: "NOT_FOUND" } });

    setIntegrationActor(inactiveSupervisor);
    const inactive = await getInvoiceDetails(
      new NextRequest(`${origin}/api/invoices/${invoiceA}`),
      { params: Promise.resolve({ id: invoiceA }) },
    );
    expect(inactive.status).toBe(403);
    expect(await body(inactive)).toMatchObject({ error: { code: "STAFF_PROFILE_INACTIVE" } });
    expect(await state()).toEqual(before);
  });

  it("rejects an inactive database profile through real staff-profile authorization", async () => {
    const before = await state();
    setIntegrationActor(inactiveSupervisor);
    const response = await correction(invoiceA, lineA, inactiveSupervisor);
    expect(response.status).toBe(403);
    expect(await body(response)).toMatchObject({ error: { code: "STAFF_PROFILE_INACTIVE" } });
    expect(await state()).toEqual(before);
  });

  it("rejects missing CSRF before any correction, payment, revision, or receipt write", async () => {
    const before = await state();
    setIntegrationActor(fixtures.supervisor);
    const response = await correction(invoiceA, lineA, fixtures.supervisor, { csrf: false });
    expect(response.status).toBe(403);
    expect(await body(response)).toMatchObject({ error: { code: "INVALID_CSRF_TOKEN" } });
    expect(await state()).toEqual(before);
  });

  it("limits operation receipts to their actor and permits the original actor", async () => {
    const key = randomUUID();
    setIntegrationActor(fixtures.supervisor);
    const created = await createCustomer(
      post(`${origin}/api/customers`, fixtures.supervisor, { name: `${fixtures.prefix} Receipt Control`, location: `${fixtures.prefix} Location` }, { key }),
    );
    expect(created.status).toBe(201);
    const createdBody = await body(created);
    operationCustomerId = String((createdBody.data?.customer as { id: string }).id);

    setIntegrationActor(fixtures.driverA);
    const denied = await getOperation(new NextRequest(`${origin}/api/operations/${key}`), { params: Promise.resolve({ key }) });
    expect(denied.status).toBe(404);
    const deniedBody = await body(denied);
    expect(deniedBody).toMatchObject({ error: { code: "OPERATION_NOT_FOUND" } });
    expect(JSON.stringify(deniedBody)).not.toContain("Receipt Control");

    setIntegrationActor(fixtures.supervisor);
    const allowed = await getOperation(new NextRequest(`${origin}/api/operations/${key}`), { params: Promise.resolve({ key }) });
    expect(allowed.status).toBe(200);
    const allowedBody = await body(allowed);
    expect(JSON.stringify(allowedBody)).toContain(operationCustomerId);
  });
});
