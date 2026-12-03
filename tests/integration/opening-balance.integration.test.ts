import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as createCustomer } from "@/app/api/customers/route";
import { GET as getAccount } from "@/app/api/customers/[id]/account/route";
import { POST as verifyOpeningBalance } from "@/app/api/customers/[id]/opening-balance/route";
import { PATCH as patchCustomer } from "@/app/api/customers/[id]/route";
import { POST as sell } from "@/app/api/driver/sales/route";
import { POST as pay } from "@/app/api/invoices/[id]/payments/route";
import { openingBalanceResponseSchema } from "@/lib/api/contracts/opening-balance";
import type { StaffProfile, StaffRole } from "@/lib/auth/authorization";
import { createCsrfToken } from "@/lib/security/csrf";

import { getIntegrationActor, setIntegrationActor } from "./auth-context";
import { cleanupIntegrationFixtures, createIntegrationFixtures, getAdminPool, getRuntimePool, type IntegrationFixtures } from "./database";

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
const debt = { amountCents: "3000", sourceReference: "Cedar legacy ledger, page 12", verified: true };
let fixtures: IntegrationFixtures;
let productId: string;

type RequestOptions = { actor?: StaffProfile; key?: string | null; method?: "POST" | "PATCH"; csrf?: boolean };

function mutation(path: string, body: unknown, {
  actor = fixtures.supervisor,
  key = randomUUID(),
  method = "POST",
  csrf = true,
}: RequestOptions = {}) {
  setIntegrationActor(actor);
  const headers = new Headers({ origin, "content-type": "application/json" });
  if (key !== null) headers.set("idempotency-key", key);
  if (csrf) {
    const nonce = randomBytes(32).toString("hex");
    headers.set("cookie", `routebook-csrf=${nonce}`);
    headers.set("x-csrf-token", createCsrfToken(actor.id, nonce, csrfSecret));
  }
  return new NextRequest(origin + path, { method, headers, body: JSON.stringify(body) });
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

function verify(body: unknown = debt, { customerId = fixtures.customerA, ...options }: RequestOptions & { customerId?: string } = {}) {
  return verifyOpeningBalance(mutation(`/api/customers/${customerId}/opening-balance`, body, options), params(customerId));
}

async function json(response: Response, status: number): Promise<unknown> {
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return body;
}

async function persistedBalance(customerId = fixtures.customerA) {
  const { rows: [balance] } = await getAdminPool().query(
    `SELECT opening_balance_cents::text AS "amountCents", opening_balance_source AS "sourceReference",
            opening_balance_verified_by AS "verifiedBy",
            to_char(opening_balance_verified_at AT TIME ZONE 'UTC',
              'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "verifiedAt"
       FROM routebook.customers WHERE id = $1`,
    [customerId],
  );
  return balance;
}

async function receipts() {
  const { rows } = await getAdminPool().query(
    `SELECT request_key, http_status, response_body FROM routebook.operations
      WHERE actor_id = $1`,
    [fixtures.supervisor.id],
  );
  return rows;
}

function recordSale(visitId: string) {
  return sell(mutation("/api/driver/sales", { visitId, productId, quantity: 4 }, { actor: fixtures.driverA }));
}

async function dayCash() {
  const { rows: [day] } = await getAdminPool().query(
    `SELECT day.revision, COALESCE(SUM(payment.amount_cents), 0)::text AS cash, count(payment.id)::int AS payments
       FROM routebook.van_days AS day
       LEFT JOIN routebook.visits AS visit ON visit.day_id = day.id
       LEFT JOIN routebook.invoices AS invoice ON invoice.visit_id = visit.id
       LEFT JOIN routebook.payments AS payment ON payment.invoice_id = invoice.id
      WHERE day.id = $1
      GROUP BY day.id`,
    [fixtures.dayA],
  );
  return day;
}

async function waitForBlockedQuery(fragment: string) {
  await expect.poll(async () => {
    const { rows: [result] } = await getAdminPool().query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity
          WHERE usename = 'routebook_test_user' AND wait_event_type = 'Lock' AND strpos(query, $1) > 0
       ) AS blocked`,
      [fragment],
    );
    return result.blocked;
  }, { timeout: 1200, interval: 25 }).toBe(true);
}

beforeEach(async () => {
  fixtures = await createIntegrationFixtures();
  productId = randomUUID();
  const admin = getAdminPool();
  await admin.query("INSERT INTO routebook.products (id, name, unit, price_cents) VALUES ($1, $2, 'case', 125)",
    [productId, `${fixtures.prefix} Cases`]);
  await admin.query("INSERT INTO routebook.load_items (day_id, product_id, opening_qty) VALUES ($1, $2, 10)",
    [fixtures.dayA, productId]);
});

afterEach(async () => {
  const admin = getAdminPool();
  const visitIds = [fixtures.visitIds];
  for (const table of ["payments", "invoice_lines"]) {
    await admin.query(`DELETE FROM routebook.${table} WHERE invoice_id IN (
      SELECT id FROM routebook.invoices WHERE visit_id = ANY($1::uuid[])
    )`, visitIds);
  }
  await admin.query("DELETE FROM routebook.invoices WHERE visit_id = ANY($1::uuid[])", visitIds);
  await admin.query("DELETE FROM routebook.load_items WHERE day_id = $1", [fixtures.dayA]);
  await cleanupIntegrationFixtures(fixtures);
});

describe("P-26 verified opening debt on PostgreSQL", () => {
  it("stores $30 with server provenance, leaves day cash alone, and returns the original receipt (T-16)", async () => {
    const sale = await json(await recordSale(fixtures.invoiceVisit), 201) as { data: { invoice: { id: string } } };
    const invoiceId = sale.data.invoice.id;
    await json(await pay(mutation(`/api/invoices/${invoiceId}/payments`, {
      amountCents: "250", expectedInvoiceVersion: 1,
    }, { actor: fixtures.driverA }), params(invoiceId)), 201);
    const cashBefore = await dayCash();
    expect(cashBefore).toMatchObject({ cash: "250", payments: 1 });

    const key = randomUUID();
    const before = Date.now();
    const blocker = await getAdminPool().connect();
    let result;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM routebook.van_days WHERE id = $1 FOR UPDATE", [fixtures.dayA]);
      result = openingBalanceResponseSchema.parse(await json(await verify(debt, { key }), 201));
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
    expect(result.data).toMatchObject({ amountCents: "3000", sourceReference: debt.sourceReference, verifiedBy: fixtures.supervisor.id });
    expect(Date.parse(result.data.verifiedAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(result.data.verifiedAt)).toBeLessThanOrEqual(Date.now());
    expect(await persistedBalance()).toEqual(result.data);
    expect(await dayCash()).toEqual(cashBefore);

    const path = `/api/customers/${fixtures.customerA}/account`;
    const account = await getAccount(new NextRequest(origin + path), params(fixtures.customerA));
    expect(await json(account, 200)).toMatchObject({ data: {
      openingBalanceCents: "3000", signedBalanceCents: "3000", invoices: [], payments: [],
      openingBalanceSource: debt.sourceReference, openingBalanceVerifiedBy: fixtures.supervisor.id,
      openingBalanceVerifiedAt: result.data.verifiedAt,
    } });

    expect(await json(await verify(debt, { key, customerId: fixtures.customerA.toUpperCase() }), 201)).toEqual(result);
    expect(await json(await verify({ ...debt, amountCents: "2000" }, { key }), 409))
      .toMatchObject({ error: { code: "IDEMPOTENCY_KEY_REUSED" } });
    expect(await json(await verify(debt, { key, customerId: fixtures.customerB }), 409))
      .toMatchObject({ error: { code: "IDEMPOTENCY_KEY_REUSED" } });
    expect(await json(await verify(), 409)).toMatchObject({ error: { code: "OPENING_BALANCE_LOCKED" } });
    await json(await recordSale(fixtures.visitA), 201);
    expect(await json(await verify(debt, { key }), 201)).toEqual(result);
    expect(await receipts()).toEqual([{ request_key: key, http_status: 201, response_body: result }]);
    expect(await persistedBalance()).toEqual(result.data);
  });

  it("rejects unauthorized, malformed, and spoofed requests and keeps customer create and patch strict", async () => {
    expect(await json(await verify(debt, { actor: fixtures.driverA }), 403)).toMatchObject({ error: { code: "ROLE_FORBIDDEN" } });
    await json(await verify(debt, { csrf: false }), 403);
    for (const key of [null, "bad-key"]) {
      expect(await json(await verify(debt, { key }), 400)).toMatchObject({ error: { code: "INVALID_IDEMPOTENCY_KEY" } });
    }
    await json(await verify(debt, { customerId: "not-a-uuid" }), 422);
    await json(await verify(debt, { customerId: randomUUID() }), 404);

    for (const invalid of [
      { amountCents: "-1" }, { amountCents: "3000.5" }, { amountCents: 3000 }, { amountCents: "5000000000000001" },
      { sourceReference: "  abcd  " }, { sourceReference: "x".repeat(501) }, { sourceReference: "ledger\0" },
      { verified: false }, { verified: undefined }, { verifiedBy: fixtures.driverA.id }, { verifiedAt: "2025-01-01T00:00:00Z" },
      { openingBalanceVerifiedBy: fixtures.driverA.id }, { openingBalanceVerifiedAt: "2025-01-01T00:00:00Z" },
    ]) {
      expect(await json(await verify({ ...debt, ...invalid }), 422)).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
    }

    for (const field of [
      "amountCents", "sourceReference", "verified", "openingBalanceCents", "openingBalanceSource",
      "openingBalanceVerifiedBy", "openingBalanceVerifiedAt", "opening_balance_cents",
    ]) {
      await json(await createCustomer(mutation("/api/customers", {
        name: "Cedar", location: "Beirut", [field]: "3000",
      })), 422);
      await json(await patchCustomer(mutation(`/api/customers/${fixtures.customerA}`, {
        name: "Cedar", [field]: "3000",
      }, { method: "PATCH" }), params(fixtures.customerA)), 422);
    }
    await getAdminPool().query("UPDATE routebook.staff_profiles SET active = false WHERE id = $1", [fixtures.supervisor.id]);
    expect(await json(await verify(), 403)).toMatchObject({ error: { code: "STAFF_PROFILE_INACTIVE" } });
    expect(await persistedBalance()).toEqual({ amountCents: "0", sourceReference: null, verifiedBy: null, verifiedAt: null });
    expect(await receipts()).toEqual([]);
  });

  it("accepts the exact maximum and explicit zero, and enforces database provenance and immutability", async () => {
    const runtime = getRuntimePool();
    await expect(runtime.query("UPDATE routebook.customers SET opening_balance_cents = 1 WHERE id = $1", [fixtures.customerA]))
      .rejects.toMatchObject({ code: "23514", constraint: "customers_opening_balance_provenance_check" });
    await expect(runtime.query("UPDATE routebook.customers SET opening_balance_cents = -1 WHERE id = $1", [fixtures.customerA]))
      .rejects.toMatchObject({ code: "23514" });

    const maximum = { ...debt, amountCents: "5000000000000000", sourceReference: "📚".repeat(500) };
    const maxResult = openingBalanceResponseSchema.parse(await json(await verify(maximum), 201));
    expect(await persistedBalance()).toMatchObject({ amountCents: maximum.amountCents, sourceReference: maximum.sourceReference });
    expect(maxResult.data).toEqual(await persistedBalance());

    const zero = { ...debt, amountCents: "0", sourceReference: "  page1  " };
    const zeroResult = openingBalanceResponseSchema.parse(await json(await verify(zero, { customerId: fixtures.customerB }), 201));
    expect(zeroResult.data).toMatchObject({ amountCents: "0", sourceReference: "page1", verifiedBy: fixtures.supervisor.id });
    expect(await persistedBalance(fixtures.customerB)).toEqual(zeroResult.data);
    expect(await json(await verify(debt, { customerId: fixtures.customerB }), 409))
      .toMatchObject({ error: { code: "OPENING_BALANCE_LOCKED" } });
    await expect(runtime.query("UPDATE routebook.customers SET opening_balance_source = 'replacement' WHERE id = $1", [fixtures.customerB]))
      .rejects.toMatchObject({ code: "23514", message: "Verified opening balances are immutable" });
  });

  it("serializes concurrent same-key replays and saves only one competing verification", async () => {
    const key = randomUUID();
    const [first, replay] = await Promise.all([verify(debt, { key }), verify(debt, { key })]);
    const original = openingBalanceResponseSchema.parse(await json(first, 201));
    expect(await json(replay, 201)).toEqual(original);
    expect(await receipts()).toEqual([{ request_key: key, http_status: 201, response_body: original }]);

    const customerId = fixtures.customerB;
    const competing = await Promise.all([verify(debt, { customerId }), verify({ ...debt, amountCents: "4000" }, { customerId })]);
    const [winner, loser] = competing.sort((left, right) => left.status - right.status);
    const saved = openingBalanceResponseSchema.parse(await json(winner, 201));
    expect(await json(loser, 409)).toMatchObject({ error: { code: "OPENING_BALANCE_LOCKED" } });
    expect(await persistedBalance(customerId)).toEqual(saved.data);
    expect(await receipts()).toHaveLength(2);
  });

  it("locks the customer before the sale's day and sees the invoice commit before verifying", async () => {
    const blocker = await getAdminPool().connect();
    const pending: Promise<Response>[] = [];
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM routebook.van_days WHERE id = $1 FOR UPDATE", [fixtures.dayA]);
      pending.push(recordSale(fixtures.visitA));
      await waitForBlockedQuery("FROM routebook.van_days");
      pending.push(verify());
      await waitForBlockedQuery("opening_balance_verified_at IS NOT NULL");
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled(pending);
    }
    const [sale, opening] = await Promise.all(pending);
    await json(sale, 201);
    expect(await json(opening, 409)).toMatchObject({ error: { code: "OPENING_BALANCE_LOCKED" } });
    await getAdminPool().query("UPDATE routebook.van_days SET state = 'CLOSED' WHERE id = $1", [fixtures.dayA]);
    expect(await json(await verify(), 409)).toMatchObject({ error: { code: "OPENING_BALANCE_LOCKED" } });
    expect(await persistedBalance()).toMatchObject({ amountCents: "0", verifiedAt: null });
    expect(await receipts()).toEqual([]);
  });
});
