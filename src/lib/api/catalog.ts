import {
  customerMutationResponseSchema,
  productMutationResponseSchema,
  type CreateCustomerInput,
  type CreateProductInput,
} from "./contracts/customer-product";
import { openingBalanceResponseSchema } from "./contracts/opening-balance";
import { getCustomersPage, getProductsPage, mutate } from "./supervisor-van-days";

export { getCustomersPage, getProductsPage };
export type { CustomerRecord, ProductRecord } from "./contracts/customer-product";

type MutationOptions = { fetcher?: typeof fetch };

export type VerifyOpeningBalanceRequest = {
  amountCents: string;
  sourceReference: string;
  verified: true;
};

export function createCustomer(
  input: CreateCustomerInput,
  idempotencyKey: string,
  options?: MutationOptions,
) {
  return mutate(
    "POST",
    "/api/customers",
    input,
    idempotencyKey,
    customerMutationResponseSchema,
    "The customer could not be created.",
    options,
  );
}

export function createProduct(
  input: CreateProductInput,
  idempotencyKey: string,
  options?: MutationOptions,
) {
  return mutate(
    "POST",
    "/api/products",
    input,
    idempotencyKey,
    productMutationResponseSchema,
    "The product could not be created.",
    options,
  );
}

export function verifyOpeningBalance(
  customerId: string,
  input: VerifyOpeningBalanceRequest,
  idempotencyKey: string,
  options?: MutationOptions,
) {
  return mutate(
    "POST",
    `/api/customers/${encodeURIComponent(customerId)}/opening-balance`,
    input,
    idempotencyKey,
    openingBalanceResponseSchema,
    "The opening balance could not be saved.",
    { ...options, expectedStatus: 201 },
  );
}
