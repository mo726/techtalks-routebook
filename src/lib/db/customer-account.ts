import "server-only";

import type { Pool, PoolClient } from "pg";

import { parseAccountPageOptions, type HistoryCursor, type HistoryPageOptions } from "@/lib/api/customer-account-pagination";
import type { CustomerAccount, CustomerBalance } from "@/lib/api/contracts/customer-account";
import { encodeCursor } from "@/lib/api/pagination";
import type { StaffProfile } from "@/lib/auth/authorization";
import { OperationResourceNotFoundError } from "@/lib/db/operation-transaction";
import { getPool } from "@/lib/db/pool";

type OpeningBalance = {
  customerName: string;
  customerLocation: string;
  openingBalanceCents: string;
  openingBalanceSource: string | null;
  openingBalanceVerifiedBy: string | null;
  openingBalanceVerifiedByName?: string | null;
  openingBalanceVerifiedAt: string | null;
};

type Viewer = Pick<StaffProfile, "id" | "role">;
type HistoryRow = { id: string; timestamp: string; number: string };
type InvoiceRow = HistoryRow & Omit<CustomerAccount["invoices"][number], "id" | "invoiceNumber" | "createdAt">;
type PaymentRow = HistoryRow & { invoiceId: string; amountCents: string };

// SUM(bigint) returns numeric, so historical payment totals can exceed a single payment's limit.
// Aggregating each side first keeps one row per invoice.
const invoiceBalanceJoins = `
  CROSS JOIN LATERAL (
    SELECT COALESCE(SUM(quantity * unit_price_cents), 0) AS total_cents
      FROM routebook.invoice_lines WHERE invoice_id = invoice.id
  ) AS lines
  CROSS JOIN LATERAL (
    SELECT COALESCE(SUM(amount_cents), 0) AS paid_cents
      FROM routebook.payments WHERE invoice_id = invoice.id
  ) AS payments
  CROSS JOIN LATERAL (
    SELECT lines.total_cents - payments.paid_cents AS signed_cents
  ) AS balance`;

async function readOpeningBalance(client: PoolClient, customerId: string, viewer: Viewer) {
  const { rows: [customer] } = await client.query<OpeningBalance>(
    `SELECT customer.name AS "customerName",
            customer.location AS "customerLocation",
            customer.opening_balance_cents::text AS "openingBalanceCents",
            CASE WHEN $2::boolean THEN customer.opening_balance_source END AS "openingBalanceSource",
            CASE WHEN $2 THEN customer.opening_balance_verified_by END AS "openingBalanceVerifiedBy",
            CASE WHEN $2 THEN verifier.display_name END AS "openingBalanceVerifiedByName",
            CASE WHEN $2 THEN to_char(customer.opening_balance_verified_at AT TIME ZONE 'UTC',
              'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS "openingBalanceVerifiedAt"
       FROM routebook.customers AS customer
       LEFT JOIN routebook.staff_profiles AS verifier
         ON verifier.id = customer.opening_balance_verified_by
      WHERE customer.id = $1 AND ($2 OR EXISTS (
        SELECT 1
          FROM routebook.van_days AS day
          JOIN routebook.visits AS visit ON visit.day_id = day.id
         WHERE day.driver_id = $3 AND day.state = 'OPEN' AND visit.customer_id = customer.id
      ))`,
    [customerId, viewer.role === "SUPERVISOR", viewer.id],
  );
  if (!customer) throw new OperationResourceNotFoundError();
  return customer;
}

async function readBalance(
  client: PoolClient,
  customerId: string,
  openingBalanceCents: string,
): Promise<CustomerBalance> {
  const { rows: [totals] } = await client.query<{
    invoiceBalanceCents: string;
    invoiceOutstandingTotalCents: string;
    excessPendingReviewTotalCents: string;
  }>(
    `SELECT COALESCE(SUM(balance.signed_cents), 0)::text AS "invoiceBalanceCents",
            COALESCE(SUM(GREATEST(balance.signed_cents, 0)), 0)::text AS "invoiceOutstandingTotalCents",
            COALESCE(SUM(GREATEST(-balance.signed_cents, 0)), 0)::text AS "excessPendingReviewTotalCents"
       FROM routebook.visits AS visit
       JOIN routebook.invoices AS invoice ON invoice.visit_id = visit.id
       ${invoiceBalanceJoins}
      WHERE visit.customer_id = $1`,
    [customerId],
  );

  const signedBalance = BigInt(openingBalanceCents) + BigInt(totals.invoiceBalanceCents);
  return {
    signedBalanceCents: signedBalance.toString(),
    invoiceOutstandingTotalCents: totals.invoiceOutstandingTotalCents,
    excessPendingReviewTotalCents: totals.excessPendingReviewTotalCents,
    reviewRequired: totals.excessPendingReviewTotalCents !== "0",
    balanceLabel: signedBalance < 0n ? "excess pending review" : null,
  };
}

async function readInvoices(client: PoolClient, customerId: string, options: HistoryPageOptions) {
  const { rows } = await client.query<InvoiceRow>(
    `WITH page AS (
       SELECT invoice.id, invoice.number, invoice.created_at
         FROM routebook.visits AS visit
         JOIN routebook.invoices AS invoice ON invoice.visit_id = visit.id
        WHERE visit.customer_id = $1 AND ($2::timestamptz IS NULL
          OR (invoice.created_at, invoice.id) < ($2::timestamptz, $3::uuid))
        ORDER BY invoice.created_at DESC, invoice.id DESC
        LIMIT $4
     )
     SELECT invoice.id, invoice.number::text,
            to_char(invoice.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS timestamp,
            lines.total_cents::text AS "totalCents",
            payments.paid_cents::text AS "paidCents",
            balance.signed_cents::text AS "balanceCents",
            GREATEST(balance.signed_cents, 0)::text AS "outstandingCents",
            GREATEST(-balance.signed_cents, 0)::text AS "excessPaymentCents",
            balance.signed_cents < 0 AS "reviewRequired"
       FROM page AS invoice
       ${invoiceBalanceJoins}
      ORDER BY invoice.created_at DESC, invoice.id DESC`,
    [customerId, options.cursor?.timestamp ?? null, options.cursor?.id ?? null, options.limit + 1],
  );

  return {
    invoices: rows.slice(0, options.limit).map(({ number, timestamp, ...invoice }) => ({
      ...invoice,
      invoiceNumber: invoiceNumber(number),
      createdAt: timestamp,
    })),
    nextInvoiceCursor: nextCursor(rows, options.limit, customerId, "invoice"),
  };
}

async function readPayments(client: PoolClient, customerId: string, options: HistoryPageOptions) {
  const { rows } = await client.query<PaymentRow>(
    `SELECT payment.id, payment.invoice_id AS "invoiceId", invoice.number::text,
            to_char(payment.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS timestamp,
            payment.amount_cents::text AS "amountCents"
       FROM routebook.visits AS visit
       JOIN routebook.invoices AS invoice ON invoice.visit_id = visit.id
       JOIN routebook.payments AS payment ON payment.invoice_id = invoice.id
      WHERE visit.customer_id = $1 AND ($2::timestamptz IS NULL
        OR (payment.received_at, payment.id) < ($2::timestamptz, $3::uuid))
      ORDER BY payment.received_at DESC, payment.id DESC
      LIMIT $4`,
    [customerId, options.cursor?.timestamp ?? null, options.cursor?.id ?? null, options.limit + 1],
  );

  return {
    payments: rows.slice(0, options.limit).map((row) => ({
      id: row.id,
      invoiceId: row.invoiceId,
      invoiceNumber: invoiceNumber(row.number),
      receivedAt: row.timestamp,
      amountCents: row.amountCents,
    })),
    nextPaymentCursor: nextCursor(rows, options.limit, customerId, "payment"),
  };
}

function invoiceNumber(number: string) {
  return `RB-${number.padStart(6, "0")}`;
}

function nextCursor(
  rows: HistoryRow[],
  limit: number,
  customerId: string,
  kind: HistoryCursor["kind"],
): string | null {
  if (rows.length <= limit) return null;
  const { id, timestamp } = rows[limit - 1];
  return encodeCursor({ customerId, kind, id, timestamp });
}

async function readCustomerSnapshot<T>(
  customerId: string,
  viewer: Viewer,
  read: (client: PoolClient, customer: OpeningBalance) => Promise<T>,
  pool: Pick<Pool, "connect"> = getPool(),
): Promise<T> {
  const client = await pool.connect();
  let transactionStarted = false;
  let discardConnection = false;
  function onConnectionError() {
    discardConnection = true;
  }

  client.on("error", onConnectionError);
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    transactionStarted = true;
    const customer = await readOpeningBalance(client, customerId, viewer);
    const report = await read(client, customer);
    await client.query("COMMIT");
    return report;
  } catch (error) {
    if (transactionStarted && !discardConnection) {
      try {
        await client.query("ROLLBACK");
      } catch {
        discardConnection = true;
      }
    }
    throw error;
  } finally {
    client.removeListener("error", onConnectionError);
    client.release(discardConnection);
  }
}

export function getCustomerBalance(customerId: string, viewer: Viewer): Promise<CustomerBalance> {
  return readCustomerSnapshot(customerId, viewer, (client, customer) =>
    readBalance(client, customerId, customer.openingBalanceCents),
  );
}

export function getCustomerAccount(
  customerId: string,
  viewer: Viewer,
  query: URLSearchParams,
  pool?: Pick<Pool, "connect">,
): Promise<CustomerAccount> {
  return readCustomerSnapshot(customerId, viewer, async (client, customer) => {
    const options = parseAccountPageOptions(query, customerId);
    const balance = await readBalance(client, customerId, customer.openingBalanceCents);
    const invoices = await readInvoices(client, customerId, options.invoices);
    const payments = await readPayments(client, customerId, options.payments);
    return {
      ...balance,
      ...invoices,
      ...payments,
      ...(viewer.role === "SUPERVISOR"
        ? customer
        : {
            customerName: customer.customerName,
            customerLocation: customer.customerLocation,
            openingBalanceCents: customer.openingBalanceCents,
          }),
    };
  }, pool);
}
