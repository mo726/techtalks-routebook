"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import {
  Alert,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "@/components/ui";
import {
  PageHeader,
  catalogErrorMessage,
  linkButtonClasses,
  usePagedList,
  type PageResult,
} from "./catalog-shared";

export type CatalogColumn<T> = {
  header: string;
  cell: (item: T) => ReactNode;
  className?: string;
};

type CatalogListProps<T extends { id: string }> = {
  title: string;
  description: string;
  noun: { singular: string; plural: string };
  createHref: string;
  createdNotice: string | null;
  columns: CatalogColumn<T>[];
  load: (options: {
    cursor: string | null;
    signal: AbortSignal;
  }) => Promise<{ data: PageResult<T> }>;
};

export function CatalogList<T extends { id: string }>({
  columns,
  createHref,
  createdNotice,
  description,
  load,
  noun,
  title,
}: CatalogListProps<T>) {
  const list = usePagedList(load);
  const createLink = (
    <Link className={linkButtonClasses.primary} href={createHref}>
      New {noun.singular}
    </Link>
  );

  return (
    <div className="space-y-6">
      <PageHeader action={createLink} description={description} title={title} />

      {createdNotice ? <Alert variant="success">{createdNotice}</Alert> : null}

      {list.status === "loading" ? (
        <LoadingState label={`Loading ${noun.plural}`} />
      ) : list.status === "error" ? (
        <ErrorState
          message={catalogErrorMessage(list.error, `The ${noun.plural} could not be loaded.`)}
          onRetry={list.retry}
          title={`Could not load ${noun.plural}`}
        />
      ) : list.items.length === 0 ? (
        <EmptyState
          action={createLink}
          description={`Add your first ${noun.singular} to start preparing van days.`}
          title={`No ${noun.plural} yet`}
        />
      ) : (
        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <Table caption={`${title} list`}>
            <TableHead>
              <TableRow>
                {columns.map((column) => (
                  <TableHeaderCell className={column.className} key={column.header}>
                    {column.header}
                  </TableHeaderCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {list.items.map((item) => (
                <TableRow key={item.id}>
                  {columns.map((column) => (
                    <TableCell className={column.className} key={column.header}>
                      {column.cell(item)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <footer className="flex flex-col gap-3 border-t border-slate-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <p aria-live="polite" className="text-sm text-slate-600">
              Showing {list.items.length}{" "}
              {list.items.length === 1 ? noun.singular : noun.plural}
              {list.hasMore ? " so far" : ""}
            </p>
            {list.hasMore ? (
              <Button
                loading={list.isLoadingMore}
                onClick={() => void list.loadMore()}
                variant="secondary"
              >
                Load more
              </Button>
            ) : null}
          </footer>
          {list.loadMoreError ? (
            <div className="px-5 pb-4">
              <Alert variant="error">
                {catalogErrorMessage(list.loadMoreError, `More ${noun.plural} could not be loaded.`)}
              </Alert>
            </div>
          ) : null}
        </section>
      )}
    </div>
  );
}
