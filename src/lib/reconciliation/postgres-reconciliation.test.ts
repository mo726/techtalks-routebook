// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import { runVanDayOperation } from "@/lib/db/van-day-transaction";
import {
  ClosingError,
  closeVanDay,
  getReconciliation,
} from "./postgres-reconciliation";

vi.mock("@/lib/db/pool", () => ({ getPool: vi.fn() }));
vi.mock("@/lib/db/van-day-transaction", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/db/van-day-transaction")>();
  return { ...actual, runVanDayOperation: vi.fn() };
});

const dayId = "33333333-3333-4333-8333-333333333333";
const productId = "55555555-5555-4555-8555-555555555555";
const customerId = "66666666-6666-4666-8666-666666666666";
const actorId = "11111111-1111-4111-8111-111111111111";
const requestKey = "77777777-7777-4777-8777-777777777777";

const dayRow = {
  id: dayId,
  van_code: "VAN-01",
  business_date: "2026-11-22",
  state: "OPEN",
  revision: 3,
};

function makeQuery(state: "OPEN" | "CLOSED" = "OPEN", revision = 3) {
  return vi.fn(async (sql: string) => {
    if (sql.startsWith("BEGIN")) return { rows: [] };
    if (sql.startsWith("SELECT id::text, van_code")) {
      return { rows: [{ ...dayRow, state, revision }] };
    }
    if (sql.startsWith("SELECT DISTINCT customer.id")) {
      return {
        rows: [
          {
            id: customerId,
            name: "Cedar Market",
            opening_balance_cents: "3000",
          },
        ],
      };
    }
    if (sql.includes("SUM(line.quantity * line.unit_price_cents)")) {
      return {
        rows: [
          { customer_id: customerId, total_cents: "2000", paid_cents: "1500" },
        ],
      };
    }
    if (sql.startsWith("SELECT COALESCE(SUM(payment.amount_cents), 0)")) {
      return { rows: [{ total_cents: "1500" }] };
    }
    if (sql.startsWith("SELECT product.id::text")) {
      return {
        rows: [
          {
            product_id: productId,
            name: "Bottles",
            unit: "bottle",
            opening_qty: 100,
            sold_qty: 15,
          },
        ],
      };
    }
    if (sql.startsWith("SELECT expected_cash_cents::text")) {
      return { rows: [{ expected_cash_cents: "1500", counted_cash_cents: "1300" }] };
    }
    if (sql.startsWith("SELECT item.product_id::text")) {
      return {
        rows: [
          {
            product_id: productId,
            name: "Bottles",
            unit: "bottle",
            opening_qty: 100,
            expected_qty: 85,
            counted_qty: 84,
          },
        ],
      };
    }
    return { rows: [], rowCount: 1 };
  });
}

describe("getReconciliation", () => {
  let query: ReturnType<typeof makeQuery>;

  beforeEach(() => {
    vi.resetAllMocks();
    query = makeQuery();
    vi.mocked(getPool).mockReturnValue({
      connect: async () => ({ query, release: vi.fn() }) as unknown as PoolClient,
    } as unknown as ReturnType<typeof getPool>);
  });

  it("reads stock, cash and balances in one read-only snapshot", async () => {
    const snapshot = await getReconciliation({ vanDayId: dayId });

    expect(query).toHaveBeenCalledWith("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    expect(snapshot).toMatchObject({
      status: "PREVIEW",
      expectedCashCents: 1500n,
      countedCashCents: null,
      products: [{ productId, expectedQuantity: 85 }],
      customers: [{ customerId, invoiceOutstandingTotalCents: 500n }],
    });
    expect(query).toHaveBeenCalledWith("COMMIT");
  });

  it("returns the saved snapshot for a closed day", async () => {
    query = makeQuery("CLOSED", 4);
    vi.mocked(getPool).mockReturnValue({
      connect: async () => ({ query, release: vi.fn() }) as unknown as PoolClient,
    } as unknown as ReturnType<typeof getPool>);

    const snapshot = await getReconciliation({ vanDayId: dayId });

    expect(snapshot.status).toBe("SAVED");
    expect(snapshot.countedCashCents).toBe(1300n);
    expect(snapshot.countedByProduct?.get(productId)).toBe(84);
  });

  it("rolls back when the day is missing", async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT id::text, van_code")) return { rows: [] };
      return { rows: [] };
    });
    vi.mocked(getPool).mockReturnValue({
      connect: async () => ({ query, release: vi.fn() }) as unknown as PoolClient,
    } as unknown as ReturnType<typeof getPool>);

    await expect(getReconciliation({ vanDayId: dayId })).rejects.toBeInstanceOf(ClosingError);
    expect(query).toHaveBeenCalledWith("ROLLBACK");
  });
});

describe("closeVanDay", () => {
  let query: ReturnType<typeof makeQuery>;
  let lockedDay: { id: string; state: "OPEN" | "CLOSED" | "PREPARING"; revision: number };
  let statements: string[];

  const input = {
    vanDayId: dayId,
    idempotencyKey: requestKey,
    expectedRevision: 3,
    countedCashCents: 1500n,
    counts: [{ productId, countedQuantity: 85 }],
  };

  beforeEach(async () => {
    vi.resetAllMocks();
    query = makeQuery();
    statements = [];
    lockedDay = { id: dayId, state: "OPEN", revision: 3 };
    vi.mocked(runVanDayOperation).mockImplementation(async (options) => {
      const client = {
        query: vi.fn(async (sql: string) => {
          statements.push(sql);
          if (sql.includes("SELECT EXISTS")) {
            return { rows: [{ authorized: true }] };
          }
          if (sql.startsWith("UPDATE routebook.van_days")) {
            return { rows: [{ ...dayRow, state: "CLOSED", revision: lockedDay.revision + 1 }], rowCount: 1 };
          }
          return query(sql);
        }),
      } as unknown as PoolClient;
      const context = { client, vanDay: lockedDay };
      await options.authorize({ ...context, replayed: false });
      return { ...(await options.execute(context)), replayed: false };
    });
  });

  it("commits counts, header items, CLOSED state and a 201 receipt", async () => {
    const result = await closeVanDay(actorId, input);

    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({
      success: true,
      data: {
        cash: { expectedCents: "1500", countedCents: "1500", differenceCents: "0" },
        products: [{ productId, countedQuantity: 85, expectedQuantity: 85, differenceQuantity: 0 }],
      },
    });
    expect(statements).toContainEqual(expect.stringContaining("INSERT INTO routebook.reconciliations"));
    expect(statements).toContainEqual(expect.stringContaining("INSERT INTO routebook.reconciliation_items"));
    expect(statements).toContainEqual(expect.stringContaining("SET state = 'CLOSED'"));
  });

  it("rejects a stale revision before any write", async () => {
    lockedDay = { ...lockedDay, revision: 4 };

    await expect(closeVanDay(actorId, input)).rejects.toMatchObject({
      code: "STALE_REVISION",
    });
    expect(statements).not.toContainEqual(
      expect.stringMatching(/INSERT INTO routebook\.reconcil|SET state = 'CLOSED'/),
    );
  });

  it("rejects incomplete counts before any write", async () => {
    await expect(
      closeVanDay(actorId, { ...input, counts: [] }),
    ).rejects.toMatchObject({ code: "INCOMPLETE_COUNTS" });
    expect(statements).not.toContainEqual(
      expect.stringMatching(/INSERT INTO routebook\.reconcil|SET state = 'CLOSED'/),
    );
  });

  it("rejects an already closed day", async () => {
    lockedDay = { ...lockedDay, state: "CLOSED" };

    await expect(closeVanDay(actorId, input)).rejects.toMatchObject({ code: "DAY_CLOSED" });
    expect(statements).not.toContainEqual(
      expect.stringMatching(/INSERT INTO routebook\.reconcil|SET state = 'CLOSED'/),
    );
  });
});
