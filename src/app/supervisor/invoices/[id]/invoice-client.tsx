"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";

import {
  Alert,
  Button,
  ErrorState,
  Input,
  LoadingState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "@/components/ui";
import { GuardedLink, useUnsavedChanges } from "@/components/unsaved-changes";
import {
  ApiClientError,
  correctInvoice,
  getInvoiceDetails,
  recoverInvoiceCorrection,
  type InvoiceCorrectionInput,
} from "@/lib/api/client";
import type { InvoiceCorrectionResponse } from "@/lib/api/contracts/invoice-correction";
import type { InvoiceDetailsResponse } from "@/lib/api/contracts/invoice-details";
import {
  clearPendingInvoiceCorrection,
  persistPendingInvoiceCorrection,
  readPendingInvoiceCorrection,
  type PendingInvoiceCorrection,
} from "@/lib/api/pending-invoice-correction";
import { formatMoney } from "@/lib/money";

type InvoiceDetails = InvoiceDetailsResponse["data"];
type FieldErrors = Partial<Record<"lineId" | "newQuantity" | "reason", string>>;
type ReceiptReason = "unchecked" | "missing" | "not_finalized" | "lookup_failed" | "invalid_receipt";
const TERMINAL_CORRECTION_REJECTIONS = new Set([
  "STALE_VERSION",
  "NO_CHANGE",
  "INSUFFICIENT_STOCK",
  "DAY_CLOSED",
  "DAY_NOT_OPEN",
]);

type CorrectionState =
  | { status: "submitting"; operation: PendingInvoiceCorrection }
  | {
      status: "uncertain";
      operation: PendingInvoiceCorrection;
      checking: boolean;
      retrying: boolean;
      receiptReason: ReceiptReason;
    }
  | {
      status: "confirmed";
      operation: PendingInvoiceCorrection;
      response: InvoiceCorrectionResponse;
    };

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function validateReason(value: string): string | undefined {
  const reason = value.trim();
  if (reason.includes("\0") || !reason.isWellFormed()) {
    return "Enter a valid text reason.";
  }
  const length = Array.from(reason).length;
  if (length < 5) return "Enter a reason with at least 5 characters.";
  if (length > 500) return "Keep the reason to 500 characters or fewer.";
  return undefined;
}

function focusCorrectionField(field: "lineId" | "newQuantity" | "reason") {
  const ids = {
    lineId: "correction-line",
    newQuantity: "correction-quantity",
    reason: "correction-reason",
  };
  window.requestAnimationFrame(() => document.getElementById(ids[field])?.focus());
}

function correctionErrorMessage(error: ApiClientError): string {
  switch (error.code) {
    case "UNAUTHENTICATED":
      return "Your session has expired. Sign in again before correcting this invoice.";
    case "STAFF_PROFILE_INACTIVE":
      return "Your staff profile is inactive. Contact an administrator before correcting this invoice.";
    case "ROLE_FORBIDDEN":
    case "FORBIDDEN":
      return "You are not authorized to correct this invoice.";
    case "NOT_FOUND":
      return "This invoice or invoice line could not be found.";
    case "STALE_VERSION":
      return "This invoice changed. Refresh it before correcting.";
    case "NO_CHANGE":
      return "Enter a quantity different from the current quantity.";
    case "INSUFFICIENT_STOCK":
      return "There is not enough available stock for that quantity.";
    case "DAY_CLOSED":
      return "This van day is closed. Corrections are disabled.";
    case "DAY_NOT_OPEN":
      return "This van day is not open. Corrections are disabled until its status changes.";
    case "INVALID_CSRF_TOKEN":
      return "The security token expired. Refresh the page before trying again.";
    case "INVALID_REQUEST":
      return "Check the quantity and reason, then try again.";
    case "KEY_REUSED":
    case "INVALID_IDEMPOTENCY_KEY":
    case "INVALID_OPERATION_RECEIPT":
      return "The correction could not be safely verified. Keep this operation unresolved and contact support.";
    default:
      return error.uncertain || error.status >= 500
        ? "The correction could not be confirmed. Check its saved operation status before continuing."
        : "The correction could not be completed. Review the invoice and try again.";
  }
}

type SupervisorInvoiceClientProps = {
  invoiceId: string;
  supervisorId: string;
};

export function SupervisorInvoiceClient(props: SupervisorInvoiceClientProps) {
  return <SupervisorInvoiceClientScope key={`${props.supervisorId}:${props.invoiceId}`} {...props} />;
}

function SupervisorInvoiceClientScope({
  invoiceId,
  supervisorId,
}: SupervisorInvoiceClientProps) {
  const [details, setDetails] = useState<InvoiceDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [lineId, setLineId] = useState("");
  const [newQuantity, setNewQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [requiresReview, setRequiresReview] = useState(false);
  const [serverDayClosed, setServerDayClosed] = useState(false);
  const [storageBlocked, setStorageBlocked] = useState<string | null>(null);
  const [storageReady, setStorageReady] = useState(false);
  const [receiptReason, setReceiptReason] = useState<ReceiptReason>("unchecked");
  const [correctionState, setCorrectionState] = useState<CorrectionState | null>(null);
  const submissionLock = useRef(false);
  const pendingSubmission = useRef<PendingInvoiceCorrection | null>(null);
  const mounted = useRef(true);
  const detailRequestSequence = useRef(0);

  const hasCorrectionDraft = lineId !== "" || newQuantity !== "" || reason !== "";
  const hasCorrectionDraftRef = useRef(hasCorrectionDraft);
  useLayoutEffect(() => {
    hasCorrectionDraftRef.current = hasCorrectionDraft;
  }, [hasCorrectionDraft]);
  const detailsSnapshot = useRef<InvoiceDetails | null>(null);
  useUnsavedChanges(
    `invoice-correction:${supervisorId}:${invoiceId}`,
    hasCorrectionDraft,
    correctionState?.status === "submitting" || correctionState?.status === "uncertain",
  );

  const loadDetails = useCallback(async (
    { requireDraftReview = false }: { requireDraftReview?: boolean } = {},
  ): Promise<boolean> => {
    const requestSequence = ++detailRequestSequence.current;
    const previousDetails = detailsSnapshot.current;
    const hadDraft = hasCorrectionDraftRef.current;
    setRefreshing(true);
    setDetailsError(null);
    try {
      const response = await getInvoiceDetails(invoiceId);
      if (!mounted.current || requestSequence !== detailRequestSequence.current) return false;
      if (response.data.invoice.id.toLowerCase() !== invoiceId.toLowerCase()) {
        throw new ApiClientError(
          "The invoice service returned a different invoice.",
          502,
          "INVALID_RESPONSE",
        );
      }
      if (
        requireDraftReview &&
        hadDraft &&
        previousDetails &&
        response.data.invoice.version !== previousDetails.invoice.version
      ) {
        setRequiresReview(true);
        setFormError("The invoice changed while this correction draft was open. Review the latest invoice before submitting it.");
      }
      detailsSnapshot.current = response.data;
      setDetails(response.data);
      setNeedsRefresh(false);
      return true;
    } catch (error) {
      if (!mounted.current || requestSequence !== detailRequestSequence.current) return false;
      setDetailsError(
        error instanceof ApiClientError
          ? error.status === 404
            ? "Invoice not found or you do not have access to it."
            : error.status === 401 || error.status === 403
              ? "You are not authorized to view this invoice."
              : error.message
          : "Invoice details could not be loaded.",
      );
      setNeedsRefresh(true);
      return false;
    } finally {
      if (mounted.current && requestSequence === detailRequestSequence.current) {
        setRefreshing(false);
        setLoading(false);
      }
    }
  }, [invoiceId]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    mounted.current = true;

    async function restorePendingOperation() {
      await Promise.resolve();
      if (!active) return;
      const stored = readPendingInvoiceCorrection(supervisorId, invoiceId);
      setStorageReady(true);
      if (stored.status === "blocked") {
        setStorageBlocked(stored.reason === "corrupt"
          ? "A saved correction record is damaged. It has been kept for safety; do not submit another correction from this invoice."
          : "Session storage is unavailable. A correction cannot be safely submitted or recovered in this browser session.");
      } else if (stored.status === "pending") {
        pendingSubmission.current = stored.operation;
        submissionLock.current = true;
        setCorrectionState({
          status: "uncertain",
          operation: stored.operation,
          checking: true,
          retrying: false,
          receiptReason: "unchecked",
        });
        try {
          const recovery = await recoverInvoiceCorrection(invoiceId, stored.operation.requestKey);
          if (!active) return;
          if (recovery.status === "confirmed") {
            const cleared = clearPendingInvoiceCorrection(stored.operation);
            setCorrectionState({ status: "confirmed", operation: stored.operation, response: recovery.response });
            if (cleared) {
              pendingSubmission.current = null;
            } else {
              setStorageBlocked("The correction succeeded, but its saved recovery record could not be cleared. Keep this invoice open and retry local cleanup before starting another correction.");
            }
            await loadDetails();
          } else {
            setReceiptReason(recovery.reason);
            setCorrectionState({
              status: "uncertain",
              operation: stored.operation,
              checking: false,
              retrying: false,
              receiptReason: recovery.reason,
            });
            setFormError(recovery.reason === "missing"
              ? "No receipt is available yet. The operation remains unresolved; use the same-key retry only if you want to resend the original request."
              : recovery.reason === "not_finalized"
                ? "The receipt is not finalized yet. Keep this operation unresolved and check again later."
                : recovery.reason === "invalid_receipt"
                  ? "The receipt could not be matched safely. Keep this operation unresolved and contact support."
                  : "The receipt could not be checked. Keep this operation unresolved and check again later.");
          }
        } catch {
          if (!active) return;
          setReceiptReason("lookup_failed");
          setCorrectionState({
            status: "uncertain",
            operation: stored.operation,
            checking: false,
            retrying: false,
            receiptReason: "lookup_failed",
          });
          setFormError("The correction remains unresolved because its receipt could not be verified.");
        } finally {
          submissionLock.current = false;
        }
      }
    }

    async function loadInitialDetails() {
      const requestSequence = ++detailRequestSequence.current;
      try {
        const response = await getInvoiceDetails(invoiceId, controller.signal);
        if (!active || requestSequence !== detailRequestSequence.current) return;
        if (response.data.invoice.id.toLowerCase() !== invoiceId.toLowerCase()) {
          throw new ApiClientError(
            "The invoice service returned a different invoice.",
            502,
            "INVALID_RESPONSE",
          );
        }
        detailsSnapshot.current = response.data;
        setDetails(response.data);
      } catch (error) {
        if (!active || requestSequence !== detailRequestSequence.current || (error instanceof DOMException && error.name === "AbortError")) return;
        setDetailsError(
          error instanceof ApiClientError
            ? error.status === 404
              ? "Invoice not found or you do not have access to it."
              : error.status === 401 || error.status === 403
                ? "You are not authorized to view this invoice."
                : error.message
            : "Invoice details could not be loaded.",
        );
        setNeedsRefresh(true);
      } finally {
        if (active && requestSequence === detailRequestSequence.current) setLoading(false);
      }
    }

    void restorePendingOperation();
    void loadInitialDetails();
    return () => {
      active = false;
      mounted.current = false;
      detailRequestSequence.current += 1;
      controller.abort();
    };
  }, [invoiceId, supervisorId, loadDetails]);

  const selectedLine = details?.lines.find((line) => line.id === lineId);
  const correctionPending = correctionState?.status === "submitting";
  const correctionUncertain = correctionState?.status === "uncertain";
  const canCorrect = details?.vanDay.state === "OPEN" &&
    storageReady &&
    !storageBlocked &&
    !needsRefresh &&
    !requiresReview &&
    !serverDayClosed &&
    !refreshing &&
    !correctionPending &&
    !correctionUncertain;

  function setField<K extends keyof FieldErrors>(field: K, value: string) {
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
    setFormError(null);
    if (field === "lineId") {
      setLineId(value);
      const line = details?.lines.find((item) => item.id === value);
      setNewQuantity(line ? String(line.quantity) : "");
    } else if (field === "newQuantity") {
      setNewQuantity(value);
    } else if (field === "reason") {
      setReason(value);
    }
  }

  function validateForm(): InvoiceCorrectionInput | null {
    const errors: FieldErrors = {};
    const quantityPattern = /^\d+$/;
    const parsedQuantity = quantityPattern.test(newQuantity)
      ? Number(newQuantity)
      : Number.NaN;

    if (!selectedLine) errors.lineId = "Select an invoice line.";
    if (!Number.isSafeInteger(parsedQuantity) || parsedQuantity < 1 || parsedQuantity > 1_000_000) {
      errors.newQuantity = "Enter a whole number from 1 to 1,000,000.";
    }
    const reasonError = validateReason(reason);
    if (reasonError) errors.reason = reasonError;

    setFieldErrors(errors);
    const firstInvalidField = (Object.keys(errors) as (keyof FieldErrors)[])[0];
    if (firstInvalidField) focusCorrectionField(firstInvalidField);
    if (Object.keys(errors).length > 0 || !selectedLine) return null;

    return {
      lineId: selectedLine.id,
      newQuantity: parsedQuantity,
      expectedInvoiceVersion: details!.invoice.version,
      reason: reason.trim(),
    };
  }

  async function showConfirmedCorrection(
    submission: PendingInvoiceCorrection,
    response: InvoiceCorrectionResponse,
  ) {
    const cleared = clearPendingInvoiceCorrection(submission);
    setCorrectionState({ status: "confirmed", operation: submission, response });
    setFormError(null);
    setFieldErrors({});
    setLineId("");
    setNewQuantity("");
    setReason("");
    if (cleared) {
      pendingSubmission.current = null;
      setStorageBlocked(null);
    } else {
      pendingSubmission.current = submission;
      setStorageBlocked("The correction succeeded, but its saved recovery record could not be cleared. Keep this invoice open and retry local cleanup before starting another correction.");
    }
    await loadDetails();
  }

  async function checkPendingOperation(
    operation: PendingInvoiceCorrection,
    isActive: () => boolean = () => mounted.current,
  ) {
    if (submissionLock.current) return;
    submissionLock.current = true;
    if (isActive()) {
      setCorrectionState({
        status: "uncertain",
        operation,
        checking: true,
        retrying: false,
        receiptReason: "missing",
      });
    }
    try {
      const result = await recoverInvoiceCorrection(invoiceId, operation.requestKey);
      if (!isActive()) return;
      if (result.status === "confirmed") {
        await showConfirmedCorrection(operation, result.response);
      } else {
        setReceiptReason(result.reason);
        setCorrectionState({
          status: "uncertain",
          operation,
          checking: false,
          retrying: false,
          receiptReason: result.reason,
        });
        setFormError(result.reason === "missing"
          ? "No receipt is available yet. The operation remains unresolved; use the same-key retry only if you want to resend the original request."
          : result.reason === "not_finalized"
            ? "The receipt is not finalized yet. Keep this operation unresolved and check again later."
            : result.reason === "invalid_receipt"
              ? "The receipt could not be matched safely. Keep this operation unresolved and contact support."
              : "The receipt could not be checked. Keep this operation unresolved and check again later.");
      }
    } catch {
      if (isActive()) {
        setReceiptReason("lookup_failed");
        setCorrectionState({
          status: "uncertain",
          operation,
          checking: false,
          retrying: false,
          receiptReason: "lookup_failed",
        });
        setFormError("The correction remains unresolved because its receipt could not be verified.");
      }
    } finally {
      submissionLock.current = false;
    }
  }

  async function retryPendingOperation() {
    const operation = pendingSubmission.current;
    if (!operation || submissionLock.current || correctionState?.status !== "uncertain" || correctionState.checking || correctionState.retrying) return;

    submissionLock.current = true;
    setCorrectionState({
      status: "uncertain",
      operation,
      checking: false,
      retrying: true,
      receiptReason,
    });
    try {
      const response = await correctInvoice(invoiceId, operation.input, operation.requestKey);
      await showConfirmedCorrection(operation, response);
    } catch (caught) {
      const error = caught instanceof ApiClientError
        ? caught
        : new ApiClientError("The correction retry could not be confirmed.", 0, "NETWORK_ERROR", true);
      let nextReceiptReason = receiptReason;
      // These errors are raised by execute() after runVanDayOperation has checked
      // for and replayed any committed receipt. Verify that no receipt exists
      // before treating this same-key retry as a terminal rejection.
      if (TERMINAL_CORRECTION_REJECTIONS.has(error.code)) {
        let receipt: Awaited<ReturnType<typeof recoverInvoiceCorrection>>;
        try {
          receipt = await recoverInvoiceCorrection(invoiceId, operation.requestKey);
        } catch {
          receipt = { status: "unresolved", reason: "lookup_failed" };
        }
        if (receipt.status === "confirmed") {
          await showConfirmedCorrection(operation, receipt.response);
          return;
        }
        if (receipt.reason === "missing") {
          const cleared = clearPendingInvoiceCorrection(operation);
          if (cleared) {
            pendingSubmission.current = null;
            setCorrectionState(null);
          } else {
            setStorageBlocked("The retry was rejected, but its saved recovery record could not be cleared. Keep it until local cleanup succeeds.");
            setCorrectionState({ status: "uncertain", operation, checking: false, retrying: false, receiptReason: "missing" });
          }
          setFormError(correctionErrorMessage(error));
          if (error.code === "STALE_VERSION" || error.code === "DAY_CLOSED" || error.code === "DAY_NOT_OPEN") {
            setNeedsRefresh(true);
            setRequiresReview(true);
            if (error.code === "DAY_CLOSED") setServerDayClosed(true);
            await loadDetails();
          }
          return;
        }
        nextReceiptReason = receipt.reason;
        setReceiptReason(receipt.reason);
      }

      // Authentication, request validation, infrastructure and lookup failures
      // cannot establish what happened to the earlier attempt.
      setCorrectionState({
        status: "uncertain",
        operation,
        checking: false,
        retrying: false,
        receiptReason: nextReceiptReason,
      });
      setFormError(`${correctionErrorMessage(error)} The original operation is still unresolved; its saved key and payload have been retained.`);
    } finally {
      submissionLock.current = false;
    }
  }

  async function retryLocalCleanup() {
    const operation = pendingSubmission.current;
    if (!operation || submissionLock.current) return;
    submissionLock.current = true;
    if (clearPendingInvoiceCorrection(operation)) {
      pendingSubmission.current = null;
      setStorageBlocked(null);
      setFormError(null);
    } else {
      setStorageBlocked("The saved recovery record is still present or inaccessible. No new correction can be submitted.");
    }
    submissionLock.current = false;
  }

  async function submitCorrection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submissionLock.current || pendingSubmission.current || !canCorrect) return;

    const input = validateForm();
    if (!input || !selectedLine) return;

    const submission: PendingInvoiceCorrection = {
      requestKey: globalThis.crypto.randomUUID(),
      input,
      oldQuantity: selectedLine.quantity,
      productName: selectedLine.productName,
      version: 1,
      supervisorId,
      invoiceId,
      state: "unresolved",
    };
    if (!persistPendingInvoiceCorrection(submission)) {
      setStorageBlocked("The correction could not be saved for recovery. No request was sent; enable session storage before trying again.");
      setFormError("The correction was not submitted because its recovery record could not be saved.");
      return;
    }
    submissionLock.current = true;
    pendingSubmission.current = submission;
    setCorrectionState({ status: "submitting", operation: submission });
    setFormError(null);

    try {
      const response = await correctInvoice(invoiceId, submission.input, submission.requestKey);
      await showConfirmedCorrection(submission, response);
    } catch (caught) {
      const error = caught instanceof ApiClientError
        ? caught
        : new ApiClientError(
          "Correction confirmation could not be received. The result is unresolved.",
          0,
          "NETWORK_ERROR",
          true,
        );

      if (error.uncertain || error.code === "KEY_REUSED") {
        setReceiptReason("unchecked");
        setCorrectionState({ status: "uncertain", operation: submission, checking: false, retrying: false, receiptReason: "unchecked" });
        setFormError("The correction result is not confirmed. Its saved request remains unresolved; check its receipt before deciding whether to retry.");
      } else {
        const cleared = clearPendingInvoiceCorrection(submission);
        if (cleared) {
          pendingSubmission.current = null;
          setCorrectionState(null);
        } else {
          setCorrectionState({ status: "uncertain", operation: submission, checking: false, retrying: false, receiptReason: "missing" });
          setStorageBlocked("The request was rejected, but its saved recovery record could not be cleared. Keep it until local cleanup succeeds.");
        }
        setFormError(correctionErrorMessage(error));
        if (error.code === "STALE_VERSION" || error.code === "DAY_CLOSED" || error.code === "DAY_NOT_OPEN") {
          setNeedsRefresh(true);
          setRequiresReview(true);
          if (error.code === "DAY_CLOSED") setServerDayClosed(true);
          await loadDetails();
        }
        if (error.code === "NO_CHANGE") {
          setFieldErrors((current) => ({ ...current, newQuantity: correctionErrorMessage(error) }));
          focusCorrectionField("newQuantity");
        }
        if (error.code === "INSUFFICIENT_STOCK") {
          setFieldErrors((current) => ({ ...current, newQuantity: correctionErrorMessage(error) }));
          focusCorrectionField("newQuantity");
        }
      }
    } finally {
      submissionLock.current = false;
    }
  }

  function acknowledgeLatestInvoice() {
    setRequiresReview(false);
    setNeedsRefresh(false);
    setFormError(null);
  }

  if (loading) return <LoadingState label="Loading invoice details..." />;

  if (!details) {
    return (
      <div className="space-y-4">
        <GuardedLink
          href="/supervisor/van-days"
          className="inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
        >
          Back to van days
        </GuardedLink>
        <ErrorState
          title="Unable to load invoice"
          message={detailsError ?? "Invoice details are unavailable."}
          onRetry={() => {
            setLoading(true);
            void loadDetails();
          }}
        />
        {storageBlocked ? <Alert variant="error" title="Correction recovery unavailable">{storageBlocked}</Alert> : null}
        {correctionUncertain && correctionState?.status === "uncertain" ? (
          <Alert variant="warning" title="Correction outcome unresolved">
            <p>{formError ?? "The saved correction remains unresolved."}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button disabled={correctionState.checking || correctionState.retrying} loading={correctionState.checking} onClick={() => void checkPendingOperation(correctionState.operation)} variant="secondary">Check correction status</Button>
              {correctionState.receiptReason === "missing" || correctionState.receiptReason === "lookup_failed" ? (
                <Button disabled={correctionState.checking || correctionState.retrying} loading={correctionState.retrying} onClick={() => void retryPendingOperation()} variant="secondary">Retry same correction</Button>
              ) : null}
            </div>
          </Alert>
        ) : null}
      </div>
    );
  }

  const { invoice, vanDay, visit, lines, payments, corrections, totals } = details;
  const accessLabel = serverDayClosed
    ? "The server reports this van day is closed. Corrections are disabled."
    : vanDay.state === "OPEN"
      ? "Corrections are available while this van day is open."
    : vanDay.state === "CLOSED"
      ? "This van day is closed. Invoice details are read-only."
      : "This van day is not open yet. Invoice details are read-only.";

  return (
    <main className="mx-auto w-full max-w-5xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <GuardedLink
          href="/supervisor/van-days"
          className="inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
        >
          Back to van days
        </GuardedLink>
        <Button disabled={refreshing || correctionPending || correctionUncertain} onClick={() => void loadDetails({ requireDraftReview: true })} variant="secondary">
          Refresh invoice details
        </Button>
      </div>

      {detailsError ? (
        <Alert variant="error" title="Invoice details may be out of date">
          <p>{detailsError}</p>
          <Button className="mt-3" disabled={refreshing} onClick={() => void loadDetails({ requireDraftReview: true })} variant="secondary">
            Try refreshing details
          </Button>
        </Alert>
      ) : null}

      {storageBlocked ? (
        <Alert variant="error" title="Correction recovery needs attention">
          <p>{storageBlocked}</p>
          {correctionState?.status === "confirmed" && storageBlocked ? (
            <Button className="mt-3" onClick={() => void retryLocalCleanup()} variant="secondary">Retry local cleanup</Button>
          ) : null}
        </Alert>
      ) : null}

      {requiresReview ? (
        <Alert variant="warning" title="Review the latest invoice before continuing">
          <p>{formError ?? "The invoice or van-day state changed. Refresh the details and review the current values before starting another correction."}</p>
          <Button className="mt-3" disabled={refreshing || needsRefresh} onClick={acknowledgeLatestInvoice} variant="secondary">I reviewed the latest invoice</Button>
        </Alert>
      ) : null}

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm text-slate-500">Invoice</p>
            <h1 className="mt-1 text-2xl font-bold text-slate-950">RB-{invoice.number.padStart(6, "0")}</h1>
            <p className="mt-2 break-words text-sm text-slate-600">{visit.customerName}</p>
          </div>
          <dl className="grid gap-1 text-sm text-slate-600 sm:text-right">
            <div><dt className="inline font-semibold">Van: </dt><dd className="inline">{vanDay.vanCode}</dd></div>
            <div><dt className="inline font-semibold">Business date: </dt><dd className="inline">{vanDay.businessDate}</dd></div>
            <div><dt className="inline font-semibold">Day status: </dt><dd className="inline">{vanDay.state}</dd></div>
            <div><dt className="inline font-semibold">Invoice date: </dt><dd className="inline">{formatDate(invoice.createdAt)}</dd></div>
          </dl>
        </div>
      </section>

      {totals.reviewRequired ? (
        <Alert variant="warning" title="Excess payment pending supervisor review">
          {formatMoney(totals.excessPaymentCents)} is pending review. This amount is not a refund or customer credit.
        </Alert>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-slate-950">Invoice lines</h2>
        {lines.length ? (
          <Table containerClassName="rounded-xl border border-slate-200 bg-white">
            <TableHead>
              <TableRow>
                <TableHeaderCell>Product</TableHeaderCell>
                <TableHeaderCell>Quantity</TableHeaderCell>
                <TableHeaderCell>Unit price</TableHeaderCell>
                <TableHeaderCell>Line total</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {lines.map((line) => (
                <TableRow key={line.id}>
                  <TableCell><span className="font-medium text-slate-950">{line.productName}</span> <span className="text-slate-500">({line.unit})</span></TableCell>
                  <TableCell>{line.quantity}</TableCell>
                  <TableCell>{formatMoney(line.unitPriceCents)}</TableCell>
                  <TableCell>{formatMoney(line.lineTotalCents)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">No invoice lines are available.</p>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <h2 className="text-lg font-semibold text-slate-950">Payment summary</h2>
        <dl className="mt-3 space-y-3 text-sm">
          <div className="flex justify-between gap-4"><dt className="text-slate-600">Invoice total</dt><dd className="font-semibold">{formatMoney(totals.totalCents)}</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-slate-600">Total paid</dt><dd className="font-semibold">{formatMoney(totals.paidCents)}</dd></div>
          <div className="flex justify-between gap-4 border-t border-slate-200 pt-3"><dt className="font-semibold">Outstanding</dt><dd className="font-bold">{formatMoney(totals.outstandingCents)}</dd></div>
        </dl>
        <p className="mt-3 text-xs text-slate-500">Payments remain unchanged by quantity corrections.</p>
        {payments.length > 0 ? (
          <p className="mt-2 text-sm text-slate-600">{payments.length} payment{payments.length === 1 ? "" : "s"} recorded.</p>
        ) : null}
      </section>

      {correctionState?.status === "confirmed" ? (
        <Alert variant="success" title="Correction confirmed">
          <p className="break-words">{correctionState.operation.productName}: {correctionState.operation.oldQuantity} to {correctionState.operation.input.newQuantity}.</p>
          <dl className="mt-3 grid gap-2 sm:grid-cols-2">
            <div><dt className="font-semibold">New invoice total</dt><dd>{formatMoney(correctionState.response.data.invoiceTotalCents)}</dd></div>
            <div><dt className="font-semibold">Outstanding</dt><dd>{formatMoney(correctionState.response.data.outstandingCents)}</dd></div>
            <div><dt className="font-semibold">Available stock after correction</dt><dd>{correctionState.response.data.availableQuantity}</dd></div>
            <div><dt className="font-semibold">Total paid (unchanged)</dt><dd>{formatMoney(correctionState.response.data.totalPaidCents)}</dd></div>
          </dl>
          {correctionState.response.data.reviewRequired ? (
            <p className="mt-3 font-semibold">{formatMoney(correctionState.response.data.excessPaymentCents)} excess payment is pending review.</p>
          ) : null}
        </Alert>
      ) : null}

      {correctionUncertain ? (
        <Alert variant="warning" title="Correction outcome unresolved">
          <p>{formError ?? "The correction may have been recorded. Do not start another correction while the result is unresolved."}</p>
          <p className="mt-2 text-sm">Saved request: {correctionState.operation.productName}, {correctionState.operation.oldQuantity} to {correctionState.operation.input.newQuantity}. The original invoice version and idempotency key will be reused.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              disabled={correctionState.checking || correctionState.retrying}
              loading={correctionState.checking}
              onClick={() => void checkPendingOperation(correctionState.operation)}
              variant="secondary"
            >
              Check correction status
            </Button>
            {correctionState.receiptReason === "missing" || correctionState.receiptReason === "lookup_failed" ? (
              <Button
                disabled={correctionState.checking || correctionState.retrying}
                loading={correctionState.retrying}
                onClick={() => void retryPendingOperation()}
                variant="secondary"
              >Retry same correction</Button>
            ) : null}
          </div>
        </Alert>
      ) : null}

      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-950">Correction history</h2>
          <p className="mt-1 text-sm text-slate-600">History is read from the invoice record.</p>
        </div>
        {corrections.length ? (
          <ol className="space-y-3">
            {corrections.map((correction) => (
              <li key={correction.id} className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="flex flex-wrap justify-between gap-2">
                  <p className="break-words font-semibold text-slate-950">{correction.productName}: {correction.oldQuantity} to {correction.newQuantity}</p>
                  <time className="text-sm text-slate-500" dateTime={correction.correctedAt}>{formatDate(correction.correctedAt)}</time>
                </div>
                <p className="mt-1 text-sm text-slate-600">Corrected by {correction.correctedBy}</p>
                <p className="mt-2 whitespace-pre-wrap break-words text-sm text-slate-800">{correction.reason}</p>
              </li>
            ))}
          </ol>
        ) : (
          <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">No corrections recorded.</p>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <h2 className="text-lg font-semibold text-slate-950">Correct a quantity</h2>
        <p className="mt-1 text-sm text-slate-600">{accessLabel}</p>
        <p className="mt-2 text-xs text-slate-500">Unresolved correction recovery is saved in this browser tab. It does not sync to other tabs and may be lost if this tab is closed.</p>

        {vanDay.state !== "OPEN" || serverDayClosed ? (
          <>
            <Alert className="mt-4" variant="info" title="Read-only invoice">{serverDayClosed ? "The server reports that this van day is closed. Corrections are disabled." : "Corrections are available only while the van day is OPEN."}</Alert>
            {hasCorrectionDraft ? (
              <Alert className="mt-4" variant="warning" title="Unsaved correction draft retained">
                <p>This draft cannot be submitted while the van day is not open.</p>
                <p className="mt-2">{selectedLine?.productName ?? "Selected invoice line"}: {newQuantity || "No quantity entered"}</p>
                {reason ? <p className="mt-1 whitespace-pre-wrap break-words">Reason: {reason}</p> : null}
              </Alert>
            ) : null}
          </>
        ) : (
          <form className="mt-4 space-y-4" noValidate onSubmit={(event) => void submitCorrection(event)}>
            <div className="space-y-1.5">
              <label className="block text-sm font-medium text-slate-800" htmlFor="correction-line">Invoice line</label>
              <select
                aria-describedby={fieldErrors.lineId ? "correction-line-error" : undefined}
                aria-invalid={Boolean(fieldErrors.lineId)}
                className={`min-h-11 w-full rounded-lg border bg-white px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:bg-slate-100 ${fieldErrors.lineId ? "border-red-500" : "border-slate-300"}`}
                disabled={!canCorrect}
                id="correction-line"
                onChange={(event) => setField("lineId", event.target.value)}
                value={lineId}
              >
                <option value="">Choose an invoice line</option>
                {lines.map((line) => <option key={line.id} value={line.id}>{line.productName} ({line.quantity} {line.unit})</option>)}
              </select>
              {fieldErrors.lineId ? <p className="text-sm text-red-700" id="correction-line-error" role="alert">{fieldErrors.lineId}</p> : null}
            </div>

            <Input
              disabled={!canCorrect}
              error={fieldErrors.newQuantity}
              inputMode="numeric"
              id="correction-quantity"
              label="New quantity"
              max={1_000_000}
              min={1}
              onChange={(event) => setField("newQuantity", event.target.value)}
              step={1}
              type="number"
              value={newQuantity}
            />

            <div className="space-y-1.5">
              <label className="block text-sm font-medium text-slate-800" htmlFor="correction-reason">Reason</label>
              <textarea
                aria-describedby={`correction-reason-hint${fieldErrors.reason ? " correction-reason-error" : ""}`}
                aria-invalid={Boolean(fieldErrors.reason)}
                className={`min-h-28 w-full resize-y rounded-lg border bg-white px-3 py-2.5 text-sm text-slate-950 outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:bg-slate-100 ${fieldErrors.reason ? "border-red-500" : "border-slate-300"}`}
                disabled={!canCorrect}
                id="correction-reason"
                onChange={(event) => setField("reason", event.target.value)}
                value={reason}
              />
              <p className="text-xs text-slate-500" id="correction-reason-hint">Required; 5 to 500 characters after trimming.</p>
              {fieldErrors.reason ? <p className="text-sm text-red-700" id="correction-reason-error" role="alert">{fieldErrors.reason}</p> : null}
            </div>

            {formError && !correctionUncertain ? <p className="text-sm text-red-700" role="alert">{formError}</p> : null}

            {needsRefresh ? (
              <Alert variant="warning" title="Refresh required">Refresh the invoice before submitting another correction.</Alert>
            ) : null}

            <Button disabled={!canCorrect || lines.length === 0} loading={correctionPending} type="submit">
              Submit correction
            </Button>
          </form>
        )}

        {refreshing ? <p className="mt-3 text-sm text-slate-600" role="status" aria-live="polite">Refreshing invoice details...</p> : null}
      </section>
    </main>
  );
}
