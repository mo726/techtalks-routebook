
import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as pay } from "@/app/api/invoices/[id]/payments/route";
import { GET as getOperation } from "@/app/api/operations/[key]/route";
import { POST as sell } from "@/app/api/driver/sales/route";
import type { StaffProfile, StaffRole } from "@/lib/auth/authorization";
import { createCsrfToken } from "@/lib/security/csrf";

import { getIntegrationActor, setIntegrationActor } from "./auth-context";
import {
  cleanupIntegrationFixtures,
  createIntegrationFixtures,
  getAdminPool,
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
      return access.ok
        ? access
        : {
            ok: false as const,
            response: NextResponse.json(
              { error: { code: access.code } },
              { status: access.status },
            ),
          };
    },
  };
});

const origin = "http://localhost:3000";
const csrfSecret = "routebook-local-postgres-integration-csrf-secret";

let fixtures: IntegrationFixtures;
let productId: string;
let invoiceId: string;

type RequestOptions = {
  actor?: StaffProfile;
  key?: string | null;
  csrf?: boolean;
};

function mutation(
  path: string,
  body: unknown,
  {
    actor = fixtures.driverA,
    key = randomUUID(),
    csrf = true,
  }: RequestOptions = {},
) {
  setIntegrationActor(actor);

  const headers = new Headers({
    origin,
    "content-type": "application/json",
  });

  if (key !== null) {
    headers.set("idempotency-key", key);
  }

  if (csrf) {
    const nonce = randomBytes(32).toString("hex");
    headers.set("cookie", `routebook-csrf=${nonce}`);
    headers.set("x-csrf-token", createCsrfToken(actor.id, nonce, csrfSecret));
  }

  return new NextRequest(origin + path, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

async function json(response: Response, status: number): Promise<unknown> {
  const body: unknown = await response.json();

  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(response.headers.get("cache-control")).toBe("private, no-store");

  return body;
}

async function createInvoice() {
  const response = await sell(
    mutation(
      "/api/driver/sales",
      {
        visitId: fixtures.invoiceVisit,
        productId,
        quantity: 4,
      },
    ),
  );

  const body = await json(response, 201) as {
    success: true;
    data: { invoice: { id: string } };
  };

  invoiceId = body.data.invoice.id;
}

function paymentRequest(key: string, amountCents = "1500") {
  return pay(
    mutation(
      `/api/invoices/${invoiceId}/payments`,
      {
        amountCents,
        expectedInvoiceVersion: 1,
      },
      { actor: fixtures.driverA, key },
    ),
    params(invoiceId),
  );
}

async function operationReceipt(key: string, actor = fixtures.driverA) {
  setIntegrationActor(actor);

  return getOperation(
    new NextRequest(`${origin}/api/operations/${key}`),
    { params: Promise.resolve({ key }) },
  );
}

async function persistedPayments() {
  const { rows } = await getAdminPool().query<{
    id: string;
    amount_cents: string;
    received_by: string;
  }>(
    `SELECT id, amount_cents::text, received_by
       FROM routebook.payments
      WHERE invoice_id = $1`,
    [invoiceId],
  );

  return rows;
}

async function dayCash() {
  const { rows: [day] } = await getAdminPool().query<{
    cash: string;
    payments: number;
  }>(
    `SELECT
       COALESCE(SUM(payment.amount_cents), 0)::text AS cash,
       count(payment.id)::int AS payments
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

beforeEach(async () => {
  fixtures = await createIntegrationFixtures();

  productId = randomUUID();
  invoiceId = "";

  const admin = getAdminPool();

  await admin.query(
    `INSERT INTO routebook.products (id, name, unit, price_cents)
     VALUES ($1, $2, 'case', 500)`,
    [productId, `${fixtures.prefix} Recovery Product`],
  );

  await admin.query(
    `INSERT INTO routebook.load_items (day_id, product_id, opening_qty)
     VALUES ($1, $2, 10)`,
    [fixtures.dayA, productId],
  );

  await createInvoice();
});

afterEach(async () => {
  const admin = getAdminPool();

  if (invoiceId) {
    await admin.query(
      "DELETE FROM routebook.payments WHERE invoice_id = $1",
      [invoiceId],
    );

    await admin.query(
      "DELETE FROM routebook.invoice_lines WHERE invoice_id = $1",
      [invoiceId],
    );

    await admin.query(
      "DELETE FROM routebook.invoices WHERE id = $1",
      [invoiceId],
    );
  }

  await admin.query(
    "DELETE FROM routebook.load_items WHERE day_id = $1",
    [fixtures.dayA],
  );

  await cleanupIntegrationFixtures(fixtures);
});

describe("RB-65 payment recovery on PostgreSQL", () => {
  it("recovers a committed payment after a dropped response and safely replays the same key", async () => {
    const key = randomUUID();

   // The payment commits, but the client never receives or processes the response.
    await paymentRequest(key);

    const paymentsAfterCommit = await persistedPayments();
    expect(paymentsAfterCommit).toHaveLength(1);
    expect(paymentsAfterCommit[0]).toMatchObject({
      amount_cents: "1500",
      received_by: fixtures.driverA.id,
    });

    // Recover the original response through the operation receipt endpoint.
    const receiptResponse = await operationReceipt(key);
    const receipt = await json(receiptResponse, 200) as {
      success: true;
      data: {
        requestKey: string;
        methodRoute: string;
        originalStatus: number;
        originalResponse: {
          success: true;
          data: {
            paymentId: string;
            amountCents: string;
            invoiceVersion: number;
            totalPaidCents: string;
            balanceCents: string;
          };
        };
      };
    };

    expect(receipt.data).toMatchObject({
      requestKey: key,
      methodRoute: "POST /api/invoices/{id}/payments",
      originalStatus: 201,
      originalResponse: {
        success: true,
        data: {
          amountCents: "1500",
          invoiceVersion: 2,
          totalPaidCents: "1500",
          balanceCents: "500",
        },
      },
    });

    const originalPaymentId = receipt.data.originalResponse.data.paymentId;

    expect(originalPaymentId).toBe(paymentsAfterCommit[0].id);

    // Retry with the same key and body. The stored response must be replayed.
    const replayResponse = await paymentRequest(key);
    const replay = await json(replayResponse, 201) as {
      success: true;
      data: { paymentId: string };
    };

    expect(replay.data.paymentId).toBe(originalPaymentId);

    // No second payment may be created.
    const finalPayments = await persistedPayments();

    expect(finalPayments).toHaveLength(1);
    expect(finalPayments[0].id).toBe(originalPaymentId);

    expect(await dayCash()).toMatchObject({
      cash: "1500",
      payments: 1,
    });
  });

  it("does not expose another driver's operation receipt", async () => {
    const key = randomUUID();

    await json(await paymentRequest(key), 201);

    const response = await operationReceipt(key, fixtures.driverB);

    expect(await json(response, 404)).toMatchObject({
      success: false,
      error: { code: "OPERATION_NOT_FOUND" },
    });
  });

  it("rejects reuse of the same key with a different payment amount", async () => {
    const key = randomUUID();

    await json(await paymentRequest(key), 201);

    const changedRequest = await paymentRequest(key, "1000");

    expect(await json(changedRequest, 409)).toMatchObject({
      success: false,
      error: { code: "KEY_REUSED" },
    });

    expect(await persistedPayments()).toHaveLength(1);
    expect(await dayCash()).toMatchObject({
      cash: "1500",
      payments: 1,
    });
  });

  it("returns not found for an operation key that was never used", async () => {
    const unusedKey = randomUUID();

    const response = await operationReceipt(unusedKey);

    expect(await json(response, 404)).toMatchObject({
      success: false,
      error: { code: "OPERATION_NOT_FOUND" },
    });
  });
});
