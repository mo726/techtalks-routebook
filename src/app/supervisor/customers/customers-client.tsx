"use client";

import Link from "next/link";
import { getCustomersPage, type CustomerRecord } from "@/lib/api/catalog";
import { CatalogList, type CatalogColumn } from "../catalog-list";
import { StatusBadge, formatCreatedDate } from "../catalog-shared";

const columns: CatalogColumn<CustomerRecord>[] = [
  {
    header: "Name",
    cell: (customer) => (
      <Link
        className="font-medium text-blue-800 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-blue-700"
        href={`/customers/${encodeURIComponent(customer.id)}/account`}
      >
        {customer.name}
      </Link>
    ),
  },
  { header: "Location", cell: (customer) => customer.location },
  { header: "Status", cell: (customer) => <StatusBadge active={customer.active} /> },
  {
    header: "Added",
    cell: (customer) => formatCreatedDate(customer.createdAt),
    className: "whitespace-nowrap",
  },
];

function loadCustomers({ cursor, signal }: { cursor: string | null; signal: AbortSignal }) {
  return getCustomersPage({ cursor, limit: 25, signal });
}

export function CustomersClient({ created }: { created: boolean }) {
  return (
    <CatalogList
      columns={columns}
      createHref="/supervisor/customers/new"
      createdNotice={created ? "Customer created." : null}
      description="Shops and businesses your drivers visit. Archived customers cannot be added to new van days."
      load={loadCustomers}
      noun={{ singular: "customer", plural: "customers" }}
      title="Customers"
    />
  );
}
