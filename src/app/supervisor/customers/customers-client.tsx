"use client";

import { getCustomersPage, type CustomerRecord } from "@/lib/api/catalog";
import { CatalogList, type CatalogColumn } from "../catalog-list";
import { StatusBadge, formatCreatedDate } from "../catalog-shared";

const columns: CatalogColumn<CustomerRecord>[] = [
  {
    header: "Name",
    cell: (customer) => (
      <span className="font-medium text-slate-950">{customer.name}</span>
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
