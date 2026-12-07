import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as sell } from "@/app/api/driver/sales/route";
import { GET as getStock } from "@/app/api/driver/stock/route";
import type { StaffRole } from "@/lib/auth/authorization";
import { createCsrfToken } from "@/lib/security/csrf";

import { getIntegrationActor, setIntegrationActor } from "./auth-context";
import { cleanupIntegrationFixtures, createIntegrationFixtures, getAdminPool, type IntegrationFixtures } from "./database";

vi.mock("@/lib/db/pool", async () => {
  const { getRuntimePool } = await import("./database");
  return { getPool: getRuntimePool };
});

vi.mock("@/lib/auth/require-staff", async () => {
  const { resolveStaffAccess } = await import("@/lib/auth/authorization");
  return {
    async requireStaff(roles: readonly StaffRole[]) {
      const access = resolveStaffAccess(getIntegrationActor(), roles);
      return access.ok ? access : {
        ok: false as const,
        response: NextResponse.json({ error: { code: access.code } }, { status: access.status }),
      };
    },
  };
});

const origin = "http://localhost:3000";
const csrfSecret = "routebook-local-postgres-integration-csrf-secret";
const unitPriceCents = 125;
let fixtures: IntegrationFixtures;
let assignedVisitId: string;
let productId: string;

function submitSale(visitId: string, quantity: number) {
  const nonce = randomBytes(32).toString("hex");
  return sell(new NextRequest(`${origin}/api/driver/sales`, {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
      cookie: `routebook-csrf=${nonce}`,
      "x-csrf-token": createCsrfToken(fixtures.driverB.id, nonce, csrfSecret),
    },
    body: JSON.stringify({ visitId, productId, quantity }),
  }));
}

async function json(response: Response, status: number): Promise<unknown> {
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}

async function loadBottles(quantity: number) {
  await getAdminPool().query(
    "INSERT INTO routebook.load_items (day_id, product_id, opening_qty) VALUES ($1, $2, $3)",
    [fixtures.dayB, productId, quantity],
  );
}

async function expectStock(openingQuantity: number, availableQuantity: number) {
  expect(await json(await getStock(), 200)).toMatchObject({
    success: true,
    data: {
      vanDay: { id: fixtures.dayB, state: "OPEN" },
      stock: [{ product: { id: productId }, openingQuantity, availableQuantity }],
    },
  });
}

async function persistedSales() {
  const admin = getAdminPool();
  const [{ rows: invoices }, { rows: lines }] = await Promise.all([
    admin.query<{ id: string; number: string; visitId: string }>(
      `SELECT invoice.id, invoice.number::text, invoice.visit_id AS "visitId"
         FROM routebook.invoices AS invoice
         JOIN routebook.visits AS visit ON visit.id = invoice.visit_id
        WHERE visit.day_id = $1`,
      [fixtures.dayB],
    ),
    admin.query(
      `SELECT line.invoice_id AS "invoiceId", line.product_id AS "productId", line.quantity,
              line.unit_price_cents::int AS "unitPriceCents"
         FROM routebook.invoice_lines AS line
         JOIN routebook.invoices AS invoice ON invoice.id = line.invoice_id
         JOIN routebook.visits AS visit ON visit.id = invoice.visit_id
        WHERE visit.day_id = $1`,
      [fixtures.dayB],
    ),
  ]);
  return { invoices, lines };
}

async function expectRecordedSale(body: unknown, visitId: string, quantity: number) {
  const { invoices, lines } = await persistedSales();
  expect(invoices).toHaveLength(1);
  const [invoice] = invoices;
  expect(invoice.visitId).toBe(visitId);
  expect(lines).toEqual([{ invoiceId: invoice.id, productId, quantity, unitPriceCents }]);
  expect(body).toMatchObject({
    success: true,
    data: {
      invoice: { id: invoice.id, number: invoice.number },
      sale: { productId, quantity, unitPriceCents, totalCents: quantity * unitPriceCents },
    },
  });
}

beforeEach(async () => {
  fixtures = await createIntegrationFixtures();
  setIntegrationActor(fixtures.driverB);

  // The shared fixture gives Driver B one assigned visit on the open day.
  const admin = getAdminPool();
  const { rows: [visit] } = await admin.query<{ id: string }>(
    "SELECT id FROM routebook.visits WHERE day_id = $1 AND customer_id = $2",
    [fixtures.dayB, fixtures.customerB],
  );
  assignedVisitId = visit.id;
  productId = randomUUID();
  await admin.query(
    "INSERT INTO routebook.products (id, name, unit, price_cents) VALUES ($1, $2, 'bottle', $3)",
    [productId, `${fixtures.prefix} Bottles`, unitPriceCents],
  );
});

afterEach(async () => {
  if (!fixtures) return;

  const admin = getAdminPool();
  await admin.query(
    `DELETE FROM routebook.invoice_lines WHERE invoice_id IN (
       SELECT id FROM routebook.invoices WHERE visit_id = ANY($1::uuid[])
     )`,
    [fixtures.visitIds],
  );
  await admin.query("DELETE FROM routebook.invoices WHERE visit_id = ANY($1::uuid[])", [fixtures.visitIds]);
  await admin.query("DELETE FROM routebook.load_items WHERE day_id = $1", [fixtures.dayB]);
  await cleanupIntegrationFixtures(fixtures);
});

describe("Basic sale stock validation (T-02)", () => {
  beforeEach(async () => {
    await loadBottles(100);
  });

  it("rejects a sale of 101 bottles, preserves the load, and creates no invoice or lines (T-02)", async () => {
    const body = await json(await submitSale(assignedVisitId, 101), 409);
    expect(body).toMatchObject({
      success: false,
      error: { code: "INSUFFICIENT_STOCK", message: "Insufficient stock. Available quantity: 100." },
    });
    expect(await persistedSales()).toEqual({ invoices: [], lines: [] });
    await expectStock(100, 100);
  });

  it("sells all 100 bottles and leaves zero stock (T-02)", async () => {
    const body = await json(await submitSale(assignedVisitId, 100), 201);
    await expectRecordedSale(body, assignedVisitId, 100);
    await expectStock(100, 0);
  });

  it.each([0, -1])("rejects quantity %i without creating an invoice or lines (T-02)", async (quantity) => {
    const body = await json(await submitSale(assignedVisitId, quantity), 422);
    expect(body).toMatchObject({ success: false, error: { code: "INVALID_REQUEST" } });
    expect(await persistedSales()).toEqual({ invoices: [], lines: [] });
    await expectStock(100, 100);
  });
});

it("serializes competing sales on the same open van day and leaves 3 of 10 bottles (T-07)", async () => {
  await loadBottles(10);
  const admin = getAdminPool();
  const secondVisitId = randomUUID();
  fixtures.visitIds.push(secondVisitId);
  await admin.query(
    "INSERT INTO routebook.visits (id, day_id, customer_id, position) VALUES ($1, $2, $3, 2)",
    [secondVisitId, fixtures.dayB, fixtures.unassignedCustomer],
  );

  const blocker = await admin.connect();
  const pending: Promise<{ visitId: string; response: Response }>[] = [];
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM routebook.van_days WHERE id = $1 FOR UPDATE", [fixtures.dayB]);
    for (const visitId of [assignedVisitId, secondVisitId]) {
      pending.push(submitSale(visitId, 7).then((response) => ({ visitId, response })));
    }

    // Observe both sales waiting on the day before allowing either sale to read stock.
    await expect.poll(async () => {
      const { rows: [result] } = await admin.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE usename = 'routebook_test_user' AND wait_event_type = 'Lock'
            AND query LIKE 'SELECT id, state, revision%FROM routebook.van_days%FOR UPDATE'`,
      );
      return result.count;
    }, { timeout: 1300, interval: 15 }).toBe(2);
  } finally {
    try {
      await blocker.query("ROLLBACK");
    } finally {
      blocker.release();
      await Promise.allSettled(pending);
    }
  }

  const [winner, loser] = (await Promise.all(pending))
    .sort((left, right) => left.response.status - right.response.status);
  const sale = await json(winner.response, 201);
  expect(await json(loser.response, 409)).toMatchObject({
    success: false,
    error: { code: "INSUFFICIENT_STOCK", message: "Insufficient stock. Available quantity: 3." },
  });
  await expectRecordedSale(sale, winner.visitId, 7);
  await expectStock(10, 3);
});
