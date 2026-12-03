import { describe, expect, it } from "vitest";

import {
  buildCustomerSummaries,
  cashDifferenceCents,
  expectedQuantity,
  quantityDifference,
} from "./reconciliation";

describe("closing calculations", () => {
  it("computes expected quantity from current invoice lines", () => {
    expect(expectedQuantity(100, 15)).toBe(85);
    expect(expectedQuantity(100, 20)).toBe(80);
    expect(expectedQuantity(20, 20)).toBe(0);
  });

  it("uses counted minus expected for signed differences", () => {
    expect(quantityDifference(85, 85)).toBe(0);
    expect(quantityDifference(84, 85)).toBe(-1);
    expect(cashDifferenceCents(1300n, 1500n)).toBe(-200n);
    expect(cashDifferenceCents(1500n, 1300n)).toBe(200n);
  });

  it("keeps invoice overpayments separate from outstanding balances", () => {
    const customers = buildCustomerSummaries(
      [
        {
          id: "customer-1",
          name: "Cedar Market",
          openingBalanceCents: 3000n,
        },
      ],
      [
        { customerId: "customer-1", totalCents: 2000n, paidCents: 2000n },
        { customerId: "customer-1", totalCents: 1500n, paidCents: 2000n },
      ],
    );

    expect(customers).toHaveLength(1);
    expect(customers[0]).toMatchObject({
      customerId: "customer-1",
      displayName: "Cedar Market",
      openingBalanceCents: 3000n,
      invoiceTotalCents: 3500n,
      paidCents: 4000n,
      signedBalanceCents: 2500n,
      invoiceOutstandingTotalCents: 0n,
      excessPendingReviewTotalCents: 500n,
      reviewRequired: true,
    });
  });

});
