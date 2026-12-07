import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as sell } from "@/app/api/driver/sales/route";
import { POST as correct } from "@/app/api/invoices/[id]/corrections/route";
import { GET as getInvoice } from "@/app/api/invoices/[id]/route";
import { POST as pay } from "@/app/api/invoices/[id]/payments/route";
import { GET as getReceipt } from "@/app/api/operations/[key]/route";
import { POST as close } from "@/app/api/van-days/[id]/close/route";
import { GET as preview } from "@/app/api/van-days/[id]/reconciliation/route";
import { GET as getCustomerAccount } from "@/app/api/customers/[id]/account/route";
import {
  closeDayResponseSchema,
  reconciliationPreviewResponseSchema,
} from "@/lib/api/contracts/reconciliation";
import { customerAccountResponseSchema } from "@/lib/api/contracts/customer-account";
import { invoiceDetailsResponseSchema } from "@/lib/api/contracts/invoice-details";
import type { StaffProfile, StaffRole } from "@/lib/auth/authorization";
import { closeVanDay, getReconciliation } from "@/lib/reconciliation/postgres-reconciliation";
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

let fixtures: IntegrationFixtures;
let bottles: string;
let crates: string;

const origin = "http://localhost:3000";
const csrfSecret = "routebook-local-postgres-integration-csrf-secret";

function request(path: string, actor: StaffProfile, body?: unknown, key = randomUUID()) {
  setIntegrationActor(actor);
  if (body === undefined) return new NextRequest(origin + path);
  const nonce = randomBytes(32).toString("hex");
  return new NextRequest(origin + path, {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/json",
      "idempotency-key": key,
      cookie: `routebook-csrf=${nonce}`,
      "x-csrf-token": createCsrfToken(actor.id, nonce, csrfSecret),
    },
    body: JSON.stringify(body),
  });
}

function context(id: string) {
  return { params: Promise.resolve({ id }) };
}

async function responseBody(response: Response, status: number) {
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}

async function readPreview(dayId = fixtures.dayA) {
  const response = await preview(
    request(`/api/van-days/${dayId}/reconciliation`, fixtures.supervisor),
    context(dayId),
  );
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  return reconciliationPreviewResponseSchema.parse(await responseBody(response, 200)).data;
}

type CloseBody = {
  expectedRevision: number;
  countedCashCents: string;
  counts: { productId: string; countedQuantity: number }[];
};

function submitClose(body: CloseBody, key = randomUUID(), dayId = fixtures.dayA) {
  return close(request(`/api/van-days/${dayId}/close`, fixtures.supervisor, body, key), context(dayId));
}

function submitSale(visitId: string, productId: string, quantity: number, actor = fixtures.driverA) {
  return sell(request("/api/driver/sales", actor, { visitId, productId, quantity }));
}

async function recordSale(visitId: string, productId: string, quantity: number, actor = fixtures.driverA) {
  const result = await responseBody(await submitSale(visitId, productId, quantity, actor), 201);
  return (result as { data: { invoice: { id: string } } }).data.invoice.id;
}

async function recordPayment(invoiceId: string, amountCents: string, expectedInvoiceVersion: number, actor = fixtures.driverA) {
  const mutation = request(`/api/invoices/${invoiceId}/payments`, actor, {
    amountCents,
    expectedInvoiceVersion,
  });
  await responseBody(await pay(mutation, context(invoiceId)), 201);
}

async function readCustomerAccount(customerId = fixtures.invoiceCustomer) {
  const response = await getCustomerAccount(
    request(`/api/customers/${customerId}/account`, fixtures.supervisor),
    context(customerId),
  );
  return customerAccountResponseSchema.parse(await responseBody(response, 200)).data;
}

async function addLoad(dayId: string, productId: string, quantity: number) {
  await getAdminPool().query(
    "INSERT INTO routebook.load_items (day_id, product_id, opening_qty) VALUES ($1, $2, $3)",
    [dayId, productId, quantity],
  );
}

async function financialState(dayId: string) {
  const { rows: [state] } = await getAdminPool().query(
    `SELECT day.state, day.revision,
            (SELECT count(*)::int FROM routebook.reconciliations WHERE day_id = day.id) AS headers,
            (SELECT count(*)::int FROM routebook.reconciliation_items WHERE day_id = day.id) AS items
       FROM routebook.van_days AS day WHERE day.id = $1`,
    [dayId],
  );
  return state;
}

beforeEach(async () => {
  fixtures = await createIntegrationFixtures();
  bottles = randomUUID();
  crates = randomUUID();
  await getAdminPool().query(
    `INSERT INTO routebook.products (id, name, unit, price_cents)
     VALUES ($1, $2, 'bottle', 100), ($3, $4, 'crate', 200)`,
    [bottles, `${fixtures.prefix} Bottles`, crates, `${fixtures.prefix} Crates`],
  );
  await addLoad(fixtures.dayA, bottles, 100);
});

afterEach(async () => {
  const admin = getAdminPool();
  const { dayIds } = fixtures;
  for (const table of ["reconciliation_items", "reconciliations", "load_items"]) {
    await admin.query(`DELETE FROM routebook.${table} WHERE day_id = ANY($1::uuid[])`, [dayIds]);
  }
  for (const table of ["invoice_corrections", "payments", "invoice_lines"]) {
    await admin.query(
      `DELETE FROM routebook.${table} WHERE invoice_id IN (
         SELECT invoice.id FROM routebook.invoices AS invoice
         JOIN routebook.visits AS visit ON visit.id = invoice.visit_id
         WHERE visit.day_id = ANY($1::uuid[])
       )`,
      [dayIds],
    );
  }
  await admin.query(
    `DELETE FROM routebook.invoices WHERE visit_id IN (
       SELECT id FROM routebook.visits WHERE day_id = ANY($1::uuid[])
     )`,
    [dayIds],
  );
  await admin.query("DELETE FROM routebook.visits WHERE day_id = ANY($1::uuid[])", [dayIds]);
  await cleanupIntegrationFixtures(fixtures);
});

describe("P-29 invoice corrections on PostgreSQL", () => {
  it("meets the T-04 paid correction totals and preserves payment and customer balance state", async () => {
    const admin = getAdminPool();
    const productId = randomUUID();
    await admin.query(
      "INSERT INTO routebook.products (id, name, unit, price_cents) VALUES ($1, $2, 'unit', 500)",
      [productId, `${fixtures.prefix} T04 Product`],
    );
    await addLoad(fixtures.dayA, productId, 100);
    const invoiceId = await recordSale(fixtures.invoiceVisit, productId, 10);
    await recordPayment(invoiceId, "3000", 1);

    const { rows: [line] } = await admin.query<{ id: string }>(
      "SELECT id FROM routebook.invoice_lines WHERE invoice_id = $1",
      [invoiceId],
    );
    const paymentsBefore = (await admin.query(
      "SELECT id, amount_cents::text AS amount_cents, received_by FROM routebook.payments WHERE invoice_id = $1 ORDER BY id",
      [invoiceId],
    )).rows;
    const { rows: [dayBefore] } = await admin.query<{ revision: number }>(
      "SELECT revision FROM routebook.van_days WHERE id = $1",
      [fixtures.dayA],
    );
    const reason = "Correct the overstated delivered quantity";
    const response = await correct(request(`/api/invoices/${invoiceId}/corrections`, fixtures.supervisor, {
      lineId: line.id,
      newQuantity: 8,
      expectedInvoiceVersion: 2,
      reason,
    }), context(invoiceId));
    const result = await responseBody(response, 200) as {
      data: {
        correctionId: string;
        invoiceVersion: number;
        invoiceTotalCents: string;
        invoiceBalanceCents: string;
        outstandingCents: string;
        availableQuantity: number;
        totalPaidCents: string;
        excessPaymentCents: string;
        reviewRequired: boolean;
      };
    };

    expect(result.data).toMatchObject({
      invoiceVersion: 3,
      invoiceTotalCents: "4000",
      invoiceBalanceCents: "1000",
      outstandingCents: "1000",
      availableQuantity: 92,
      totalPaidCents: "3000",
      excessPaymentCents: "0",
      reviewRequired: false,
    });
    const { rows: [saved] } = await admin.query<{
      version: number;
      quantity: number;
      unit_price_cents: string;
      revision: number;
    }>(
      `SELECT invoice.version, line.quantity, line.unit_price_cents::text,
              day.revision
         FROM routebook.invoices AS invoice
         JOIN routebook.invoice_lines AS line ON line.invoice_id = invoice.id
         JOIN routebook.visits AS visit ON visit.id = invoice.visit_id
         JOIN routebook.van_days AS day ON day.id = visit.day_id
        WHERE invoice.id = $1`,
      [invoiceId],
    );
    expect(saved).toMatchObject({ version: 3, quantity: 8, unit_price_cents: "500", revision: dayBefore.revision + 1 });
    expect((await admin.query(
      "SELECT id, amount_cents::text AS amount_cents, received_by FROM routebook.payments WHERE invoice_id = $1 ORDER BY id",
      [invoiceId],
    )).rows).toEqual(paymentsBefore);

    const corrections = (await admin.query(
      `SELECT actor_id, old_qty, new_qty, reason, resulting_version
         FROM routebook.invoice_corrections WHERE invoice_id = $1`,
      [invoiceId],
    )).rows;
    expect(corrections).toEqual([{
      actor_id: fixtures.supervisor.id,
      old_qty: 10,
      new_qty: 8,
      reason,
      resulting_version: 3,
    }]);
    const account = await readCustomerAccount();
    expect(account).toMatchObject({
      signedBalanceCents: "1000",
      invoiceOutstandingTotalCents: "1000",
      excessPendingReviewTotalCents: "0",
      reviewRequired: false,
      invoices: [expect.objectContaining({
        id: invoiceId,
        totalCents: "4000",
        paidCents: "3000",
        outstandingCents: "1000",
        excessPaymentCents: "0",
        reviewRequired: false,
      })],
      payments: [expect.objectContaining({ invoiceId, amountCents: "3000" })],
    });
  });

  it("meets T-11 excess review, replays the exact correction once, and recovers its supervisor receipt", async () => {
    const admin = getAdminPool();
    const invoiceId = await recordSale(fixtures.invoiceVisit, bottles, 20);
    await recordPayment(invoiceId, "2000", 1);

    async function readInvoiceDetails() {
      const response = await getInvoice(request(`/api/invoices/${invoiceId}`, fixtures.supervisor), context(invoiceId));
      return invoiceDetailsResponseSchema.parse(await responseBody(response, 200)).data;
    }

    async function readPaymentRows() {
      const { rows } = await admin.query(
        `SELECT id, invoice_id, amount_cents::text AS amount_cents, received_by, received_at::text
           FROM routebook.payments WHERE invoice_id = $1 ORDER BY id`,
        [invoiceId],
      );
      return rows;
    }

    const paymentsBeforeCorrection = await readPaymentRows();
    expect(paymentsBeforeCorrection).toMatchObject([{
      id: expect.any(String),
      invoice_id: invoiceId,
      amount_cents: "2000",
      received_by: fixtures.driverA.id,
      received_at: expect.any(String),
    }]);
    const invoiceBeforeCorrection = await readInvoiceDetails();
    expect(invoiceBeforeCorrection).toMatchObject({
      vanDay: { state: "OPEN" },
      lines: [{ quantity: 20, unitPriceCents: "100", lineTotalCents: "2000" }],
      totals: {
        totalCents: "2000", paidCents: "2000", outstandingCents: "0", excessPaymentCents: "0", reviewRequired: false,
      },
    });
    const previewBeforeCorrection = await readPreview();
    expect(previewBeforeCorrection).toMatchObject({
      expectedCashCents: "2000",
      reviewRequired: false,
      products: [{ productId: bottles, openingQuantity: 100, soldQuantity: 20, expectedQuantity: 80 }],
    });
    expect(previewBeforeCorrection.customers).toContainEqual(expect.objectContaining({
      customerId: fixtures.invoiceCustomer, openingBalanceCents: "0", signedBalanceCents: "0",
    }));

    const reason = "Correct the overstated delivered quantity";
    const input = {
      lineId: invoiceBeforeCorrection.lines[0].id,
      newQuantity: 15,
      expectedInvoiceVersion: 2,
      reason,
    };
    const key = randomUUID();
    const firstResponse = await correct(
      request(`/api/invoices/${invoiceId}/corrections`, fixtures.supervisor, input, key),
      context(invoiceId),
    );
    const firstBody = await responseBody(firstResponse, 200);
    expect(firstBody).toMatchObject({
      success: true,
      data: {
        invoiceVersion: 3,
        invoiceTotalCents: "1500",
        invoiceBalanceCents: "-500",
        outstandingCents: "0",
        availableQuantity: 85,
        totalPaidCents: "2000",
        excessPaymentCents: "500",
        reviewRequired: true,
      },
    });

    const snapshot = async () => {
      const { rows } = await admin.query<{
        version: number;
        quantity: number;
        revision: number;
        paid_cents: string;
        correction_count: number;
        available_quantity: string;
      }>(
        `SELECT invoice.version, line.quantity, day.revision,
                (SELECT COALESCE(SUM(payment.amount_cents), 0)::text
                   FROM routebook.payments AS payment WHERE payment.invoice_id = invoice.id) AS paid_cents,
                (SELECT count(*)::int FROM routebook.invoice_corrections AS correction
                  WHERE correction.invoice_id = invoice.id) AS correction_count,
                (load.opening_qty - (SELECT COALESCE(SUM(sold.quantity), 0)
                   FROM routebook.visits AS sold_visit
                   JOIN routebook.invoices AS sold_invoice ON sold_invoice.visit_id = sold_visit.id
                   JOIN routebook.invoice_lines AS sold ON sold.invoice_id = sold_invoice.id
                  WHERE sold_visit.day_id = day.id AND sold.product_id = line.product_id)) AS available_quantity
           FROM routebook.invoices AS invoice
           JOIN routebook.invoice_lines AS line ON line.invoice_id = invoice.id
           JOIN routebook.visits AS visit ON visit.id = invoice.visit_id
           JOIN routebook.van_days AS day ON day.id = visit.day_id
           JOIN routebook.load_items AS load ON load.day_id = day.id AND load.product_id = line.product_id
          WHERE invoice.id = $1`,
        [invoiceId],
      );
      return rows;
    };
    const stateAfterCorrection = await snapshot();
    expect(stateAfterCorrection).toMatchObject([{
      version: 3,
      quantity: 15,
      revision: expect.any(Number),
      paid_cents: "2000",
      correction_count: 1,
      available_quantity: "85",
    }]);
    const paymentsAfterCorrection = await readPaymentRows();
    expect(paymentsAfterCorrection).toHaveLength(1);
    expect(paymentsAfterCorrection[0]).toMatchObject({ amount_cents: "2000", received_by: fixtures.driverA.id });
    expect(paymentsAfterCorrection).toEqual(paymentsBeforeCorrection);
    const history = (await admin.query(
      `SELECT actor_id, old_qty, new_qty, reason, resulting_version
         FROM routebook.invoice_corrections WHERE invoice_id = $1`,
      [invoiceId],
    )).rows;
    expect(history).toEqual([{
      actor_id: fixtures.supervisor.id,
      old_qty: 20,
      new_qty: 15,
      reason,
      resulting_version: 3,
    }]);
    const invoiceAfterCorrection = await readInvoiceDetails();
    expect(invoiceAfterCorrection).toMatchObject({
      invoice: { id: invoiceId, version: 3 },
      lines: [{ id: input.lineId, quantity: 15, unitPriceCents: "100", lineTotalCents: "1500" }],
      totals: {
        totalCents: "1500", paidCents: "2000", outstandingCents: "0", excessPaymentCents: "500", reviewRequired: true,
      },
      corrections: [{ oldQuantity: 20, newQuantity: 15, reason }],
    });
    expect(invoiceAfterCorrection.payments).toEqual(invoiceBeforeCorrection.payments);
    const accountAfterCorrection = await readCustomerAccount();
    expect(accountAfterCorrection).toMatchObject({
      openingBalanceCents: "0",
      signedBalanceCents: "-500",
      invoiceOutstandingTotalCents: "0",
      excessPendingReviewTotalCents: "500",
      reviewRequired: true,
      balanceLabel: "excess pending review",
      invoices: [expect.objectContaining({
        id: invoiceId,
        totalCents: "1500",
        paidCents: "2000",
        outstandingCents: "0",
        excessPaymentCents: "500",
        reviewRequired: true,
      })],
      payments: [expect.objectContaining({ id: paymentsBeforeCorrection[0].id, invoiceId, amountCents: "2000" })],
    });
    const previewAfterCorrection = await readPreview();
    expect(previewAfterCorrection).toMatchObject({
      status: "PREVIEW",
      expectedCashCents: "2000",
      reviewRequired: true,
      products: [{ productId: bottles, openingQuantity: 100, soldQuantity: 15, expectedQuantity: 85 }],
    });
    expect(previewAfterCorrection.customers).toContainEqual(expect.objectContaining({
      customerId: fixtures.invoiceCustomer,
      openingBalanceCents: "0",
      invoiceTotalCents: "1500",
      paidCents: "2000",
      signedBalanceCents: "-500",
      invoiceOutstandingTotalCents: "0",
      excessPendingReviewTotalCents: "500",
      reviewRequired: true,
    }));

    const retryResponse = await correct(
      request(`/api/invoices/${invoiceId}/corrections`, fixtures.supervisor, input, key),
      context(invoiceId),
    );
    expect(await responseBody(retryResponse, 200)).toEqual(firstBody);
    expect(await snapshot()).toEqual(stateAfterCorrection);
    expect(await readPaymentRows()).toEqual(paymentsAfterCorrection);
    expect((await admin.query(
      "SELECT actor_id, old_qty, new_qty, reason, resulting_version FROM routebook.invoice_corrections WHERE invoice_id = $1",
      [invoiceId],
    )).rows).toEqual(history);
    expect(await readInvoiceDetails()).toEqual(invoiceAfterCorrection);
    expect(await readCustomerAccount()).toEqual(accountAfterCorrection);
    expect(await readPreview()).toEqual(previewAfterCorrection);

    const receiptContext = { params: Promise.resolve({ key }) };
    const otherActorReceipt = await getReceipt(request(`/api/operations/${key}`, fixtures.driverB), receiptContext);
    expect(otherActorReceipt.status).toBe(404);
    expect(await responseBody(otherActorReceipt, 404)).toMatchObject({ error: { code: "OPERATION_NOT_FOUND" } });
    setIntegrationActor(fixtures.supervisor);
    const ownReceipt = await getReceipt(request(`/api/operations/${key}`, fixtures.supervisor), receiptContext);
    expect(await responseBody(ownReceipt, 200)).toMatchObject({
      success: true,
      data: { requestKey: key, methodRoute: "POST /api/invoices/{id}/corrections", originalStatus: 200, originalResponse: firstBody },
    });

    await responseBody(await submitClose({
      expectedRevision: previewAfterCorrection.vanDay.revision,
      countedCashCents: "2000",
      counts: [{ productId: bottles, countedQuantity: 85 }],
    }), 201);
    const saved = await readPreview();
    expect(saved).toMatchObject({
      vanDay: { id: fixtures.dayA, state: "CLOSED" },
      status: "SAVED",
      expectedCashCents: "2000",
      countedCashCents: "2000",
      cashDifferenceCents: "0",
      reviewRequired: true,
      products: [{
        productId: bottles, openingQuantity: 100, soldQuantity: 15, expectedQuantity: 85, countedQuantity: 85, differenceQuantity: 0,
      }],
    });
    expect(saved.customers).toEqual(previewAfterCorrection.customers);
    expect(await readCustomerAccount()).toEqual(accountAfterCorrection);
    expect(await readInvoiceDetails()).toEqual({
      ...invoiceAfterCorrection,
      vanDay: { ...invoiceAfterCorrection.vanDay, state: "CLOSED" },
    });
    expect(await readPaymentRows()).toEqual(paymentsBeforeCorrection);
  });
});

describe("P-24 closing on PostgreSQL", () => {
  it.each([
    { countedQuantity: 85, countedCashCents: "1500", differenceQuantity: 0, differenceCents: "0" },
    { countedQuantity: 84, countedCashCents: "1300", differenceQuantity: -1, differenceCents: "-200" },
  ])("saves corrected stock and $countedCashCents counted cents with unchanged customer debt (T-10)", async ({
    countedQuantity, countedCashCents, differenceQuantity, differenceCents,
  }) => {
    const admin = getAdminPool();
    await admin.query(
      `UPDATE routebook.customers SET opening_balance_cents = 3000,
         opening_balance_source = 'Verified paper ledger', opening_balance_verified_by = $2,
         opening_balance_verified_at = now() WHERE id = $1`,
      [fixtures.invoiceCustomer, fixtures.supervisor.id],
    );
    const { rows: [history] } = await admin.query<{ id: string }>(
      `UPDATE routebook.visits SET customer_id = $2 WHERE day_id = $1 RETURNING id`,
      [fixtures.dayB, fixtures.invoiceCustomer],
    );
    await addLoad(fixtures.dayB, bottles, 10);
    const olderInvoice = await recordSale(history.id, bottles, 10, fixtures.driverB);
    await recordPayment(olderInvoice, "300", 1, fixtures.driverB);
    const oldDay = await readPreview(fixtures.dayB);
    await responseBody(await submitClose({
      expectedRevision: oldDay.vanDay.revision,
      countedCashCents: "300",
      counts: [{ productId: bottles, countedQuantity: 0 }],
    }, randomUUID(), fixtures.dayB), 201);

    await addLoad(fixtures.dayA, crates, 1);
    await recordSale(fixtures.visitA, crates, 1);
    const invoiceId = await recordSale(fixtures.invoiceVisit, bottles, 20);
    await recordPayment(invoiceId, "700", 1);
    await recordPayment(invoiceId, "800", 2);
    const { rows: [line] } = await admin.query<{ id: string }>(
      "SELECT id FROM routebook.invoice_lines WHERE invoice_id = $1",
      [invoiceId],
    );
    await responseBody(await correct(request(`/api/invoices/${invoiceId}/corrections`, fixtures.supervisor, {
      lineId: line.id,
      newQuantity: 15,
      expectedInvoiceVersion: 3,
      reason: "Corrected the recorded bottle quantity",
    }), context(invoiceId)), 200);

    const before = await readPreview();
    expect(before).toMatchObject({
      status: "PREVIEW",
      expectedCashCents: "1500",
      countedCashCents: null,
      cashDifferenceCents: null,
      products: [
        { productId: bottles, soldQuantity: 15, expectedQuantity: 85, countedQuantity: null },
        { productId: crates, expectedQuantity: 0, countedQuantity: null },
      ],
    });
    expect(before.customers).toContainEqual(expect.objectContaining({
      customerId: fixtures.invoiceCustomer,
      openingBalanceCents: "3000",
      invoiceTotalCents: "2500",
      paidCents: "1800",
      signedBalanceCents: "3700",
      invoiceOutstandingTotalCents: "700",
      reviewRequired: false,
    }));

    const invoiceQuery = `SELECT invoice.version, line.quantity, line.unit_price_cents,
      (SELECT jsonb_agg(to_jsonb(payment) ORDER BY payment.id)
         FROM routebook.payments AS payment WHERE payment.invoice_id = invoice.id) AS payments
       FROM routebook.invoices AS invoice JOIN routebook.invoice_lines AS line ON line.invoice_id = invoice.id
       WHERE invoice.id = $1`;
    const beforeClose = (await admin.query(invoiceQuery, [invoiceId])).rows;
    const key = randomUUID();
    const body = {
      expectedRevision: before.vanDay.revision,
      countedCashCents,
      counts: [
        { productId: crates, countedQuantity: 0 },
        { productId: bottles.toUpperCase(), countedQuantity },
      ],
    };
    const first = await submitClose(body, key);
    expect(first.headers.get("Idempotency-Replayed")).toBe("false");
    const closed = closeDayResponseSchema.parse(await responseBody(first, 201));
    expect(closed.data).toMatchObject({
      vanDay: { state: "CLOSED", revision: before.vanDay.revision + 1 },
      cash: { expectedCents: "1500", countedCents: countedCashCents, differenceCents },
      products: [
        { productId: bottles, expectedQuantity: 85, countedQuantity, differenceQuantity },
        { productId: crates, expectedQuantity: 0, countedQuantity: 0, differenceQuantity: 0 },
      ],
    });

    const replay = await submitClose(body, key);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect(await responseBody(replay, 201)).toEqual(closed);
    const reordered = await submitClose({ ...body, counts: [...body.counts].reverse() }, key);
    expect(reordered.headers.get("Idempotency-Replayed")).toBe("true");
    expect(await responseBody(reordered, 201)).toEqual(closed);
    expect(await responseBody(await submitClose({ ...body, countedCashCents: "0" }, key), 409))
      .toMatchObject({ error: { code: "KEY_REUSED" } });
    expect(await responseBody(await submitClose(body), 409))
      .toMatchObject({ error: { code: "DAY_CLOSED" } });

    const saved = await readPreview();
    expect(saved).toMatchObject({
      status: "SAVED",
      expectedCashCents: "1500",
      countedCashCents,
      cashDifferenceCents: differenceCents,
      products: closed.data.products,
    });
    expect(saved.customers).toEqual(before.customers);
    expect((await admin.query(invoiceQuery, [invoiceId])).rows).toEqual(beforeClose);
    expect(await financialState(fixtures.dayA)).toEqual({
      state: "CLOSED", revision: before.vanDay.revision + 1, headers: 1, items: 2,
    });
    const receiptPath = `/api/operations/${key}`;
    const receiptContext = { params: Promise.resolve({ key }) };
    expect(await responseBody(await getReceipt(request(receiptPath, fixtures.supervisor), receiptContext), 200))
      .toMatchObject({ data: { originalStatus: 201, originalResponse: closed } });
    await responseBody(await getReceipt(request(receiptPath, fixtures.driverA), receiptContext), 404);
  });

  it("keeps excess under review after a close with multiple invoice lines and payments", async () => {
    await addLoad(fixtures.dayA, crates, 2);
    const invoice = await recordSale(fixtures.invoiceVisit, bottles, 20);
    const admin = getAdminPool();
    const { rows: [bottleLine] } = await admin.query<{ id: string }>(
      "SELECT id FROM routebook.invoice_lines WHERE invoice_id = $1", [invoice],
    );
    await admin.query(
      `INSERT INTO routebook.invoice_lines (invoice_id, product_id, quantity, unit_price_cents)
       VALUES ($1, $2, 1, 200)`,
      [invoice, crates],
    );
    await recordPayment(invoice, "1000", 1);
    await recordPayment(invoice, "1200", 2);
    await responseBody(await correct(request(`/api/invoices/${invoice}/corrections`, fixtures.supervisor, {
      lineId: bottleLine.id,
      newQuantity: 15,
      expectedInvoiceVersion: 3,
      reason: "Corrected the recorded bottle quantity",
    }), context(invoice)), 200);

    const before = await readPreview();
    const flagged = {
      customerId: fixtures.invoiceCustomer,
      invoiceTotalCents: "1700",
      paidCents: "2200",
      signedBalanceCents: "-500",
      invoiceOutstandingTotalCents: "0",
      excessPendingReviewTotalCents: "500",
      reviewRequired: true,
    };
    expect(before.expectedCashCents).toBe("2200");
    expect(before.reviewRequired).toBe(true);
    expect(before.customers).toContainEqual(expect.objectContaining(flagged));
    await responseBody(await submitClose({
      expectedRevision: before.vanDay.revision,
      countedCashCents: "2200",
      counts: [{ productId: bottles, countedQuantity: 85 }, { productId: crates, countedQuantity: 1 }],
    }), 201);
    expect(await readPreview()).toMatchObject({
      status: "SAVED",
      expectedCashCents: "2200",
      reviewRequired: true,
      customers: expect.arrayContaining([expect.objectContaining(flagged)]),
    });
  });

  it("rejects unauthorized calls, incomplete counts and stale previews before saving", async () => {
    await addLoad(fixtures.dayA, crates, 1);
    const before = await readPreview();
    const dayId = fixtures.dayA;
    const body = {
      expectedRevision: before.vanDay.revision,
      countedCashCents: "0",
      counts: [{ productId: bottles, countedQuantity: 100 }, { productId: crates, countedQuantity: 1 }],
    };
    const closePath = `/api/van-days/${dayId}/close`;
    const previewPath = `/api/van-days/${dayId}/reconciliation`;
    await responseBody(await close(request(closePath, fixtures.driverA, body), context(dayId)), 403);
    await responseBody(await preview(request(previewPath, fixtures.driverA), context(dayId)), 403);
    const key = randomUUID();
    for (const counts of [
      body.counts.slice(0, 1),
      [...body.counts, { productId: randomUUID(), countedQuantity: 0 }],
      [{ productId: randomUUID(), countedQuantity: 100 }, body.counts[1]],
      [body.counts[0], { productId: bottles.toUpperCase(), countedQuantity: 100 }],
    ]) {
      expect(await responseBody(await submitClose({ ...body, counts }, key), 422))
        .toMatchObject({ error: { code: "INCOMPLETE_COUNTS" } });
    }

    await recordSale(fixtures.invoiceVisit, bottles, 1);
    expect(await responseBody(await submitClose(body, key), 409))
      .toMatchObject({ error: { code: "STALE_REVISION" } });
    expect(await financialState(dayId)).toEqual({
      state: "OPEN", revision: body.expectedRevision + 1, headers: 0, items: 0,
    });
    const fields = await readPreview();
    await responseBody(await submitClose({ ...body, expectedRevision: fields.vanDay.revision }, key), 201);
  });

  it("rolls back the header, items, state and receipt when an item insert fails", async () => {
    const before = await readPreview();
    const key = randomUUID();
    await expect(closeVanDay(fixtures.supervisor.id, {
      vanDayId: fixtures.dayA,
      idempotencyKey: key,
      expectedRevision: before.vanDay.revision,
      countedCashCents: 0n,
      counts: [{ productId: bottles, countedQuantity: 1_000_001 }],
    })).rejects.toMatchObject({ code: "23514" });
    expect(await financialState(fixtures.dayA)).toEqual({
      state: "OPEN", revision: before.vanDay.revision, headers: 0, items: 0,
    });
    const receipt = await getAdminPool().query(
      "SELECT 1 FROM routebook.operations WHERE actor_id = $1 AND request_key = $2",
      [fixtures.supervisor.id, key],
    );
    expect(receipt.rowCount).toBe(0);
    await responseBody(await submitClose({
      expectedRevision: before.vanDay.revision,
      countedCashCents: "0",
      counts: [{ productId: bottles, countedQuantity: 100 }],
    }, key), 201);
  });

  it("keeps stock, cash, balances and revision in the same read-only snapshot", async () => {
    const initial = await readPreview();
    const pool = {
      async connect() {
        const client = await getRuntimePool().connect();
        return {
          async query(sql: string, values?: unknown[]) {
            const result = await client.query(sql, values);
            if (sql.startsWith("SELECT id::text, van_code")) {
              expect((await client.query("SHOW transaction_isolation")).rows)
                .toEqual([{ transaction_isolation: "repeatable read" }]);
              expect((await client.query("SHOW transaction_read_only")).rows)
                .toEqual([{ transaction_read_only: "on" }]);
              const invoice = await recordSale(fixtures.invoiceVisit, bottles, 15);
              await recordPayment(invoice, "1000", 1);
            }
            return result;
          },
          release: client.release,
        } as PoolClient;
      },
    };

    const during = await getReconciliation({ vanDayId: fixtures.dayA, pool });
    expect(during.vanDay.revision).toBe(initial.vanDay.revision);
    expect(during.products[0].expectedQuantity).toBe(100);
    expect(during.expectedCashCents).toBe(0n);
    expect(during.customers).toContainEqual(expect.objectContaining({
      customerId: fixtures.invoiceCustomer, signedBalanceCents: 0n,
    }));

    expect(await readPreview()).toMatchObject({
      vanDay: { revision: initial.vanDay.revision + 2 },
      products: [{ expectedQuantity: 85 }],
      expectedCashCents: "1000",
      customers: expect.arrayContaining([expect.objectContaining({
        customerId: fixtures.invoiceCustomer, signedBalanceCents: "500",
      })]),
    });
  });

  it.each(["sale", "close"] as const)("serializes close and sale when %s queues first (T-09)", async (first) => {
    const before = await readPreview();
    const blocker = await getAdminPool().connect();
    const submit = {
      close: () => submitClose({
        expectedRevision: before.vanDay.revision,
        countedCashCents: "0",
        counts: [{ productId: bottles, countedQuantity: 100 }],
      }),
      sale: () => submitSale(fixtures.invoiceVisit, bottles, 15),
    };
    const second = first === "close" ? "sale" : "close";
    const pending: Promise<Response>[] = [];
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM routebook.van_days WHERE id = $1 FOR UPDATE", [fixtures.dayA]);
      pending.push(submit[first]());
      await waitForDayLockWaiters(1);
      pending.push(submit[second]());
      await waitForDayLockWaiters(2);
    } finally {
      try {
        await blocker.query("ROLLBACK");
      } finally {
        blocker.release();
        await Promise.allSettled(pending);
      }
    }

    const [winner, loser] = await Promise.all(pending);
    await responseBody(winner, 201);
    expect(await responseBody(loser, 409)).toMatchObject({
      error: { code: first === "sale" ? "STALE_REVISION" : "VAN_DAY_NOT_OPEN" },
    });
    const closed = first === "close";
    const after = await readPreview();
    expect(after).toMatchObject({
      vanDay: { state: closed ? "CLOSED" : "OPEN", revision: before.vanDay.revision + 1 },
      products: [{ expectedQuantity: closed ? 100 : 85 }],
    });
    expect(await financialState(fixtures.dayA)).toMatchObject({
      headers: closed ? 1 : 0, items: closed ? 1 : 0,
    });
  });

  it("persists aggregate cash past the single-payment cap and keeps a large day's receipt bounded", async () => {
    const admin = getAdminPool();
    await admin.query(
      `INSERT INTO routebook.products (name, unit, price_cents)
       SELECT $1 || ' High value ' || i, 'unit', 100000000 FROM generate_series(1, 51) AS i`,
      [fixtures.prefix],
    );
    const { rows: products } = await admin.query<{ id: string }>(
      "SELECT id FROM routebook.products WHERE name LIKE $1 ORDER BY name",
      [`${fixtures.prefix} High value %`],
    );
    await admin.query(
      `INSERT INTO routebook.load_items (day_id, product_id, opening_qty)
       SELECT $1, id, 1000000 FROM unnest($2::uuid[]) AS id`,
      [fixtures.dayA, products.map((product) => product.id)],
    );
    const invoiceIds = [randomUUID(), randomUUID()];
    await admin.query(
      `WITH invoices AS (
         INSERT INTO routebook.invoices (id, visit_id, created_by)
         VALUES ($1, $2, $5), ($3, $4, $5) RETURNING id
       )
       INSERT INTO routebook.invoice_lines (invoice_id, product_id, quantity, unit_price_cents)
       SELECT invoices.id, products.id, 1000000, 100000000
         FROM unnest($6::uuid[]) WITH ORDINALITY AS products(id, position)
         JOIN invoices ON invoices.id = CASE WHEN position <= 50 THEN $1::uuid ELSE $3::uuid END`,
      [invoiceIds[0], fixtures.visitA, invoiceIds[1], fixtures.invoiceVisit,
        fixtures.driverA.id, products.map((product) => product.id)],
    );
    await recordPayment(invoiceIds[0], "5000000000000000", 1);
    await recordPayment(invoiceIds[1], "100000000000000", 1);
    await admin.query(
      `WITH added AS (
         INSERT INTO routebook.customers (name, location)
         SELECT $1 || ' ' || repeat('X', 100) || i, 'Fixture'
         FROM generate_series(1, 250) AS i RETURNING id
       )
       INSERT INTO routebook.visits (day_id, customer_id, position)
       SELECT $2, id, 3 + row_number() OVER (ORDER BY id) FROM added`,
      [fixtures.prefix, fixtures.dayA],
    );

    const before = await readPreview();
    expect(before.expectedCashCents).toBe("5100000000000000");
    expect(before.customers).toHaveLength(253);
    const key = randomUUID();
    const body = {
      expectedRevision: before.vanDay.revision,
      countedCashCents: "5000000000000000",
      counts: [{ productId: bottles, countedQuantity: 100 },
        ...products.map(({ id }) => ({ productId: id, countedQuantity: 0 }))],
    };
    const result = await responseBody(await submitClose(body, key), 201);
    expect(result).toMatchObject({ data: { cash: {
      expectedCents: "5100000000000000", countedCents: "5000000000000000",
      differenceCents: "-100000000000000",
    } } });
    expect(await responseBody(await submitClose(body, key), 201)).toEqual(result);
    expect(await readPreview()).toMatchObject({
      status: "SAVED", expectedCashCents: "5100000000000000",
    });
  });
});

async function waitForDayLockWaiters(expected: number) {
  await expect.poll(async () => {
    const { rows: [result] } = await getAdminPool().query<{ count: number }>(
      `SELECT count(*)::int AS count FROM pg_stat_activity
        WHERE usename = 'routebook_test_user' AND wait_event_type = 'Lock'
          AND query LIKE 'SELECT id, state, revision%FROM routebook.van_days%FOR UPDATE'`,
    );
    return result.count;
  }, { timeout: 1300, interval: 15 }).toBe(expected);
}
