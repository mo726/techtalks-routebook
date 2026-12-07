import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as accountRoute } from "@/app/api/customers/[id]/account/route";
import { GET as balanceRoute } from "@/app/api/customers/[id]/balance/route";
import { POST as sell } from "@/app/api/driver/sales/route";
import { POST as pay } from "@/app/api/invoices/[id]/payments/route";
import { GET as reconciliationRoute } from "@/app/api/van-days/[id]/reconciliation/route";
import {
  customerAccountResponseSchema,
  customerBalanceResponseSchema,
  type CustomerAccount,
} from "@/lib/api/contracts/customer-account";
import { reconciliationPreviewResponseSchema } from "@/lib/api/contracts/reconciliation";
import { encodeCursor } from "@/lib/api/pagination";
import type { StaffProfile, StaffRole } from "@/lib/auth/authorization";
import { getCustomerAccount } from "@/lib/db/customer-account";
import type { PaymentResponse } from "@/lib/payments/payment";
import { createCsrfToken } from "@/lib/security/csrf";

import { getIntegrationActor, setIntegrationActor } from "./auth-context";
import {
  cleanupIntegrationFixtures,
  createIntegrationFixtures,
  getAdminPool,
  getRuntimePool,
  type IntegrationFixtures,
} from "./database";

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
const verifiedAt = "2025-01-10T06:00:00.123456Z";
const historyStart = "2025-01-11T10:00:00.123456Z";
let fixtures: IntegrationFixtures;
let bottles: string;
let crates: string;

function getReport(
  endpoint: "balance" | "account",
  {
    actor = fixtures.supervisor,
    customerId = fixtures.invoiceCustomer,
    query = new URLSearchParams(),
  }: { actor?: StaffProfile; customerId?: string; query?: URLSearchParams } = {},
) {
  setIntegrationActor(actor);
  const request = new NextRequest(`${origin}/api/customers/${customerId}/${endpoint}?${query}`);
  const handler = endpoint === "account" ? accountRoute : balanceRoute;
  return handler(request, { params: Promise.resolve({ id: customerId }) });
}

async function json(response: Response, status = 200): Promise<unknown> {
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return body;
}

async function account(query: Record<string, string> = {}, actor: StaffProfile = fixtures.supervisor) {
  const response = await getReport("account", { query: new URLSearchParams(query), actor });
  return customerAccountResponseSchema.parse(await json(response)).data;
}

async function balance(actor: StaffProfile = fixtures.supervisor) {
  return customerBalanceResponseSchema.parse(await json(await getReport("balance", { actor }))).data;
}

async function collectedCash() {
  setIntegrationActor(fixtures.supervisor);
  const id = fixtures.dayA;
  const response = await reconciliationRoute(new Request(`${origin}/api/van-days/${id}/reconciliation`), {
    params: Promise.resolve({ id }),
  });
  return reconciliationPreviewResponseSchema.parse(await json(response)).data.expectedCashCents;
}

function driverPost(path: string, body: object, key: string = randomUUID()) {
  setIntegrationActor(fixtures.driverA);
  const nonce = randomBytes(32).toString("hex");
  return new NextRequest(origin + path, {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/json",
      "idempotency-key": key,
      cookie: `routebook-csrf=${nonce}`,
      "x-csrf-token": createCsrfToken(fixtures.driverA.id, nonce, csrfSecret),
    },
    body: JSON.stringify(body),
  });
}

async function recordSale() {
  const body = await json(await sell(driverPost("/api/driver/sales", {
    visitId: fixtures.invoiceVisit,
    productId: bottles,
    quantity: 20,
  })), 201);
  return (body as { data: { invoice: { id: string; number: string } } }).data.invoice;
}

async function recordPayment(invoiceId: string, version: number, key: string = randomUUID()) {
  const body = await json(await pay(driverPost(`/api/invoices/${invoiceId}/payments`, {
    amountCents: "1000",
    expectedInvoiceVersion: version,
  }, key), { params: Promise.resolve({ id: invoiceId }) }), 201);
  return body as { success: true; data: PaymentResponse };
}

async function persistedPayments(invoiceId: string) {
  const { rows } = await getAdminPool().query<Omit<CustomerAccount["payments"][number], "invoiceNumber">>(
    `SELECT id, invoice_id AS "invoiceId", amount_cents::text AS "amountCents",
            to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "receivedAt"
       FROM routebook.payments
      WHERE invoice_id = $1
      ORDER BY received_at DESC, id DESC`,
    [invoiceId],
  );
  return rows;
}

type HistorySeed = {
  createdAt: string;
  lines: { productId: string; quantity: number; unitPriceCents: string }[];
  payments?: { amountCents: string; receivedAt: string }[];
};

async function addClosedInvoices(entries: HistorySeed[]) {
  const admin = await getAdminPool().connect();
  const days: string[] = [];
  const visits: string[] = [];
  const results: { invoiceId: string; invoiceNumber: string; paymentIds: string[] }[] = [];
  try {
    await admin.query("BEGIN");
    for (const entry of entries) {
      const dayId = randomUUID();
      const visitId = randomUUID();
      const invoiceId = randomUUID();
      days.push(dayId);
      visits.push(visitId);
      await admin.query(
        `INSERT INTO routebook.van_days (id, van_code, business_date, driver_id, state, created_by)
         VALUES ($1, $2, '2025-01-11', $3, 'CLOSED', $4)`,
        [dayId, `P25-${dayId.slice(0, 30).toUpperCase()}`, fixtures.driverB.id, fixtures.supervisor.id],
      );
      await admin.query(
        "INSERT INTO routebook.visits (id, day_id, customer_id, position) VALUES ($1, $2, $3, 1)",
        [visitId, dayId, fixtures.invoiceCustomer],
      );
      const { rows: [invoice] } = await admin.query<{ number: string }>(
        `INSERT INTO routebook.invoices (id, visit_id, created_by, created_at)
         VALUES ($1, $2, $3, $4) RETURNING number::text`,
        [invoiceId, visitId, fixtures.driverB.id, entry.createdAt],
      );
      for (const line of entry.lines) {
        await admin.query(
          `INSERT INTO routebook.invoice_lines (invoice_id, product_id, quantity, unit_price_cents)
           VALUES ($1, $2, $3, $4)`,
          [invoiceId, line.productId, line.quantity, line.unitPriceCents],
        );
      }
      const paymentIds: string[] = [];
      for (const payment of entry.payments ?? []) {
        const id = randomUUID();
        await admin.query(
          `INSERT INTO routebook.payments (id, invoice_id, amount_cents, received_by, received_at)
           VALUES ($1, $2, $3, $4, $5)`,
          [id, invoiceId, payment.amountCents, fixtures.driverB.id, payment.receivedAt],
        );
        paymentIds.push(id);
      }
      results.push({ invoiceId, invoiceNumber: `RB-${invoice.number.padStart(6, "0")}`, paymentIds });
    }
    await admin.query("COMMIT");
    fixtures.dayIds.push(...days);
    fixtures.visitIds.push(...visits);
    return results;
  } catch (error) {
    await admin.query("ROLLBACK");
    throw error;
  } finally {
    admin.release();
  }
}

beforeEach(async () => {
  fixtures = await createIntegrationFixtures();
  bottles = randomUUID();
  crates = randomUUID();
  const admin = getAdminPool();
  await admin.query(
    `INSERT INTO routebook.products (id, name, unit, price_cents)
     VALUES ($1, $2, 'bottle', 100), ($3, $4, 'crate', 200)`,
    [bottles, `${fixtures.prefix} Bottles`, crates, `${fixtures.prefix} Crates`],
  );
  await admin.query(
    "INSERT INTO routebook.load_items (day_id, product_id, opening_qty) VALUES ($1, $2, 100)",
    [fixtures.dayA, bottles],
  );
});

afterEach(async () => {
  const admin = getAdminPool();
  for (const table of ["payments", "invoice_lines"]) {
    await admin.query(
      `DELETE FROM routebook.${table} WHERE invoice_id IN (
         SELECT id FROM routebook.invoices WHERE visit_id = ANY($1::uuid[])
       )`,
      [fixtures.visitIds],
    );
  }
  await admin.query("DELETE FROM routebook.invoices WHERE visit_id = ANY($1::uuid[])", [fixtures.visitIds]);
  await admin.query("DELETE FROM routebook.load_items WHERE day_id = ANY($1::uuid[])", [fixtures.dayIds]);
  await cleanupIntegrationFixtures(fixtures);
});

function assertTotals(
  data: Pick<CustomerAccount, "signedBalanceCents" | "invoiceOutstandingTotalCents" | "excessPendingReviewTotalCents" | "reviewRequired" | "balanceLabel">,
  signedBalanceCents: string,
  invoiceOutstandingTotalCents: string,
  excessPendingReviewTotalCents = "0",
) {
  expect(data).toMatchObject({
    signedBalanceCents,
    invoiceOutstandingTotalCents,
    excessPendingReviewTotalCents,
    reviewRequired: excessPendingReviewTotalCents !== "0",
    balanceLabel: signedBalanceCents.startsWith("-") ? "excess pending review" : null,
  });
}

describe("P-25 customer balances and account history on PostgreSQL", () => {
  it("traces opening debt, sale and two independent payments through both endpoints (T-15)", async () => {
    const admin = getAdminPool();
    await admin.query(
      `UPDATE routebook.customers
          SET opening_balance_cents = 3000, opening_balance_source = 'Verified paper ledger',
              opening_balance_verified_by = $2, opening_balance_verified_at = $3
        WHERE id = $1`,
      [fixtures.invoiceCustomer, fixtures.supervisor.id, verifiedAt],
    );

    const openingDebt = {
      openingBalanceCents: "3000",
      openingBalanceSource: "Verified paper ledger",
      openingBalanceVerifiedBy: fixtures.supervisor.id,
      openingBalanceVerifiedAt: verifiedAt,
    };
    const opening = await account();
    assertTotals(opening, "3000", "0");
    assertTotals(await balance(), "3000", "0");
    expect(opening).toMatchObject({
      ...openingDebt,
      invoices: [],
      payments: [],
      nextInvoiceCursor: null,
      nextPaymentCursor: null,
    });
    expect(await collectedCash()).toBe("0");

    const invoice = await recordSale();
    const invoiceNumber = `RB-${invoice.number.padStart(6, "0")}`;
    const { rows: [storedInvoice] } = await admin.query<{ createdAt: string }>(
      `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
         FROM routebook.invoices WHERE id = $1`,
      [invoice.id],
    );
    const accountAfterSale = await account();
    assertTotals(accountAfterSale, "5000", "2000");
    assertTotals(await balance(), "5000", "2000");
    expect(accountAfterSale).toMatchObject(openingDebt);
    expect(accountAfterSale.invoices).toEqual([{
      id: invoice.id,
      invoiceNumber,
      createdAt: storedInvoice.createdAt,
      totalCents: "2000",
      paidCents: "0",
      balanceCents: "2000",
      outstandingCents: "2000",
      excessPaymentCents: "0",
      reviewRequired: false,
    }]);

    expect(await json(await pay(driverPost(`/api/invoices/${invoice.id}/payments`, {
      amountCents: "1000",
      expectedInvoiceVersion: 1,
      customerId: fixtures.customerB,
    }), { params: Promise.resolve({ id: invoice.id }) }), 422))
      .toMatchObject({ error: { code: "INVALID_REQUEST" } });
    expect((await account()).payments).toEqual([]);

    const firstPaymentKey = randomUUID();
    const firstPayment = await recordPayment(invoice.id, 1, firstPaymentKey);
    const partial = await account();
    assertTotals(partial, "4000", "1000");
    assertTotals(await balance(), "4000", "1000");
    expect(partial).toMatchObject(openingDebt);
    expect(partial.invoices[0]).toMatchObject({ paidCents: "1000", outstandingCents: "1000" });
    expect(partial.payments).toHaveLength(1);

    const secondPaymentKey = randomUUID();
    expect(secondPaymentKey).not.toBe(firstPaymentKey);
    const secondVersion = firstPayment.data.invoiceVersion;
    expect(secondVersion).toBe(2);
    const secondPayment = await recordPayment(invoice.id, secondVersion, secondPaymentKey);

    const beforeRetries = await account();
    const balanceBeforeRetries = await balance();
    const cashBeforeRetries = await collectedCash();
    assertTotals(beforeRetries, "3000", "0");
    assertTotals(balanceBeforeRetries, "3000", "0");
    expect(beforeRetries).toMatchObject(openingDebt);
    expect(cashBeforeRetries).toBe("2000");
    const paymentsBeforeRetries = await persistedPayments(invoice.id);
    expect(paymentsBeforeRetries.map(({ id }) => id).sort()).toEqual(
      [firstPayment.data.paymentId, secondPayment.data.paymentId].sort(),
    );
    expect(beforeRetries.payments).toEqual(paymentsBeforeRetries.map((payment) => ({ ...payment, invoiceNumber })));

    expect(await recordPayment(invoice.id, 1, firstPaymentKey)).toEqual(firstPayment);
    expect(await recordPayment(invoice.id, secondVersion, secondPaymentKey)).toEqual(secondPayment);
    expect(await persistedPayments(invoice.id)).toEqual(paymentsBeforeRetries);
    expect(await account()).toEqual(beforeRetries);
    expect(await balance()).toEqual(balanceBeforeRetries);
    expect(await collectedCash()).toBe(cashBeforeRetries);

    const settled = await account({}, fixtures.driverA);
    assertTotals(settled, "3000", "0");
    assertTotals(await balance(fixtures.driverA), "3000", "0");
    expect(settled.openingBalanceCents).toBe("3000");
    expect(settled.invoices).toHaveLength(1);
    expect(settled.invoices[0]).toMatchObject({
      id: invoice.id,
      invoiceNumber,
      createdAt: storedInvoice.createdAt,
      totalCents: "2000",
      paidCents: "2000",
      outstandingCents: "0",
    });
    expect(settled.payments).toHaveLength(2);
    expect(new Set(settled.payments.map((payment) => payment.id)).size).toBe(2);
    for (const payment of settled.payments) {
      expect(payment).toMatchObject({
        invoiceId: invoice.id,
        invoiceNumber: settled.invoices[0].invoiceNumber,
        receivedAt: expect.any(String),
        amountCents: "1000",
      });
    }
    for (const field of ["openingBalanceSource", "openingBalanceVerifiedBy", "openingBalanceVerifiedByName", "openingBalanceVerifiedAt"]) {
      expect(settled).not.toHaveProperty(field);
    }
  });

  it("reads closed-day history, separates each excess from unpaid invoices, and pages independently (T-18)", async () => {
    const sameTimestamp = "2025-01-11T10:00:00.123457Z";
    const [older, newer, alsoNewer] = await addClosedInvoices([
      {
        createdAt: historyStart,
        lines: [
          { productId: bottles, quantity: 11, unitPriceCents: "100" },
          { productId: crates, quantity: 2, unitPriceCents: "200" },
        ],
        payments: [
          { amountCents: "1000", receivedAt: sameTimestamp },
          { amountCents: "1000", receivedAt: sameTimestamp },
        ],
      },
      {
        createdAt: sameTimestamp,
        lines: [{ productId: bottles, quantity: 5, unitPriceCents: "100" }],
        payments: [{ amountCents: "300", receivedAt: historyStart }],
      },
      {
        createdAt: sameTimestamp,
        lines: [{ productId: bottles, quantity: 1, unitPriceCents: "100" }],
      },
    ]);
    await getAdminPool().query("UPDATE routebook.products SET price_cents = 300 WHERE id = $1", [bottles]);
    const full = await account({ invoiceLimit: "100", paymentLimit: "100" });
    assertTotals(full, "-200", "300", "500");
    assertTotals(await balance(), "-200", "300", "500");
    const otherAccount = customerAccountResponseSchema.parse(await json(await getReport("account", {
      customerId: fixtures.customerB,
    }))).data;
    assertTotals(otherAccount, "0", "0");
    expect(otherAccount).toMatchObject({
      openingBalanceCents: "0",
      openingBalanceSource: null,
      openingBalanceVerifiedBy: null,
      openingBalanceVerifiedAt: null,
      invoices: [],
      payments: [],
    });
    const invoiceOrder = [newer.invoiceId, alsoNewer.invoiceId].sort().reverse().concat(older.invoiceId);
    const paymentOrder = [...older.paymentIds].sort().reverse().concat(newer.paymentIds);
    expect(full.invoices.map(({ id }) => id)).toEqual(invoiceOrder);
    expect(full.payments.map(({ id }) => id)).toEqual(paymentOrder);
    expect(full.invoices.at(-1)).toMatchObject({
      id: older.invoiceId,
      invoiceNumber: older.invoiceNumber,
      createdAt: historyStart,
      totalCents: "1500",
      paidCents: "2000",
      balanceCents: "-500",
      outstandingCents: "0",
      excessPaymentCents: "500",
      reviewRequired: true,
    });
    expect(full.payments[0]).toMatchObject({ receivedAt: sameTimestamp, invoiceId: older.invoiceId });

    const sizeOne = { invoiceLimit: "1", paymentLimit: "1" };
    const first = await account(sizeOne);
    assertTotals(first, "-200", "300", "500");
    const nextInvoice = first.nextInvoiceCursor!;
    const nextPayment = first.nextPaymentCursor!;
    const invoiceOnly = await account({ ...sizeOne, invoiceCursor: nextInvoice });
    const paymentOnly = await account({ ...sizeOne, paymentCursor: nextPayment });
    expect(invoiceOnly.invoices).toEqual([full.invoices[1]]);
    expect(invoiceOnly.payments).toEqual(first.payments);
    expect(paymentOnly.payments).toEqual([full.payments[1]]);
    expect(paymentOnly.invoices).toEqual(first.invoices);
    const final = await account({
      ...sizeOne,
      invoiceCursor: invoiceOnly.nextInvoiceCursor!,
      paymentCursor: paymentOnly.nextPaymentCursor!,
    });
    assertTotals(final, "-200", "300", "500");
    expect(final.invoices).toEqual([full.invoices[2]]);
    expect(final.payments).toEqual([full.payments[2]]);
    expect(final.nextInvoiceCursor).toBeNull();
    expect(final.nextPaymentCursor).toBeNull();

    expect((await account({}, fixtures.driverA)).invoices).toEqual(full.invoices);
    for (const endpoint of ["balance", "account"] as const) {
      await json(await getReport(endpoint, { actor: fixtures.driverB }), 404);
      await json(await getReport(endpoint, { customerId: randomUUID() }), 404);
    }
    expect(await json(await getReport("account", {
      actor: fixtures.driverB,
      query: new URLSearchParams({ invoiceCursor: "bad" }),
    }), 404)).toMatchObject({ error: { code: "NOT_FOUND" } });
    for (const state of ["PREPARING", "CLOSED"]) {
      await getAdminPool().query("UPDATE routebook.van_days SET state = $1 WHERE id = $2", [state, fixtures.dayA]);
      for (const endpoint of ["balance", "account"] as const) {
        await json(await getReport(endpoint, { actor: fixtures.driverA }), 404);
      }
    }
    expect((await account()).invoices).toEqual(full.invoices);

    await json(await getReport("account", {
      query: new URLSearchParams({ paymentCursor: nextInvoice }),
    }), 422);
    await json(await getReport("account", {
      customerId: fixtures.customerB,
      query: new URLSearchParams({ invoiceCursor: nextInvoice }),
    }), 422);

    await getAdminPool().query(
      `UPDATE routebook.customers
          SET opening_balance_cents = 3000, opening_balance_source = 'Verified paper ledger',
              opening_balance_verified_by = $2, opening_balance_verified_at = $3
        WHERE id = $1`,
      [fixtures.invoiceCustomer, fixtures.supervisor.id, verifiedAt],
    );
    const withOpeningDebt = await account();
    assertTotals(withOpeningDebt, "2800", "300", "500");
    assertTotals(await balance(), "2800", "300", "500");
    expect(withOpeningDebt.openingBalanceCents).toBe("3000");
    expect(withOpeningDebt.invoices).toEqual(full.invoices);
  });

  it("enforces both page limits and keeps totals exact beyond JavaScript safe integers", async () => {
    await addClosedInvoices(Array.from({ length: 101 }, () => ({
      createdAt: historyStart,
      lines: [{ productId: bottles, quantity: 1_000_000, unitPriceCents: "100000000" }],
      payments: [{ amountCents: "1", receivedAt: historyStart }],
    })));
    const defaults = await account();
    const max = await account({ invoiceLimit: "100", paymentLimit: "100" });
    assertTotals(defaults, "10099999999999899", "10099999999999899");
    assertTotals(max, "10099999999999899", "10099999999999899");
    expect(defaults.invoices).toHaveLength(25);
    expect(defaults.payments).toHaveLength(25);
    expect(max.invoices).toHaveLength(100);
    expect(max.payments).toHaveLength(100);
    const remaining = await account({
      invoiceCursor: max.nextInvoiceCursor!,
      paymentCursor: max.nextPaymentCursor!,
    });
    expect(remaining.invoices).toHaveLength(1);
    expect(remaining.payments).toHaveLength(1);
    expect(max.invoices.some(({ id }) => id === remaining.invoices[0].id)).toBe(false);
    expect(max.payments.some(({ id }) => id === remaining.payments[0].id)).toBe(false);
    assertTotals(remaining, "10099999999999899", "10099999999999899");

    for (const query of [
      "invoiceLimit=0", "paymentLimit=101", "invoiceLimit=1.5", "invoiceLimit=1&invoiceLimit=2",
      "invoiceCursor=bad", "paymentCursor=", "customerId=unexpected",
      `invoiceCursor=${encodeCursor({
        customerId: fixtures.invoiceCustomer,
        kind: "invoice",
        id: max.invoices[0].id,
        timestamp: "0000-01-01T00:00:00.000000Z",
      })}`,
    ]) {
      expect(await json(await getReport("account", { query: new URLSearchParams(query) }), 422))
        .toMatchObject({ error: { code: "INVALID_QUERY" } });
    }
  });

  it("reports all historical payments when their sum exceeds the single-payment limit", async () => {
    const amountCents = "5000000000000000";
    const [invoice] = await addClosedInvoices([{
      createdAt: historyStart,
      lines: [{ productId: bottles, quantity: 1, unitPriceCents: "100" }],
      payments: Array.from({ length: 2 }, () => ({ amountCents, receivedAt: historyStart })),
    }]);

    const full = await account();
    assertTotals(full, "-9999999999999900", "0", "9999999999999900");
    assertTotals(await balance(), "-9999999999999900", "0", "9999999999999900");
    expect(full.invoices).toMatchObject([{
      id: invoice.invoiceId,
      totalCents: "100",
      paidCents: "10000000000000000",
      balanceCents: "-9999999999999900",
      outstandingCents: "0",
      excessPaymentCents: "9999999999999900",
      reviewRequired: true,
    }]);
    expect(full.payments).toMatchObject([
      { invoiceId: invoice.invoiceId, amountCents },
      { invoiceId: invoice.invoiceId, amountCents },
    ]);
  });

  it("keeps summary and both pages in one read-only snapshot when a payment commits mid-read", async () => {
    const invoice = await recordSale();
    const pool = {
      async connect() {
        const client = await getRuntimePool().connect();
        return {
          async query(sql: string, values?: unknown[]) {
            const result = await client.query(sql, values);
            if (sql.includes('AS "invoiceBalanceCents"')) {
              expect((await client.query("SHOW transaction_isolation")).rows)
                .toEqual([{ transaction_isolation: "repeatable read" }]);
              expect((await client.query("SHOW transaction_read_only")).rows)
                .toEqual([{ transaction_read_only: "on" }]);
              await recordPayment(invoice.id, 1);
            }
            return result;
          },
          on: client.on.bind(client),
          removeListener: client.removeListener.bind(client),
          release: client.release,
        } as PoolClient;
      },
    };
    const during = await getCustomerAccount(
      fixtures.invoiceCustomer,
      fixtures.supervisor,
      new URLSearchParams(),
      pool,
    );
    assertTotals(during, "2000", "2000");
    expect(during.invoices).toMatchObject([{ paidCents: "0", outstandingCents: "2000" }]);
    expect(during.payments).toEqual([]);

    const after = await account();
    assertTotals(after, "1000", "1000");
    expect(after.invoices).toMatchObject([{ paidCents: "1000", outstandingCents: "1000" }]);
    expect(after.payments).toMatchObject([{ invoiceId: invoice.id, amountCents: "1000" }]);
  });
});
