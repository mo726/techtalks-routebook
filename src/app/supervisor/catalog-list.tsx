"use client";

import Link from "next/link";
import { Fragment, useRef, type ReactNode } from "react";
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
  useFocusAfterRender,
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
  const loadMoreRef = useRef<HTMLButtonElement>(null);
  const countRef = useRef<HTMLParagraphElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const [primaryColumn, ...detailColumns] = columns;
  const createLink = (
    <Link className={linkButtonClasses.primary} href={createHref}>
      New {noun.singular}
    </Link>
  );

  async function loadMore() {
    await list.loadMore();
    // The button is disabled while loading, which drops keyboard focus.
    // Put focus back on it, or on the count once everything is loaded.
    focusAfterRender(() => (loadMoreRef.current ?? countRef.current)?.focus());
  }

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
          {/* Phones: one card per record, so nothing is cut off at 360px. */}
          <ul aria-label={`${title} list`} className="divide-y divide-slate-100 sm:hidden">
            {list.items.map((item) => (
              <li className="px-4 py-4" key={item.id}>
                <div className="text-base">{primaryColumn.cell(item)}</div>
                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                  {detailColumns.map((column) => (
                    <Fragment key={column.header}>
                      <dt className="text-slate-500">{column.header}</dt>
                      <dd className="min-w-0 break-words text-slate-800">{column.cell(item)}</dd>
                    </Fragment>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
          <Table caption={`${title} list`} containerClassName="hidden sm:block">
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
          <footer className="flex flex-col gap-3 border-t border-slate-100 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <p
              aria-live="polite"
              className="text-sm text-slate-600 focus:outline-none"
              ref={countRef}
              tabIndex={-1}
            >
              Showing {list.items.length}{" "}
              {list.items.length === 1 ? noun.singular : noun.plural}
              {list.hasMore ? " so far" : ""}
            </p>
            {list.hasMore ? (
              <Button
                loading={list.isLoadingMore}
                onClick={() => void loadMore()}
                ref={loadMoreRef}
                variant="secondary"
              >
                Load more
              </Button>
            ) : null}
          </footer>
          {list.loadMoreError ? (
            <div className="px-4 pb-4 sm:px-5">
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
