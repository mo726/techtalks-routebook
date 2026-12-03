import { formatCents } from "@/lib/money";
import {
  quantityDifference,
  type CustomerClosingSummary,
  type ClosingProduct,
} from "./reconciliation";

export function serializeCustomerSummaries(
  customers: readonly CustomerClosingSummary[],
) {
  return customers.map((customer) => ({
    customerId: customer.customerId,
    displayName: customer.displayName,
    openingBalanceCents: formatCents(customer.openingBalanceCents),
    invoiceTotalCents: formatCents(customer.invoiceTotalCents),
    paidCents: formatCents(customer.paidCents),
    signedBalanceCents: formatCents(customer.signedBalanceCents),
    invoiceOutstandingTotalCents: formatCents(customer.invoiceOutstandingTotalCents),
    excessPendingReviewTotalCents: formatCents(customer.excessPendingReviewTotalCents),
    reviewRequired: customer.reviewRequired,
  }));
}

export function serializePreviewProducts(
  products: readonly ClosingProduct[],
  savedCounts?: ReadonlyMap<string, number>,
) {
  return products.map((product) => {
    const countedQuantity = savedCounts?.get(product.productId) ?? null;
    return {
      productId: product.productId,
      name: product.name,
      unit: product.unit,
      openingQuantity: product.openingQuantity,
      soldQuantity: product.soldQuantity,
      expectedQuantity: product.expectedQuantity,
      countedQuantity,
      differenceQuantity:
        countedQuantity === null ? null : quantityDifference(countedQuantity, product.expectedQuantity),
    };
  });
}
