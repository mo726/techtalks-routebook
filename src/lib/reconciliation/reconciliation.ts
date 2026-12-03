import {
  summarizeCustomerAccount,
  type CustomerAccountSummary,
  type InvoiceAmounts,
} from "@/lib/money";

export type ClosingProduct = {
  readonly productId: string;
  readonly name: string;
  readonly unit: string;
  readonly openingQuantity: number;
  readonly soldQuantity: number;
  readonly expectedQuantity: number;
};

export type CustomerClosingSummary = CustomerAccountSummary & {
  readonly customerId: string;
  readonly displayName: string;
};

type CustomerInvoice = InvoiceAmounts & {
  readonly customerId: string;
};

type CustomerRow = {
  readonly id: string;
  readonly name: string;
  readonly openingBalanceCents: bigint;
};

export function expectedQuantity(openingQuantity: number, soldQuantity: number): number {
  return openingQuantity - soldQuantity;
}

export function quantityDifference(countedQuantity: number, expected: number): number {
  return countedQuantity - expected;
}

export function cashDifferenceCents(countedCents: bigint, expectedCents: bigint): bigint {
  return countedCents - expectedCents;
}

export function buildCustomerSummaries(
  customers: readonly CustomerRow[],
  invoices: readonly CustomerInvoice[],
): CustomerClosingSummary[] {
  const invoicesByCustomer = new Map<string, InvoiceAmounts[]>();

  for (const invoice of invoices) {
    const list = invoicesByCustomer.get(invoice.customerId) ?? [];
    list.push(invoice);
    invoicesByCustomer.set(invoice.customerId, list);
  }

  return customers.map((customer) => ({
    customerId: customer.id,
    displayName: customer.name,
    ...summarizeCustomerAccount(
      customer.openingBalanceCents,
      invoicesByCustomer.get(customer.id) ?? [],
    ),
  }));
}
