"use client";

import { getProductsPage, type ProductRecord } from "@/lib/api/catalog";
import { formatCentsAsDollars } from "@/lib/money/dollars";
import { CatalogList, type CatalogColumn } from "../catalog-list";
import { StatusBadge, formatCreatedDate } from "../catalog-shared";

const columns: CatalogColumn<ProductRecord>[] = [
  {
    header: "Name",
    cell: (product) => <span className="font-medium text-slate-950">{product.name}</span>,
  },
  { header: "Unit", cell: (product) => product.unit },
  {
    header: "Price",
    cell: (product) => formatCentsAsDollars(product.priceCents),
    className: "whitespace-nowrap tabular-nums",
  },
  { header: "Status", cell: (product) => <StatusBadge active={product.active} /> },
  {
    header: "Added",
    cell: (product) => formatCreatedDate(product.createdAt),
    className: "whitespace-nowrap",
  },
];

function loadProducts({ cursor, signal }: { cursor: string | null; signal: AbortSignal }) {
  return getProductsPage({ cursor, limit: 25, signal });
}

export function ProductsClient({ created }: { created: boolean }) {
  return (
    <CatalogList
      columns={columns}
      createHref="/supervisor/products/new"
      createdNotice={created ? "Product created." : null}
      description="What drivers can load and sell, with the current price per unit. Invoices keep the price at the time of sale."
      load={loadProducts}
      noun={{ singular: "product", plural: "products" }}
      title="Products"
    />
  );
}
