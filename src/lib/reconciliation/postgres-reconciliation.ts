import "server-only";

import type { Pool, PoolClient } from "pg";

import { closeDayResponseSchema } from "@/lib/api/contracts/reconciliation";
import {
  runVanDayOperation,
  type VanDayState,
} from "@/lib/db/van-day-transaction";
import { getPool } from "@/lib/db/pool";
import type { CloseDayInput } from "@/lib/money";

import {
  buildCustomerSummaries,
  cashDifferenceCents,
  expectedQuantity,
  quantityDifference,
  type ClosingProduct,
  type CustomerClosingSummary,
} from "./reconciliation";
import {
  serializeCustomerSummaries,
  serializePreviewProducts,
} from "./serialize";

export const CLOSE_DAY_METHOD_ROUTE = "POST /api/van-days/{id}/close";

const closingErrors = {
  NOT_FOUND: { status: 404, message: "The van day was not found." },
  FORBIDDEN: { status: 403, message: "An active supervisor is required to close a van day." },
  DAY_CLOSED: { status: 409, message: "This van day is already closed." },
  DAY_NOT_OPEN: { status: 409, message: "The van day is still being prepared." },
  STALE_REVISION: { status: 409, message: "The van day changed. Refresh before closing." },
  INCOMPLETE_COUNTS: { status: 422, message: "Count every loaded product exactly once." },
} as const;

export type ClosingErrorCode = keyof typeof closingErrors;

export class ClosingError extends Error {
  readonly status: number;

  constructor(readonly code: ClosingErrorCode) {
    const { message, status } = closingErrors[code];
    super(message);
    this.name = "ClosingError";
    this.status = status;
  }
}

type DayRow = {
  id: string;
  van_code: string;
  business_date: string;
  state: VanDayState;
  revision: number;
};

type LoadRow = {
  product_id: string;
  name: string;
  unit: string;
  opening_qty: number;
  sold_qty: string | null;
};

type InvoiceRow = {
  customer_id: string;
  total_cents: string;
  paid_cents: string;
};

type CustomerRow = {
  id: string;
  name: string;
  opening_balance_cents: string;
};

type SavedHeaderRow = {
  expected_cash_cents: string;
  counted_cash_cents: string;
};

type SavedProductRow = {
  product_id: string;
  name: string;
  unit: string;
  opening_qty: number;
  expected_qty: number;
  counted_qty: number;
};

export type ReconciliationSnapshot = {
  vanDay: DayRow;
  status: "PREVIEW" | "SAVED";
  products: ClosingProduct[];
  expectedCashCents: bigint;
  countedCashCents: bigint | null;
  countedByProduct: ReadonlyMap<string, number> | null;
  customers: CustomerClosingSummary[];
};

function serializeDay(day: DayRow) {
  return {
    id: day.id,
    vanCode: day.van_code,
    businessDate: day.business_date,
    state: day.state,
    revision: day.revision,
  };
}

async function loadDay(client: PoolClient, vanDayId: string): Promise<DayRow | undefined> {
  const { rows } = await client.query<DayRow>(
    `SELECT id::text, van_code, business_date::text, state, revision
       FROM routebook.van_days
      WHERE id = $1`,
    [vanDayId],
  );
  return rows[0];
}

async function loadProducts(client: PoolClient, vanDayId: string): Promise<ClosingProduct[]> {
  const { rows } = await client.query<LoadRow>(
    `SELECT product.id::text AS product_id,
            product.name,
            product.unit,
            load.opening_qty,
            sold.sold_qty
       FROM routebook.load_items AS load
       JOIN routebook.products AS product ON product.id = load.product_id
       LEFT JOIN LATERAL (
         SELECT SUM(line.quantity) AS sold_qty
           FROM routebook.visits AS visit
           JOIN routebook.invoices AS invoice ON invoice.visit_id = visit.id
           JOIN routebook.invoice_lines AS line ON line.invoice_id = invoice.id
          WHERE visit.day_id = load.day_id
            AND line.product_id = load.product_id
       ) AS sold ON true
      WHERE load.day_id = $1
      ORDER BY product.name, product.id`,
    [vanDayId],
  );

  return rows.map((row) => {
    const soldQuantity = Number(row.sold_qty ?? 0);
    return {
      productId: row.product_id,
      name: row.name,
      unit: row.unit,
      openingQuantity: row.opening_qty,
      soldQuantity,
      expectedQuantity: expectedQuantity(row.opening_qty, soldQuantity),
    };
  });
}

async function loadExpectedCash(client: PoolClient, vanDayId: string): Promise<bigint> {
  const { rows: [cash] } = await client.query<{ total_cents: string }>(
    `SELECT COALESCE(SUM(payment.amount_cents), 0)::text AS total_cents
       FROM routebook.payments AS payment
       JOIN routebook.invoices AS invoice ON invoice.id = payment.invoice_id
       JOIN routebook.visits AS visit ON visit.id = invoice.visit_id
      WHERE visit.day_id = $1`,
    [vanDayId],
  );
  return BigInt(cash.total_cents);
}

async function loadCustomerSummaries(
  client: PoolClient,
  vanDayId: string,
): Promise<CustomerClosingSummary[]> {
  const customerResult = await client.query<CustomerRow>(
    `SELECT DISTINCT customer.id::text AS id, customer.name, customer.opening_balance_cents::text
       FROM routebook.customers AS customer
       JOIN routebook.visits AS visit ON visit.customer_id = customer.id
      WHERE visit.day_id = $1
      ORDER BY customer.name, id`,
    [vanDayId],
  );
  const invoiceResult = await client.query<InvoiceRow>(
    `SELECT visit.customer_id::text,
            COALESCE(lines.total_cents, 0)::text AS total_cents,
            COALESCE(payments.paid_cents, 0)::text AS paid_cents
       FROM routebook.visits AS visit
       JOIN routebook.invoices AS invoice ON invoice.visit_id = visit.id
       CROSS JOIN LATERAL (
         SELECT SUM(line.quantity * line.unit_price_cents) AS total_cents
           FROM routebook.invoice_lines AS line
          WHERE line.invoice_id = invoice.id
       ) AS lines
       CROSS JOIN LATERAL (
         SELECT SUM(payment.amount_cents) AS paid_cents
           FROM routebook.payments AS payment
          WHERE payment.invoice_id = invoice.id
       ) AS payments
      WHERE visit.customer_id IN (
        SELECT customer_id FROM routebook.visits WHERE day_id = $1
      )`,
    [vanDayId],
  );

  return buildCustomerSummaries(
    customerResult.rows.map((row) => ({
      id: row.id,
      name: row.name,
      openingBalanceCents: BigInt(row.opening_balance_cents),
    })),
    invoiceResult.rows.map((row) => ({
      customerId: row.customer_id,
      totalCents: BigInt(row.total_cents),
      paidCents: BigInt(row.paid_cents),
    })),
  );
}

async function loadSavedSnapshot(client: PoolClient, vanDayId: string) {
  const { rows: [header] } = await client.query<SavedHeaderRow>(
    `SELECT expected_cash_cents::text, counted_cash_cents::text
       FROM routebook.reconciliations
      WHERE day_id = $1`,
    [vanDayId],
  );
  if (!header) {
    throw new Error("A closed day has no saved reconciliation header.");
  }

  const { rows: items } = await client.query<SavedProductRow>(
    `SELECT item.product_id::text,
            product.name,
            product.unit,
            load.opening_qty,
            item.expected_qty,
            item.counted_qty
       FROM routebook.reconciliation_items AS item
       JOIN routebook.products AS product ON product.id = item.product_id
       JOIN routebook.load_items AS load
         ON load.day_id = item.day_id AND load.product_id = item.product_id
      WHERE item.day_id = $1
      ORDER BY product.name, item.product_id`,
    [vanDayId],
  );

  return {
    expectedCashCents: BigInt(header.expected_cash_cents),
    countedCashCents: BigInt(header.counted_cash_cents),
    countedByProduct: new Map(items.map((row) => [row.product_id, row.counted_qty])),
    products: items.map((row) => ({
      productId: row.product_id,
      name: row.name,
      unit: row.unit,
      openingQuantity: row.opening_qty,
      soldQuantity: row.opening_qty - row.expected_qty,
      expectedQuantity: row.expected_qty,
    })),
  };
}

export type GetReconciliationOptions = {
  vanDayId: string;
  pool?: Pick<Pool, "connect">;
};

export async function getReconciliation({
  vanDayId,
  pool = getPool(),
}: GetReconciliationOptions): Promise<ReconciliationSnapshot> {
  const client = await pool.connect();
  let transactionStarted = false;
  let discardConnection = false;

  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    transactionStarted = true;

    const day = await loadDay(client, vanDayId);
    if (!day) {
      throw new ClosingError("NOT_FOUND");
    }

    const customers = await loadCustomerSummaries(client, vanDayId);
    const saved = day.state === "CLOSED";
    const snapshot = saved
      ? await loadSavedSnapshot(client, vanDayId)
      : {
          products: await loadProducts(client, vanDayId),
          expectedCashCents: await loadExpectedCash(client, vanDayId),
          countedCashCents: null,
          countedByProduct: null,
        };

    await client.query("COMMIT");
    return { ...snapshot, vanDay: day, status: saved ? "SAVED" : "PREVIEW", customers };
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query("ROLLBACK");
      } catch {
        discardConnection = true;
      }
    }
    throw error;
  } finally {
    client.release(discardConnection);
  }
}

export function serializeReconciliationPreview(snapshot: ReconciliationSnapshot) {
  return {
    success: true as const,
    data: {
      vanDay: serializeDay(snapshot.vanDay),
      status: snapshot.status,
      expectedCashCents: snapshot.expectedCashCents.toString(),
      countedCashCents: snapshot.countedCashCents?.toString() ?? null,
      cashDifferenceCents:
        snapshot.countedCashCents === null
          ? null
          : cashDifferenceCents(snapshot.countedCashCents, snapshot.expectedCashCents).toString(),
      products: serializePreviewProducts(snapshot.products, snapshot.countedByProduct ?? undefined),
      customers: serializeCustomerSummaries(snapshot.customers),
      reviewRequired: snapshot.customers.some((customer) => customer.reviewRequired),
    },
  };
}

export type CloseDayRequest = CloseDayInput & {
  vanDayId: string;
  idempotencyKey: string;
};

export function closeVanDay(
  actorId: string,
  { vanDayId, idempotencyKey, expectedRevision, countedCashCents, counts }: CloseDayRequest,
  pool?: Pick<Pool, "connect">,
) {
  const normalizedCounts = counts
    .map(({ productId, countedQuantity }) => ({ productId: productId.toLowerCase(), countedQuantity }))
    .sort((a, b) => a.productId.localeCompare(b.productId));

  return runVanDayOperation({
    actorId,
    requestKey: idempotencyKey,
    methodRoute: CLOSE_DAY_METHOD_ROUTE,
    requestBody: {
      expectedRevision,
      countedCashCents: countedCashCents.toString(),
      counts: normalizedCounts,
    },
    vanDayId,
    lockDayBeforeReceipt: true,
    async authorize({ client }) {
      const { rows } = await client.query<{ authorized: boolean }>(
        `SELECT EXISTS (
                   SELECT 1
                     FROM routebook.staff_profiles
                    WHERE id = $1 AND active = true AND role = 'SUPERVISOR'
                 ) AS authorized`,
        [actorId],
      );
      if (!rows[0]?.authorized) {
        throw new ClosingError("FORBIDDEN");
      }
    },
    async execute({ client, vanDay }) {
      if (vanDay.state === "CLOSED") {
        throw new ClosingError("DAY_CLOSED");
      }
      if (vanDay.state !== "OPEN") {
        throw new ClosingError("DAY_NOT_OPEN");
      }
      if (vanDay.revision !== expectedRevision) {
        throw new ClosingError("STALE_REVISION");
      }

      const products = await loadProducts(client, vanDayId);
      const countedByProduct = new Map(
        normalizedCounts.map(({ productId, countedQuantity }) => [productId, countedQuantity]),
      );
      if (counts.length !== products.length || countedByProduct.size !== products.length) {
        throw new ClosingError("INCOMPLETE_COUNTS");
      }
      const countedProducts = products.map(({ productId, expectedQuantity }) => {
        const countedQuantity = countedByProduct.get(productId);
        if (countedQuantity === undefined) {
          throw new ClosingError("INCOMPLETE_COUNTS");
        }
        return {
          productId,
          expectedQuantity,
          countedQuantity,
          differenceQuantity: quantityDifference(countedQuantity, expectedQuantity),
        };
      });
      const expectedCashCents = await loadExpectedCash(client, vanDayId);

      await client.query(
        `INSERT INTO routebook.reconciliations
           (day_id, expected_cash_cents, counted_cash_cents, closed_by)
         VALUES ($1, $2, $3, $4)`,
        [vanDayId, expectedCashCents.toString(), countedCashCents.toString(), actorId],
      );
      for (const product of countedProducts) {
        await client.query(
          `INSERT INTO routebook.reconciliation_items
             (day_id, product_id, expected_qty, counted_qty)
           VALUES ($1, $2, $3, $4)`,
          [vanDayId, product.productId, product.expectedQuantity, product.countedQuantity],
        );
      }

      const { rows: [day] } = await client.query<DayRow>(
        `UPDATE routebook.van_days
            SET state = 'CLOSED', revision = revision + 1
          WHERE id = $1 AND revision = $2
          RETURNING id::text, van_code, business_date::text, state, revision`,
        [vanDayId, expectedRevision],
      );
      if (!day) {
        throw new ClosingError("STALE_REVISION");
      }

      return {
        status: 201,
        body: closeDayResponseSchema.parse({
          success: true,
          data: {
            vanDay: serializeDay(day),
            cash: {
              expectedCents: expectedCashCents.toString(),
              countedCents: countedCashCents.toString(),
              differenceCents: cashDifferenceCents(countedCashCents, expectedCashCents).toString(),
            },
            products: countedProducts,
          },
        }),
      };
    },
    pool,
  });
}
