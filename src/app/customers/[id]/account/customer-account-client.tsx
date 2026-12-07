"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, EmptyState, ErrorState, LoadingState, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "@/components/ui";
import { ApiClientError, getCustomerAccount } from "@/lib/api/client";
import type { CustomerAccount } from "@/lib/api/contracts/customer-account";
import type { StaffRole } from "@/lib/auth/authorization";
import { formatMoney } from "@/lib/money/format";

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; account: CustomerAccount };

type HistoryKind = "invoice" | "payment";

function invoiceHref(role: StaffRole, id: string) {
  return role === "SUPERVISOR"
    ? `/supervisor/invoices/${encodeURIComponent(id)}`
    : `/driver/invoices/${encodeURIComponent(id)}`;
}

function formatDate(value: string) {
  return new Date(value).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function getLoadError(error: unknown, role: StaffRole) {
  if (error instanceof ApiClientError && error.status === 404 && role === "DRIVER") {
    return "This customer is not available in your currently assigned open-day scope.";
  }
  if (error instanceof ApiClientError && error.status === 404) {
    return "This customer account could not be found.";
  }
  return "The account could not be loaded. No balance values are shown until the service responds successfully.";
}

export function CustomerAccountClient({
  customerId,
  openingBalanceRecorded = false,
  role,
}: {
  customerId: string;
  openingBalanceRecorded?: boolean;
  role: StaffRole;
}) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [loadingHistory, setLoadingHistory] = useState<Record<HistoryKind, boolean>>({
    invoice: false,
    payment: false,
  });
  const [historyErrors, setHistoryErrors] = useState<Partial<Record<HistoryKind, string>>>({});

  const loadAccount = useCallback(async (signal?: AbortSignal) => {
    setState({ status: "loading" });
    try {
      const response = await getCustomerAccount(customerId, { signal });
      setState({ status: "ready", account: response.data });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setState({ status: "error", message: getLoadError(error, role) });
    }
  }, [customerId, role]);

  useEffect(() => {
    const controller = new AbortController();
    void loadAccount(controller.signal);
    return () => controller.abort();
  }, [loadAccount]);

  async function loadMore(kind: HistoryKind) {
    if (state.status !== "ready") return;
    const cursor = kind === "invoice"
      ? state.account.nextInvoiceCursor
      : state.account.nextPaymentCursor;
    if (!cursor || loadingHistory[kind]) return;

    setLoadingHistory((current) => ({ ...current, [kind]: true }));
    setHistoryErrors((current) => ({ ...current, [kind]: undefined }));
    try {
      const response = await getCustomerAccount(customerId, {
        ...(kind === "invoice" ? { invoiceCursor: cursor } : { paymentCursor: cursor }),
      });
      setState((current) => {
        if (current.status !== "ready") return current;
        const page = response.data;
        return {
          status: "ready",
          account: {
            ...current.account,
            ...(kind === "invoice"
              ? {
                  invoices: [...current.account.invoices, ...page.invoices],
                  nextInvoiceCursor: page.nextInvoiceCursor,
                }
              : {
                  payments: [...current.account.payments, ...page.payments],
                  nextPaymentCursor: page.nextPaymentCursor,
                }),
          },
        };
      });
    } catch (error) {
      setHistoryErrors((current) => ({
        ...current,
        [kind]: error instanceof ApiClientError
          ? error.message
          : "This history page could not be loaded. Please try again.",
      }));
    } finally {
      setLoadingHistory((current) => ({ ...current, [kind]: false }));
    }
  }

  if (state.status === "loading") {
    return <LoadingState label="Loading customer account..." />;
  }

  if (state.status === "error") {
    return (
      <ErrorState
        message={state.message}
        onRetry={() => void loadAccount()}
        title="Customer account unavailable"
      />
    );
  }

  const { account } = state;
  const hasTransactions = account.invoices.length > 0 || account.payments.length > 0;
  // Opening debt can be recorded once, and only before the customer's first invoice.
  const canRecordOpeningBalance =
    !account.openingBalanceVerifiedAt &&
    account.invoices.length === 0 &&
    !account.nextInvoiceCursor;
  const summary = [
    { label: "Opening debt", value: formatMoney(account.openingBalanceCents) },
    { label: "Account balance", value: formatMoney(account.signedBalanceCents) },
    { label: "Unpaid invoices", value: formatMoney(account.invoiceOutstandingTotalCents) },
    { label: "Excess pending review", value: formatMoney(account.excessPendingReviewTotalCents) },
  ];

  return (
    <div className="space-y-8">
      <header>
        <p className="text-sm font-semibold text-blue-800">Customer account</p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-slate-950">
          {account.customerName}
        </h1>
        <p className="mt-2 text-sm text-slate-600">{account.customerLocation}</p>
      </header>

      {openingBalanceRecorded && (
        <Alert variant="success">Opening balance recorded.</Alert>
      )}

      {role === "SUPERVISOR" && (
        <section aria-labelledby="opening-balance-title" className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="font-semibold text-slate-950" id="opening-balance-title">
              Opening balance verification
            </h2>
            {canRecordOpeningBalance && (
              <Link
                className="inline-flex min-h-10 items-center justify-center rounded-lg bg-blue-700 px-4 text-sm font-semibold text-white transition hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                href={`/supervisor/customers/${encodeURIComponent(customerId)}/opening-balance`}
              >
                Record opening balance
              </Link>
            )}
          </div>
          <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-slate-500">Source</dt>
              <dd className="mt-1 font-medium text-slate-900">{account.openingBalanceSource || "Not recorded"}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Verified by</dt>
              <dd className="mt-1 font-medium text-slate-900">{account.openingBalanceVerifiedByName || "Not recorded"}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Verification date</dt>
              <dd className="mt-1 font-medium text-slate-900">
                {account.openingBalanceVerifiedAt ? formatDate(account.openingBalanceVerifiedAt) : "Not recorded"}
              </dd>
            </div>
          </dl>
        </section>
      )}

      <section aria-label="Account summary" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {summary.map(({ label, value }) => (
          <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" key={label}>
            <h2 className="text-sm font-medium text-slate-600">{label}</h2>
            <p className="mt-3 text-2xl font-bold tabular-nums text-slate-950">{value}</p>
          </article>
        ))}
      </section>

      {!hasTransactions ? (
        <EmptyState
          description="Account totals above include the verified opening debt."
          title="No transactions yet"
        />
      ) : (
        <>
          <section aria-labelledby="invoice-history-title" className="space-y-4">
            <div>
              <h2 className="text-xl font-bold text-slate-950" id="invoice-history-title">Invoice history</h2>
              <p className="mt-1 text-sm text-slate-600">Invoices and outstanding amounts for this customer.</p>
            </div>
            {account.invoices.length === 0 ? (
              <EmptyState title="No invoices yet" />
            ) : (
              <Table caption="Invoice history" containerClassName="rounded-2xl border border-slate-200 bg-white shadow-sm">
                <TableHead>
                  <TableRow>
                    <TableHeaderCell>Invoice</TableHeaderCell>
                    <TableHeaderCell>Date</TableHeaderCell>
                    <TableHeaderCell>Total</TableHeaderCell>
                    <TableHeaderCell>Paid</TableHeaderCell>
                    <TableHeaderCell>Outstanding</TableHeaderCell>
                    <TableHeaderCell>Excess</TableHeaderCell>
                    <TableHeaderCell>Review</TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {account.invoices.map((invoice) => (
                    <TableRow key={invoice.id}>
                      <TableCell>
                        <Link className="font-semibold text-blue-800 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-blue-700" href={invoiceHref(role, invoice.id)}>
                          {invoice.invoiceNumber}
                        </Link>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{formatDate(invoice.createdAt)}</TableCell>
                      <TableCell className="whitespace-nowrap tabular-nums">{formatMoney(invoice.totalCents)}</TableCell>
                      <TableCell className="whitespace-nowrap tabular-nums">{formatMoney(invoice.paidCents)}</TableCell>
                      <TableCell className="whitespace-nowrap tabular-nums">{formatMoney(invoice.outstandingCents)}</TableCell>
                      <TableCell className="whitespace-nowrap tabular-nums">{formatMoney(invoice.excessPaymentCents)}</TableCell>
                      <TableCell>
                        {invoice.reviewRequired ? (
                          <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-900">Pending review</span>
                        ) : "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {account.invoices.filter((invoice) => invoice.reviewRequired && invoice.excessPaymentCents !== "0").map((invoice) => (
              <Alert key={invoice.id} title={`${invoice.invoiceNumber}: excess payment pending review`} variant="warning">
                No action is implied by this notice.{" "}
                <Link className="font-semibold underline focus-visible:outline-2 focus-visible:outline-blue-700" href={invoiceHref(role, invoice.id)}>
                  Review invoice
                </Link>
              </Alert>
            ))}
            {historyErrors.invoice && (
              <ErrorState message={historyErrors.invoice} onRetry={() => void loadMore("invoice")} title="Invoice history page unavailable" />
            )}
            {account.nextInvoiceCursor && (
              <Button loading={loadingHistory.invoice} onClick={() => void loadMore("invoice")} variant="secondary">
                Load more invoices
              </Button>
            )}
          </section>

          <section aria-labelledby="payment-history-title" className="space-y-4">
            <div>
              <h2 className="text-xl font-bold text-slate-950" id="payment-history-title">Payment history</h2>
              <p className="mt-1 text-sm text-slate-600">Each payment is listed separately and linked to its invoice.</p>
            </div>
            {account.payments.length === 0 ? (
              <EmptyState title="No payments yet" />
            ) : (
              <Table caption="Payment history" containerClassName="rounded-2xl border border-slate-200 bg-white shadow-sm">
                <TableHead>
                  <TableRow>
                    <TableHeaderCell>Payment date</TableHeaderCell>
                    <TableHeaderCell>Invoice</TableHeaderCell>
                    <TableHeaderCell>Amount</TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {account.payments.map((payment) => (
                    <TableRow key={payment.id}>
                      <TableCell className="whitespace-nowrap">{formatDate(payment.receivedAt)}</TableCell>
                      <TableCell>
                        <Link className="font-semibold text-blue-800 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-blue-700" href={invoiceHref(role, payment.invoiceId)}>
                          {payment.invoiceNumber}
                        </Link>
                      </TableCell>
                      <TableCell className="whitespace-nowrap tabular-nums">{formatMoney(payment.amountCents)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {historyErrors.payment && (
              <ErrorState message={historyErrors.payment} onRetry={() => void loadMore("payment")} title="Payment history page unavailable" />
            )}
            {account.nextPaymentCursor && (
              <Button loading={loadingHistory.payment} onClick={() => void loadMore("payment")} variant="secondary">
                Load more payments
              </Button>
            )}
          </section>
        </>
      )}
    </div>
  );
}
