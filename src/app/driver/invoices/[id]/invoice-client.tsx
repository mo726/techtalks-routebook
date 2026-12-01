"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import {
  ApiClientError,
  getInvoiceDetails,
} from "@/lib/api/client";
import type { InvoiceDetailsResponse } from "@/lib/api/contracts/invoice-details";
import {
  Alert,
  ErrorState,
  LoadingState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "@/components/ui";

type InvoiceDetails = InvoiceDetailsResponse["data"];

function formatMoney(cents: string): string {
  const amount = BigInt(cents);
  const whole = amount / 100n;
  const fraction = (amount % 100n).toString().padStart(2, "0");

  return `$${whole.toLocaleString("en-US")}.${fraction}`;
}

function formatDate(value: string): string {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function getErrorMessage(error: unknown): string {
  if (error instanceof ApiClientError) {
    if (error.status === 404) {
      return "Invoice not found or you do not have access to it.";
    }

    if (error.status === 401 || error.status === 403) {
      return "You are not authorized to view this invoice.";
    }

    return error.message;
  }

  return "An unexpected error occurred while loading the invoice.";
}

export function DriverInvoiceClient({
  invoiceId,
}: {
  invoiceId: string;
}) {
  const [data, setData] = useState<InvoiceDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    async function loadInvoice() {
      setLoading(true);
      setError(null);
      setData(null);

      try {
        const response = await getInvoiceDetails(
          invoiceId,
          controller.signal,
        );

        if (active) {
          setData(response.data);
        }
      } catch (caughtError) {
        if (
          active &&
          !(caughtError instanceof DOMException &&
            caughtError.name === "AbortError")
        ) {
          setError(getErrorMessage(caughtError));
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    void loadInvoice();

    return () => {
      active = false;
      controller.abort();
    };
  }, [invoiceId, reloadKey]);

  if (loading) {
    return <LoadingState label="Loading invoice details..." />;
  }

  if (error || !data) {
    return (
      <div className="space-y-4">
        <Link
          href="/driver/visits"
          className="inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
        >
          Back to visits
        </Link>

        <ErrorState
          title="Unable to load invoice"
          message={error ?? "Invoice details are unavailable."}
          onRetry={() => setReloadKey((key) => key + 1)}
        />
      </div>
    );
  }

  const { invoice, vanDay, visit, lines, payments, corrections, totals } =
    data;

  const outstanding = BigInt(totals.outstandingCents);
  const excess = BigInt(totals.excessPaymentCents);
  const canRecordPayment = outstanding > 0n && vanDay.state === "OPEN";

  return (
    <main className="mx-auto w-full max-w-5xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href={`/driver/visits#visit-${visit.id}`}
          className="inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
        >
          Back to visit
        </Link>

        {canRecordPayment && (
          <Link
            href={`/driver/visits#visit-${visit.id}`}
            className="inline-flex min-h-10 items-center justify-center rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            Record payment
          </Link>
        )}
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm text-slate-500">Invoice</p>
            <h1 className="mt-1 text-2xl font-bold text-slate-900">
              RB-{invoice.number.padStart(6, "0")}
            </h1>
            <p className="mt-2 text-sm text-slate-600">
              {visit.customerName}
            </p>
          </div>

          <div className="text-sm text-slate-600">
            <p>Date: {formatDate(invoice.createdAt)}</p>
            <p className="mt-1">Business date: {vanDay.businessDate}</p>
            <p className="mt-1">Van: {vanDay.vanCode}</p>
          </div>
        </div>
      </section>

      {totals.reviewRequired && excess > 0n && (
        <Alert
          variant="warning"
          title="Excess payment pending supervisor review"
        >
          {formatMoney(totals.excessPaymentCents)} excess payment is pending
          supervisor review. This amount is not a credit or a refund.
          No driver action is available.
        </Alert>
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-slate-900">
          Invoice items
        </h2>

        {lines.length === 0 ? (
          <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">
            No invoice items are available.
          </p>
        ) : (
          <Table containerClassName="rounded-xl border border-slate-200 bg-white">
            <TableHead>
              <TableRow>
                <TableHeaderCell>Product</TableHeaderCell>
                <TableHeaderCell>Quantity</TableHeaderCell>
                <TableHeaderCell>Unit price</TableHeaderCell>
                <TableHeaderCell>Amount</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {lines.map((line) => (
                <TableRow key={line.id}>
                  <TableCell>
                    <span className="font-medium text-slate-900">
                      {line.productName}
                    </span>
                    <span className="ml-1 text-slate-500">
                      ({line.unit})
                    </span>
                  </TableCell>
                  <TableCell>{line.quantity}</TableCell>
                  <TableCell>{formatMoney(line.unitPriceCents)}</TableCell>
                  <TableCell>{formatMoney(line.lineTotalCents)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-lg font-semibold text-slate-900">
          Payment summary
        </h2>

        <dl className="mt-4 space-y-3 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-slate-600">Invoice total</dt>
            <dd className="font-semibold text-slate-900">
              {formatMoney(totals.totalCents)}
            </dd>
          </div>

          <div className="flex justify-between gap-4">
            <dt className="text-slate-600">Total paid</dt>
            <dd className="font-semibold text-slate-900">
              {formatMoney(totals.paidCents)}
            </dd>
          </div>

          <div className="flex justify-between gap-4 border-t border-slate-200 pt-3">
            <dt className="font-semibold text-slate-900">Outstanding</dt>
            <dd className="font-bold text-slate-900">
              {formatMoney(totals.outstandingCents)}
            </dd>
          </div>
        </dl>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-slate-900">
          Payment history
        </h2>

        {payments.length === 0 ? (
          <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">
            No payments recorded.
          </p>
        ) : (
          <div className="space-y-3">
            {payments.map((payment) => (
              <article
                key={payment.id}
                className="rounded-xl border border-slate-200 bg-white p-4"
              >
                <div className="flex flex-wrap justify-between gap-2">
                  <p className="font-semibold text-slate-900">
                    {formatMoney(payment.amountCents)}
                  </p>
                  <p className="text-sm text-slate-500">
                    {formatDate(payment.receivedAt)}
                  </p>
                </div>
                <p className="mt-1 text-sm text-slate-600">
                  Received by: {payment.receivedBy}
                </p>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-slate-900">
          Correction history
        </h2>

        {corrections.length === 0 ? (
          <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">
            No corrections recorded.
          </p>
        ) : (
          <div className="space-y-3">
            {corrections.map((correction) => (
              <article
                key={correction.id}
                className="rounded-xl border border-slate-200 bg-white p-4"
              >
                <p className="font-semibold text-slate-900">
                  {correction.productName}: {correction.oldQuantity} →{" "}
                  {correction.newQuantity}
                </p>
                <p className="mt-1 text-sm text-slate-600">
                  Reason: {correction.reason}
                </p>
                <p className="mt-1 text-sm text-slate-600">
                  Corrected by: {correction.correctedBy}
                </p>
                <p className="mt-1 text-sm text-slate-500">
                  {formatDate(correction.correctedAt)}
                </p>
              </article>
            ))}
          </div>
        )}
      </section>

      <div className="pb-4">
        <Link
          href={`/driver/visits#visit-${visit.id}`}
          className="inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
        >
          Back to visit
        </Link>
      </div>
    </main>
  );
}
