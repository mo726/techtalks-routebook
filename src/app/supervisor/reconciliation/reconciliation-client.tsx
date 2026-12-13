"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Input } from "@/components/ui/input";
import { LoadingState } from "@/components/ui/loading-state";
import { ApiClientError } from "@/lib/api/client";
import type { CloseDayResponse, ReconciliationPreviewResponse } from "@/lib/api/contracts/reconciliation";
import {
  clearPendingVanDayClose,
  persistPendingVanDayClose,
  readPendingVanDayClose,
  type PendingVanDayClose,
} from "@/lib/api/pending-van-day-close";
import {
  closeVanDay,
  getVanDayReconciliation,
  getVanDays,
  recoverVanDayClose,
  type CloseDayPayload,
  type VanDayRecord,
} from "@/lib/api/supervisor-van-days";
import { formatMoney } from "@/lib/money/format";
import { validateClosingCounts, validateCountedCash } from "@/lib/reconciliation/closing-input";

type Confirmation = {
  vanDayId: string;
  revision: number;
  request: CloseDayPayload;
  fingerprint: string;
};

type CloseNotice = {
  variant: "success" | "warning" | "error";
  title: string;
  message: string;
};

type PreviewLoadOptions = { preserveCounts?: boolean; showValidation?: boolean; preserveNotice?: boolean; restoreDraft?: boolean };
type UnsavedReconciliationDraft = {
  supervisorId: string;
  vanDayId: string;
  revision: number;
  productIds: string[];
  counts: Record<string, string>;
  countedCash: string;
};
type DraftNotice = { vanDayId: string; message: string };
type DaySwitchPrompt = { targetVanDayId: string; routeAlreadyChanged: boolean };
type CloseAttempt = "new" | "retry";
type CleanupDisposition = "confirmed" | "rejected";
type CloseAcceptance = (
  operation: PendingVanDayClose,
  response: CloseDayResponse,
  isActive?: () => boolean,
) => void;

const retryRejectionStatuses: Record<string, number> = {
  STALE_REVISION: 409,
  INCOMPLETE_COUNTS: 422,
  DAY_CLOSED: 409,
  DAY_NOT_OPEN: 409,
};

const initialDefinitiveRejections = new Set([
  "CSRF_UNAVAILABLE",
  "INVALID_CSRF_TOKEN",
  "INVALID_IDEMPOTENCY_KEY",
  "INVALID_REQUEST",
  "INVALID_VERSION",
  "INVALID_AMOUNT",
  "INCOMPLETE_COUNTS",
  "STALE_REVISION",
  "DAY_CLOSED",
  "DAY_NOT_OPEN",
  "NOT_FOUND",
  "FORBIDDEN",
  "UNAUTHENTICATED",
  "STAFF_PROFILE_INACTIVE",
  "ROLE_FORBIDDEN",
]);

function errorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof ApiClientError)) return fallback;
  const known: Record<string, string> = {
    INCOMPLETE_COUNTS: "Count every product in the latest preview, including products with zero expected stock.",
    STALE_REVISION: "Sales, payments or corrections may have changed this van day. Review the refreshed preview and confirm the counts again.",
    DAY_CLOSED: "This day has already been closed. Its saved reconciliation is shown below.",
    DAY_NOT_OPEN: "This day is still being prepared and cannot be closed.",
    INVALID_AMOUNT: "Enter a nonnegative cash amount with no more than two decimal places.",
    INVALID_VERSION: "The preview revision is invalid. Refresh the day before closing.",
    INVALID_CSRF_TOKEN: "The secure request was rejected. Refresh the page and try again.",
    CSRF_UNAVAILABLE: "The secure request could not be prepared. Try again.",
    NETWORK_ERROR: "The service could not be reached.",
    REQUEST_ABORTED: "The response was interrupted. Check the operation receipt before retrying.",
    INVALID_RESPONSE: "The server response could not be confirmed.",
    INVALID_OPERATION_RECEIPT: "The receipt did not confirm this closing. Its outcome remains unresolved.",
    OPERATION_NOT_FOUND: "No receipt is available yet. The closing outcome remains unresolved.",
    OPERATION_NOT_FINALIZED: "The receipt is not finalized yet. The closing outcome remains unresolved.",
    IDEMPOTENCY_KEY_REUSED: "The server could not match this key to the saved closing request. Keep the operation unresolved and contact support.",
    TEMPORARY_DATABASE_FAILURE: "The server could not confirm the closing because of temporary contention. Check the receipt before retrying.",
    INTERNAL_ERROR: "The server could not confirm the closing. Check its receipt before retrying.",
    INVALID_IDEMPOTENCY_KEY: "The saved operation key was rejected. Keep the closing unresolved and contact support.",
    INVALID_REQUEST_BODY: "The server rejected the saved request format. Keep the closing unresolved and contact support.",
  };
  if (error.status === 401 || error.status === 403) {
    return "Your session may have expired or this account cannot access this closing. Sign in again or contact an administrator.";
  }
  return known[error.code] ?? fallback;
}

function storageBlockMessage(reason: "unavailable" | "corrupt"): string {
  return reason === "corrupt"
    ? "A saved closing record is damaged or uses an unsupported version. It has been preserved; do not submit another close for this day."
    : "Tab-scoped recovery storage is unavailable. The closing is blocked because its key and exact request cannot be preserved safely.";
}

function unresolvedReceiptMessage(reason: string): string {
  if (reason === "missing") return "No receipt is available yet. A lost response does not mean the close failed; check again or retry only the original request and key.";
  if (reason === "not_finalized") return "The receipt is not finalized. The close outcome remains unresolved; check again later or retry only the original request and key.";
  return "The receipt could not confirm this close. The outcome remains unresolved; check again or retry only the original request and key.";
}

function signedCash(cents: string): string {
  return BigInt(cents) > 0n ? `+${formatMoney(cents)}` : formatMoney(cents);
}

function cashInputFromCents(cents: string): string {
  const amount = BigInt(cents);
  return `${amount / 100n}.${(amount % 100n).toString().padStart(2, "0")}`;
}

function differenceKind(value: number | string): "Shortage" | "Surplus" | "Balanced" {
  const amount = typeof value === "number" ? value : BigInt(value);
  return amount < 0 ? "Shortage" : amount > 0 ? "Surplus" : "Balanced";
}

function signedQuantity(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

function confirmationFingerprint(vanDayId: string, request: CloseDayPayload): string {
  return JSON.stringify({ vanDayId, request });
}

function reconciliationDraftKey(supervisorId: string, vanDayId: string) {
  return `${supervisorId.toLowerCase()}:${vanDayId.toLowerCase()}`;
}

function sortedProductIds(productIds: string[]) {
  return productIds.map((id) => id.toLowerCase()).sort();
}

function hasCountInput(counts: Record<string, string>, countedCash: string) {
  return countedCash !== "" || Object.values(counts).some((value) => value !== "");
}

function closeResponseSummary(response: CloseDayResponse, productNames: Record<string, string>) {
  return (
    <section aria-labelledby="confirmed-result-heading" className="rounded-2xl border border-emerald-300 bg-emerald-50 p-4 sm:p-6">
      <h2 className="text-lg font-semibold text-emerald-950" id="confirmed-result-heading">Closing confirmed</h2>
      <p className="mt-1 text-sm text-emerald-900">The day is CLOSED. These are the authoritative differences returned by the server.</p>
      <div className="mt-4 space-y-3">
        {response.data.products.map((product) => (
          <article className="rounded-lg border border-emerald-200 bg-white p-3" key={product.productId}>
            <p className="break-words text-sm font-semibold text-slate-950">{productNames[product.productId] ?? `Product ${product.productId}`}</p>
            <p className="mt-1 font-semibold text-slate-950">
              {differenceKind(product.differenceQuantity)}: {product.expectedQuantity} expected, {product.countedQuantity} counted ({signedQuantity(product.differenceQuantity)})
            </p>
          </article>
        ))}
      </div>
      <div className="mt-4 rounded-lg border border-emerald-200 bg-white p-3">
        <p className="font-semibold text-slate-950">
          {differenceKind(response.data.cash.differenceCents)}: {formatMoney(response.data.cash.expectedCents)} expected, {formatMoney(response.data.cash.countedCents)} counted ({signedCash(response.data.cash.differenceCents)})
        </p>
      </div>
    </section>
  );
}

export function SupervisorReconciliationClient({
  supervisorId,
  initialVanDayId = "",
}: {
  supervisorId: string;
  initialVanDayId?: string;
}) {
  const router = useRouter();
  const [days, setDays] = useState<VanDayRecord[]>([]);
  const [dayListLoading, setDayListLoading] = useState(true);
  const [dayListError, setDayListError] = useState<string | null>(null);
  const [selectedVanDayId, setSelectedVanDayId] = useState(initialVanDayId);
  const selectedVanDayRef = useRef(initialVanDayId);
  const [storageReady, setStorageReady] = useState(false);
  const [storageBlocked, setStorageBlocked] = useState<string | null>(null);
  const dayListSequence = useRef(0);
  const dayListAbort = useRef<AbortController | null>(null);
  const previewSequence = useRef(0);
  const previewAbort = useRef<AbortController | null>(null);
  const recoverySequence = useRef(0);
  const previewRef = useRef<ReconciliationPreviewResponse | null>(null);
  const operationLock = useRef(false);
  const pendingCloseRef = useRef<PendingVanDayClose | null>(null);
  const cleanupRef = useRef<{ operation: PendingVanDayClose; disposition: CleanupDisposition } | null>(null);
  const screenActive = useRef(true);
  const acceptCloseRef = useRef<CloseAcceptance>(() => undefined);

  const [preview, setPreview] = useState<ReconciliationPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(Boolean(initialVanDayId));
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [countedCash, setCountedCash] = useState("");
  const draftsRef = useRef<Record<string, UnsavedReconciliationDraft>>({});
  const draftRestoreRetries = useRef(new Set<string>());
  const [draftNotice, setDraftNotice] = useState<DraftNotice | null>(null);
  const [daySwitchPrompt, setDaySwitchPrompt] = useState<DaySwitchPrompt | null>(null);
  const [validationVisible, setValidationVisible] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [pendingClose, setPendingClose] = useState<PendingVanDayClose | null>(null);
  const [operationState, setOperationState] = useState<"persisting" | "submitting" | "checking" | "unresolved" | "cleanup" | null>(null);
  const [closeNotice, setCloseNotice] = useState<CloseNotice | null>(null);
  const [confirmedByDay, setConfirmedByDay] = useState<Record<string, CloseDayResponse>>({});
  const [productNamesByDay, setProductNamesByDay] = useState<Record<string, Record<string, string>>>({});
  const [announcement, setAnnouncement] = useState("");
  const confirmationHeadingRef = useRef<HTMLHeadingElement>(null);
  const reviewButtonRef = useRef<HTMLButtonElement>(null);
  const daySwitchHeadingRef = useRef<HTMLHeadingElement>(null);
  const daySelectorRef = useRef<HTMLSelectElement>(null);
  const switchPromptWasOpen = useRef(false);

  const replaceDrafts = useCallback((next: Record<string, UnsavedReconciliationDraft>) => {
    draftsRef.current = next;
  }, []);

  const clearDraft = useCallback((vanDayId: string) => {
    const key = reconciliationDraftKey(supervisorId, vanDayId);
    if (!(key in draftsRef.current)) return;
    const next = { ...draftsRef.current };
    delete next[key];
    replaceDrafts(next);
  }, [replaceDrafts, supervisorId]);

  const storeDraft = useCallback((vanDayId: string, nextCounts: Record<string, string>, nextCash: string) => {
    const currentPreview = previewRef.current;
    if (!currentPreview || currentPreview.data.vanDay.id.toLowerCase() !== vanDayId.toLowerCase() ||
        currentPreview.data.vanDay.state !== "OPEN" || currentPreview.data.status !== "PREVIEW") return;
    const key = reconciliationDraftKey(supervisorId, vanDayId);
    if (!hasCountInput(nextCounts, nextCash)) {
      clearDraft(vanDayId);
      return;
    }
    replaceDrafts({
      ...draftsRef.current,
      [key]: {
        supervisorId,
        vanDayId,
        revision: currentPreview.data.vanDay.revision,
        productIds: currentPreview.data.products.map(({ productId }) => productId),
        counts: { ...nextCounts },
        countedCash: nextCash,
      },
    });
  }, [clearDraft, replaceDrafts, supervisorId]);

  const fetchAllVanDays = useCallback(async () => {
    const sequence = ++dayListSequence.current;
    dayListAbort.current?.abort();
    const controller = new AbortController();
    dayListAbort.current = controller;
    try {
      const allDays: VanDayRecord[] = [];
      const seenCursors = new Set<string>();
      let cursor: string | null = null;
      do {
        const page = await getVanDays({ cursor, limit: 100, signal: controller.signal });
        if (sequence !== dayListSequence.current) return;
        allDays.push(...page.data.vanDays);
        const nextCursor = page.data.nextCursor;
        if (nextCursor && seenCursors.has(nextCursor)) {
          throw new ApiClientError("The van-day list pagination did not advance.", 502, "INVALID_RESPONSE");
        }
        if (nextCursor) seenCursors.add(nextCursor);
        cursor = nextCursor;
      } while (cursor);

      if (sequence === dayListSequence.current) setDays(allDays);
    } catch (error) {
      if (sequence === dayListSequence.current && !(error instanceof DOMException && error.name === "AbortError")) {
        setDayListError(errorMessage(error, "Van days could not be loaded."));
        setDays([]);
      }
    } finally {
      if (sequence === dayListSequence.current) setDayListLoading(false);
    }
  }, []);

  const loadPreview = useCallback(async (
    vanDayId: string,
    { preserveCounts = false, showValidation = false, preserveNotice = false, restoreDraft = false }: PreviewLoadOptions = {},
  ) => {
    if (restoreDraft) draftRestoreRetries.current.add(vanDayId);
    const sequence = ++previewSequence.current;
    previewAbort.current?.abort();
    const controller = new AbortController();
    previewAbort.current = controller;
    try {
      const result = await getVanDayReconciliation(vanDayId, { signal: controller.signal });
      if (sequence !== previewSequence.current || selectedVanDayRef.current !== vanDayId) return;

      previewRef.current = result;
      setPreview(result);
      setDays((previous) => previous.map((day) => day.id === result.data.vanDay.id
        ? { ...day, state: result.data.vanDay.state, revision: result.data.vanDay.revision }
        : day));
      if (restoreDraft && pendingCloseRef.current?.vanDayId.toLowerCase() === vanDayId.toLowerCase()) {
        // A submitted operation owns its original counts. Never let an unsaved
        // draft overwrite the pending request while its receipt is unresolved.
      } else if (restoreDraft) {
        const key = reconciliationDraftKey(supervisorId, vanDayId);
        const draft = draftsRef.current[key];
        const productIds = result.data.products.map(({ productId }) => productId);
        const isClosed = result.data.vanDay.state === "CLOSED" || result.data.status === "SAVED";
        if (isClosed) {
          clearDraft(vanDayId);
          setCounts({});
          setCountedCash("");
          setDraftNotice(null);
        } else if (draft) {
          const belongsToSelection = draft.supervisorId.toLowerCase() === supervisorId.toLowerCase() &&
            draft.vanDayId.toLowerCase() === vanDayId.toLowerCase();
          const sameRevision = draft.revision === result.data.vanDay.revision;
          const sameProducts = JSON.stringify(sortedProductIds(draft.productIds)) ===
            JSON.stringify(sortedProductIds(productIds));
          if (belongsToSelection && sameRevision && sameProducts) {
            setCounts(Object.fromEntries(productIds.map((productId) => [productId, draft.counts[productId] ?? ""])));
            setCountedCash(draft.countedCash);
            setDraftNotice(null);
          } else {
            clearDraft(vanDayId);
            setCounts(Object.fromEntries(productIds.map((productId) => [productId, ""])));
            setCountedCash("");
            const reason = !sameRevision
              ? `The saved counts are for revision ${draft.revision}; this day is now revision ${result.data.vanDay.revision}.`
              : "The set of loaded products changed while this draft was saved.";
            setDraftNotice({
              vanDayId,
              message: `${reason} The old counts were not restored. Count every product and cash again before closing.`,
            });
          }
        } else {
          setCounts(Object.fromEntries(productIds.map((productId) => [productId, ""])));
          setCountedCash("");
          setDraftNotice(null);
        }
      } else {
        setCounts((previous) => Object.fromEntries(
          result.data.products.map(({ productId }) => [
            productId,
            preserveCounts ? previous[productId] ?? "" : "",
          ]),
        ));
        if (!preserveCounts) setCountedCash("");
      }
      setValidationVisible(showValidation);
      if (!preserveNotice) setCloseNotice(null);
      if (restoreDraft) draftRestoreRetries.current.delete(vanDayId);
    } catch (error) {
      if (sequence === previewSequence.current && selectedVanDayRef.current === vanDayId && !(error instanceof DOMException && error.name === "AbortError")) {
        previewRef.current = null;
        setPreview(null);
        setPreviewError(errorMessage(error, "The reconciliation could not be loaded."));
      }
    } finally {
      if (sequence === previewSequence.current && selectedVanDayRef.current === vanDayId) {
        setPreviewLoading(false);
      }
    }
  }, [clearDraft, supervisorId]);

  const refreshPreview = useCallback((vanDayId: string, options: PreviewLoadOptions = {}) => {
    setPreviewLoading(true);
    setPreviewError(null);
    setPreview(null);
    setConfirmation(null);
    void loadPreview(vanDayId, options);
  }, [loadPreview]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => active ? fetchAllVanDays() : undefined);
    return () => {
      active = false;
      dayListSequence.current += 1;
      dayListAbort.current?.abort();
    };
  }, [fetchAllVanDays]);

  useEffect(() => {
    screenActive.current = true;
    return () => {
      screenActive.current = false;
      recoverySequence.current += 1;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const sequence = ++recoverySequence.current;
    const vanDayId = selectedVanDayId;
    void Promise.resolve().then(async () => {
      if (!active) return;
      if (!vanDayId) {
        setStorageReady(true);
        return;
      }

      const stored = readPendingVanDayClose(supervisorId, vanDayId);
      if (!active || sequence !== recoverySequence.current || selectedVanDayRef.current !== vanDayId) return;
      if (stored.status === "blocked") {
        pendingCloseRef.current = null;
        cleanupRef.current = null;
        setPendingClose(null);
        setOperationState(null);
        setStorageReady(true);
        setStorageBlocked(storageBlockMessage(stored.reason));
        return;
      }

      setStorageBlocked(null);
      setStorageReady(true);
      if (stored.status === "empty") {
        pendingCloseRef.current = null;
        cleanupRef.current = null;
        setPendingClose(null);
        setOperationState(null);
        return;
      }

      const operation = stored.operation;
      pendingCloseRef.current = operation;
      cleanupRef.current = null;
      setPendingClose(operation);
      setCounts(Object.fromEntries(operation.request.counts.map(({ productId, countedQuantity }) => [productId, String(countedQuantity)])));
      setCountedCash(cashInputFromCents(operation.request.countedCashCents));
      setOperationState("checking");
      setCloseNotice({
        variant: "warning",
        title: "Checking saved closing operation",
        message: "The original key and request were restored from this tab. No closing mutation will be sent automatically.",
      });
      operationLock.current = true;
      const isCurrent = () => active && screenActive.current &&
        sequence === recoverySequence.current &&
        selectedVanDayRef.current.toLowerCase() === vanDayId.toLowerCase() &&
        supervisorId.toLowerCase() === operation.supervisorId.toLowerCase();
      try {
        const result = await recoverVanDayClose(operation.vanDayId, operation.requestKey);
        if (!isCurrent()) return;
        if (result.status === "confirmed") {
          acceptCloseRef.current(operation, result.response, isCurrent);
        } else {
          setOperationState("unresolved");
          setCloseNotice({
            variant: "warning",
            title: "Closing outcome unresolved",
            message: result.error
              ? `${errorMessage(result.error, unresolvedReceiptMessage(result.reason))} The saved request remains unchanged.`
              : `${unresolvedReceiptMessage(result.reason)} The saved request remains unchanged.`,
          });
        }
      } catch (error) {
        if (isCurrent()) {
          setOperationState("unresolved");
          setCloseNotice({
            variant: "warning",
            title: "Closing outcome unresolved",
            message: `${errorMessage(error, "The receipt could not be checked.")} The saved request remains unchanged. No new closing was submitted.`,
          });
        }
      } finally {
        if (isCurrent()) operationLock.current = false;
      }
    });
    return () => {
      active = false;
    };
  }, [selectedVanDayId, supervisorId]);

  useEffect(() => {
    const vanDayId = selectedVanDayId;
    if (!vanDayId) {
      previewRef.current = null;
      return;
    }
    let active = true;
    void Promise.resolve().then(() => active ? loadPreview(vanDayId, { restoreDraft: true }) : undefined);
    return () => {
      active = false;
      previewSequence.current += 1;
      previewAbort.current?.abort();
    };
  }, [loadPreview, selectedVanDayId]);

  useEffect(() => {
    previewRef.current = preview;
  }, [preview]);

  useEffect(() => () => {
    previewSequence.current += 1;
    previewAbort.current?.abort();
  }, []);

  useEffect(() => {
    if (confirmation) confirmationHeadingRef.current?.focus();
  }, [confirmation]);

  const previousSupervisorId = useRef(supervisorId);
  useEffect(() => {
    if (previousSupervisorId.current === supervisorId) return;
    previousSupervisorId.current = supervisorId;
    setCounts({});
    setCountedCash("");
    setDraftNotice(null);
    setDaySwitchPrompt(null);
  }, [supervisorId]);

  useEffect(() => {
    if (daySwitchPrompt) {
      daySwitchHeadingRef.current?.focus();
      switchPromptWasOpen.current = true;
    } else if (switchPromptWasOpen.current) {
      daySelectorRef.current?.focus();
      switchPromptWasOpen.current = false;
    }
  }, [daySwitchPrompt]);

  const selectedDay = useMemo(
    () => days.find((day) => day.id === selectedVanDayId) ?? null,
    [days, selectedVanDayId],
  );
  const previewData = preview?.data ?? null;
  const confirmedResult = selectedVanDayId ? confirmedByDay[selectedVanDayId] ?? null : null;
  const editable = storageReady && !storageBlocked &&
    !confirmedResult && previewData?.vanDay.state === "OPEN" && previewData.status === "PREVIEW";
  const isClosed = Boolean(confirmedResult) || (previewData?.vanDay.state === "CLOSED" && previewData.status === "SAVED");
  const isLocked = operationState !== null || pendingClose !== null;
  const selectionLocked = isLocked || Boolean(selectedVanDayId && !storageReady) || Boolean(daySwitchPrompt);

  const countValidation = useMemo(() => {
    if (!previewData) return null;
    return validateClosingCounts(
      previewData.products,
      previewData.products.map(({ productId }) => ({
        productId,
        countedQuantity: counts[productId] ?? "",
      })),
    );
  }, [counts, previewData]);
  const cashValidation = useMemo(() => validateCountedCash(countedCash), [countedCash]);

  const changeVanDay = useCallback((vanDayId: string, updateUrl = true) => {
    if (operationLock.current || pendingCloseRef.current) return;
    selectedVanDayRef.current = vanDayId;
    previewSequence.current += 1;
    previewAbort.current?.abort();
    previewRef.current = null;
    setSelectedVanDayId(vanDayId);
    setStorageReady(!vanDayId);
    setStorageBlocked(null);
    cleanupRef.current = null;
    pendingCloseRef.current = null;
    setPendingClose(null);
    setOperationState(null);
    setPreview(null);
    setPreviewLoading(Boolean(vanDayId));
    setPreviewError(null);
    setCounts({});
    setCountedCash("");
    setDraftNotice(null);
    setValidationVisible(false);
    setConfirmation(null);
    setCloseNotice(null);
    setAnnouncement("");
    if (updateUrl) {
      const url = vanDayId
        ? `/supervisor/reconciliation?vanDayId=${encodeURIComponent(vanDayId)}`
        : "/supervisor/reconciliation";
      router.replace(url, { scroll: false });
    }
  }, [router]);

  const selectVanDay = useCallback((vanDayId: string, updateUrl = true) => {
    if (operationLock.current || pendingCloseRef.current || vanDayId === selectedVanDayRef.current) return;
    if (hasCountInput(counts, countedCash)) {
      setDaySwitchPrompt({ targetVanDayId: vanDayId, routeAlreadyChanged: !updateUrl });
      return;
    }
    changeVanDay(vanDayId, updateUrl);
  }, [changeVanDay, countedCash, counts]);

  const selectVanDayRef = useRef(selectVanDay);
  useEffect(() => {
    selectVanDayRef.current = selectVanDay;
  }, [selectVanDay]);

  useEffect(() => {
    if (initialVanDayId === selectedVanDayRef.current) return;
    if (operationLock.current || pendingCloseRef.current) return;
    selectVanDayRef.current(initialVanDayId, false);
  }, [initialVanDayId]);

  const continueEditingDay = useCallback(() => {
    const prompt = daySwitchPrompt;
    setDaySwitchPrompt(null);
    if (prompt?.routeAlreadyChanged) {
      const vanDayId = selectedVanDayRef.current;
      router.replace(vanDayId
        ? `/supervisor/reconciliation?vanDayId=${encodeURIComponent(vanDayId)}`
        : "/supervisor/reconciliation", { scroll: false });
    }
  }, [daySwitchPrompt, router]);

  const resolveDaySwitch = useCallback((discard: boolean) => {
    const prompt = daySwitchPrompt;
    if (!prompt || operationLock.current || pendingCloseRef.current) return;
    const currentVanDayId = selectedVanDayRef.current;
    if (discard && currentVanDayId) clearDraft(currentVanDayId);
    setDaySwitchPrompt(null);
    changeVanDay(prompt.targetVanDayId);
  }, [changeVanDay, clearDraft, daySwitchPrompt]);

  const currentValidation = useCallback(() => {
    const currentPreview = previewRef.current;
    if (!currentPreview || currentPreview.data.vanDay.state !== "OPEN" || currentPreview.data.status !== "PREVIEW") {
      return { valid: false as const, reason: "preview" as const };
    }
    const countResult = validateClosingCounts(
      currentPreview.data.products,
      currentPreview.data.products.map(({ productId }) => ({
        productId,
        countedQuantity: counts[productId] ?? "",
      })),
    );
    const cashResult = validateCountedCash(countedCash);
    if (!countResult.valid || !cashResult.valid) {
      return { valid: false as const, reason: "fields" as const };
    }
    return {
      valid: true as const,
      request: {
        expectedRevision: currentPreview.data.vanDay.revision,
        countedCashCents: cashResult.cents,
        counts: countResult.counts,
      } satisfies CloseDayPayload,
    };
  }, [countedCash, counts]);

  function countError(productId: string): string | undefined {
    if (!validationVisible || !countValidation || countValidation.valid) return undefined;
    if (countValidation.issues.quantityErrors[productId]) return countValidation.issues.quantityErrors[productId];
    if (countValidation.issues.missingProductIds.includes(productId)) return "Enter a count for this loaded product.";
    return undefined;
  }

  function cashError(): string | undefined {
    if (!validationVisible || cashValidation.valid) return undefined;
    if (cashValidation.reason === "required") return "Enter the counted cash amount, including zero if none was collected.";
    if (cashValidation.reason === "out_of_range") return "Cash exceeds the supported maximum amount.";
    return "Enter a nonnegative dollar amount with no more than two decimal places.";
  }

  function showValidationAndFocus() {
    setValidationVisible(true);
    if (countValidation && !countValidation.valid) {
      const productId = countValidation.issues.missingProductIds[0] ??
        Object.keys(countValidation.issues.quantityErrors)[0];
      if (productId) {
        document.getElementById(`counted-${productId}`)?.focus();
        return;
      }
    }
    if (!cashValidation.valid) {
      document.getElementById("counted-cash")?.focus();
      return;
    }
    reviewButtonRef.current?.focus();
  }

  function requestConfirmation(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isLocked || operationLock.current) return;
    const result = currentValidation();
    if (!result.valid) {
      showValidationAndFocus();
      return;
    }
    const vanDayId = selectedVanDayId;
    if (!vanDayId || !previewData) return;
    setValidationVisible(false);
    setConfirmation({
      vanDayId,
      revision: previewData.vanDay.revision,
      request: result.request,
      fingerprint: confirmationFingerprint(vanDayId, result.request),
    });
  }

  function isCurrentOperation(operation: PendingVanDayClose, isActive: () => boolean = () => screenActive.current): boolean {
    return isActive() &&
      selectedVanDayRef.current.toLowerCase() === operation.vanDayId.toLowerCase() &&
      supervisorId.toLowerCase() === operation.supervisorId.toLowerCase();
  }

  function retainUnresolved(operation: PendingVanDayClose, message: string) {
    pendingCloseRef.current = operation;
    cleanupRef.current = null;
    setPendingClose(operation);
    setOperationState("unresolved");
    setCloseNotice({ variant: "warning", title: "Closing outcome unresolved", message });
    setAnnouncement("Closing outcome unresolved. No new operation key was generated.");
  }

  function retainForLocalCleanup(
    operation: PendingVanDayClose,
    disposition: CleanupDisposition,
    message: string,
  ) {
    pendingCloseRef.current = operation;
    cleanupRef.current = { operation, disposition };
    setPendingClose(operation);
    setOperationState("cleanup");
    setStorageBlocked("The operation result is settled, but its matching recovery record could not be safely cleared. The day stays locked until local cleanup succeeds.");
    setCloseNotice({
      variant: "warning",
      title: disposition === "confirmed" ? "Closing confirmed · cleanup required" : "Rejection confirmed · cleanup required",
      message,
    });
  }

  function acceptClose(operation: PendingVanDayClose, response: CloseDayResponse, isActive?: () => boolean) {
    if (!isCurrentOperation(operation, isActive)) return;
    const { vanDayId } = operation;
    clearDraft(vanDayId);
    if (selectedVanDayRef.current.toLowerCase() === vanDayId.toLowerCase()) {
      setCounts({});
      setCountedCash("");
    }
    const names = Object.fromEntries(
      (previewRef.current?.data.vanDay.id.toLowerCase() === vanDayId.toLowerCase()
        ? previewRef.current.data.products
        : []).map((product) => [product.productId, product.name]),
    );
    if (Object.keys(names).length > 0) {
      setProductNamesByDay((previous) => ({ ...previous, [vanDayId]: { ...previous[vanDayId], ...names } }));
    }
    setConfirmedByDay((previous) => ({ ...previous, [vanDayId]: response }));
    cleanupRef.current = null;
    const cleared = clearPendingVanDayClose(operation);
    if (cleared) {
      pendingCloseRef.current = null;
      setPendingClose(null);
      setOperationState(null);
      setStorageBlocked(null);
    } else {
      retainForLocalCleanup(
        operation,
        "confirmed",
        "The server confirmed this day is closed and its authoritative result is shown. Retry local cleanup; do not submit another closing.",
      );
    }
    setCloseNotice({
      variant: "success",
      title: "Closing confirmed",
      message: cleared
        ? "The server confirmed this day is closed. The saved reconciliation is being refreshed."
        : "The server confirmed this day is closed. The authoritative result remains visible while its local recovery record is retained.",
    });
    setDays((previous) => previous.map((day) => day.id === vanDayId
      ? { ...day, state: "CLOSED", revision: response.data.vanDay.revision }
      : day));
    setAnnouncement("Closing confirmed. The day is closed, and authoritative stock and cash differences are displayed.");
    setConfirmation(null);
    refreshPreview(vanDayId, { preserveNotice: true });
  }

  useEffect(() => {
    acceptCloseRef.current = acceptClose;
  });

  function finishRejected(operation: PendingVanDayClose, error: unknown, explanation?: string) {
    if (!isCurrentOperation(operation)) return;
    const code = error instanceof ApiClientError ? error.code : "";
    const cleared = clearPendingVanDayClose(operation);
    const message = explanation ?? errorMessage(error, "The closing was rejected before a successful result was recorded.");
    if (cleared) {
      pendingCloseRef.current = null;
      cleanupRef.current = null;
      setPendingClose(null);
      setOperationState(null);
      setStorageBlocked(null);
    } else {
      retainForLocalCleanup(
        operation,
        "rejected",
        `${message} No successful closing receipt was found for this same-key request. Retry local cleanup to remove only this settled record.`,
      );
    }
    setConfirmation(null);
    setCloseNotice({
      variant: code === "DAY_CLOSED" || code === "DAY_NOT_OPEN" ? "warning" : "error",
      title: code === "DAY_CLOSED" ? "Day already closed" : code === "DAY_NOT_OPEN" ? "Day is not open" : "Closing was not accepted",
      message,
    });
    setAnnouncement(message);

    if (code === "STALE_REVISION") {
      clearDraft(operation.vanDayId);
      setCounts({});
      setCountedCash("");
      setCloseNotice({
        variant: "error",
        title: "Day changed; reload and recount",
        message: "The day changed while you were reviewing it. The latest authoritative preview is being loaded. Enter a fresh physical count for every product and counted cash, then review and confirm again.",
      });
      refreshPreview(operation.vanDayId, { preserveNotice: true });
    } else if (code === "INCOMPLETE_COUNTS") {
      setCounts(Object.fromEntries(operation.request.counts.map(({ productId, countedQuantity }) => [productId, String(countedQuantity)])));
      setCountedCash(cashInputFromCents(operation.request.countedCashCents));
      refreshPreview(operation.vanDayId, { preserveCounts: true, showValidation: true, preserveNotice: true });
    } else if (code === "DAY_CLOSED" || code === "DAY_NOT_OPEN") {
      refreshPreview(operation.vanDayId, { preserveCounts: true, preserveNotice: true });
    }
  }

  async function inspectCloseReceipt(
    operation: PendingVanDayClose,
    isActive: () => boolean = () => screenActive.current,
  ) {
    if (!isCurrentOperation(operation, isActive)) return;
    setOperationState("checking");
    try {
      const result = await recoverVanDayClose(operation.vanDayId, operation.requestKey);
      if (!isCurrentOperation(operation, isActive)) return;
      if (result.status === "confirmed") {
        acceptClose(operation, result.response, isActive);
        return;
      }
      retainUnresolved(
        operation,
        result.error
          ? `${errorMessage(result.error, unresolvedReceiptMessage(result.reason))} The exact saved request remains unchanged.`
          : `${unresolvedReceiptMessage(result.reason)} The exact saved request remains unchanged.`,
      );
    } catch (error) {
      if (isCurrentOperation(operation, isActive)) {
        retainUnresolved(
          operation,
          `${errorMessage(error, "The receipt could not be checked.")} The exact saved request remains unchanged. No new closing was submitted.`,
        );
      }
    }
  }

  async function runClose(operation: PendingVanDayClose, attempt: CloseAttempt) {
    if (operationLock.current) return;
    if (!isCurrentOperation(operation)) return;
    operationLock.current = true;
    pendingCloseRef.current = operation;
    setPendingClose(operation);
    cleanupRef.current = null;
    setOperationState("persisting");
    setCloseNotice(null);

    try {
      const persistence = persistPendingVanDayClose(operation);
      if (persistence.status !== "persisted") {
        const message = persistence.reason === "corrupt"
          ? "A recovery record could not be validated. It has not been replaced, and no closing request was sent. Refresh to reload the saved operation."
          : persistence.reason === "conflict"
            ? "A different unresolved closing already exists for this supervisor and day. It was preserved, and no request was sent. Refresh to restore it."
            : "The recovery record could not be saved and verified. No closing request was sent; restore tab storage before trying again.";
        setStorageBlocked(message);
        if (attempt === "new") {
          pendingCloseRef.current = null;
          setPendingClose(null);
          setOperationState(null);
        } else {
          retainUnresolved(operation, `${message} The original request remains in memory; no retry was sent.`);
        }
        return;
      }
      setStorageReady(true);
      setStorageBlocked(null);
      setOperationState("submitting");
      const result = await closeVanDay(
        operation.vanDayId,
        operation.request,
        operation.requestKey,
      );
      acceptClose(operation, result.data);
    } catch (error) {
      if (!isCurrentOperation(operation)) return;
      const apiError = error instanceof ApiClientError
        ? error
        : new ApiClientError("The closing response could not be confirmed. Check its receipt before retrying.", 0, "NETWORK_ERROR", true);

      if (attempt === "new" && !apiError.uncertain && initialDefinitiveRejections.has(apiError.code)) {
        finishRejected(operation, apiError);
      } else if (attempt === "retry") {
        setOperationState("checking");
        let receipt: Awaited<ReturnType<typeof recoverVanDayClose>>;
        try {
          receipt = await recoverVanDayClose(operation.vanDayId, operation.requestKey);
        } catch (receiptError) {
          if (isCurrentOperation(operation)) {
            retainUnresolved(
              operation,
              `${errorMessage(apiError, "The retry was rejected.")} The receipt could not be checked (${errorMessage(receiptError, "lookup failed")}); the original request remains unresolved.`,
            );
          }
          return;
        }
        if (!isCurrentOperation(operation)) return;
        if (receipt.status === "confirmed") {
          acceptClose(operation, receipt.response);
        } else if (
          receipt.reason === "missing" &&
          retryRejectionStatuses[apiError.code] === apiError.status
        ) {
          // The close transaction locks the van day, checks an existing actor/key
          // receipt before execution, and commits the close plus receipt atomically.
          // A same-key execution rejection plus a successful missing-receipt lookup
          // therefore means this operation did not commit. Missing receipts alone
          // are never used to reach this conclusion.
          finishRejected(
            operation,
            apiError,
            `${errorMessage(apiError, "The server rejected the exact same-key retry.")} The server returned this execution rejection after checking the idempotency record, and no committed receipt exists for this request. No close was committed by this operation.`,
          );
        } else {
          const receiptDetail = receipt.error
            ? errorMessage(receipt.error, unresolvedReceiptMessage(receipt.reason))
            : unresolvedReceiptMessage(receipt.reason);
          retainUnresolved(
            operation,
            `${errorMessage(apiError, "The retry was rejected.")} ${receiptDetail} The exact original payload and key remain saved.`,
          );
        }
      } else if (apiError.uncertain) {
        await inspectCloseReceipt(operation);
      } else {
        await inspectCloseReceipt(operation);
      }
    } finally {
      operationLock.current = false;
    }
  }

  function confirmClose() {
    if (!confirmation || operationLock.current || isLocked) return;
    const current = currentValidation();
    if (!current.valid || !selectedVanDayId || confirmation.vanDayId !== selectedVanDayId ||
        confirmation.revision !== previewData?.vanDay.revision ||
        confirmation.fingerprint !== confirmationFingerprint(selectedVanDayId, current.request)) {
      setConfirmation(null);
      setCloseNotice({
        variant: "warning",
        title: "Review required",
        message: "The day, revision or counts changed. Review the current values and confirm again.",
      });
      return;
    }

    const operation: PendingVanDayClose = {
      version: 1,
      supervisorId,
      vanDayId: confirmation.vanDayId,
      requestKey: globalThis.crypto.randomUUID(),
      expectedRevision: confirmation.request.expectedRevision,
      request: structuredClone(confirmation.request),
      state: "unresolved",
    };
    void runClose(operation, "new");
  }

  async function checkPendingReceipt() {
    const operation = pendingCloseRef.current;
    if (!operation || operationLock.current) return;
    operationLock.current = true;
    try {
      await inspectCloseReceipt(operation);
    } finally {
      operationLock.current = false;
    }
  }

  async function retryLocalCleanup() {
    const cleanup = cleanupRef.current;
    if (!cleanup || operationLock.current || !isCurrentOperation(cleanup.operation)) return;
    operationLock.current = true;
    try {
      if (!clearPendingVanDayClose(cleanup.operation)) {
        setCloseNotice({
          variant: "warning",
          title: "Local cleanup is still unavailable",
          message: "The closing result remains settled, but its matching session record could not be cleared. This day remains locked.",
        });
        return;
      }
      cleanupRef.current = null;
      pendingCloseRef.current = null;
      setPendingClose(null);
      setOperationState(null);
      setStorageBlocked(null);
      setCloseNotice({
        variant: cleanup.disposition === "confirmed" ? "success" : "warning",
        title: cleanup.disposition === "confirmed" ? "Closing confirmed" : "Closing rejection confirmed",
        message: cleanup.disposition === "confirmed"
          ? "The server-confirmed result remains read-only; its matching local recovery record was cleared."
          : "The server rejection was verified and its matching local recovery record was cleared. Review the current preview before another close.",
      });
      if (cleanup.disposition === "rejected") {
        refreshPreview(cleanup.operation.vanDayId, { preserveCounts: true, preserveNotice: true });
      }
    } finally {
      operationLock.current = false;
    }
  }

  const dayOptionLabel = (day: VanDayRecord) => `${day.vanCode} · ${day.businessDate} · ${day.state}`;
  const selectedDayKnown = days.some((day) => day.id === selectedVanDayId);
  const savedFromPreview = previewData?.vanDay.state === "CLOSED" && previewData.status === "SAVED"
    ? previewData
    : null;
  const savedProducts = savedFromPreview?.products ?? [];
  const operationBusy = operationState === "persisting" || operationState === "submitting" || operationState === "checking";

  return (
    <main className="mx-auto w-full max-w-5xl min-w-0 space-y-5 px-4 py-6 sm:px-6">
      <header className="space-y-2">
        <p className="text-sm font-semibold uppercase tracking-wide text-blue-800">Supervisor · R5</p>
        <h1 className="text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Reconciliation and closing</h1>
        <p className="max-w-3xl text-sm leading-6 text-slate-600">Compare expected stock and collected cash with the physical counts for a van day.</p>
      </header>

      <section aria-labelledby="select-day-heading" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        <h2 className="text-lg font-semibold text-slate-950" id="select-day-heading">Select a van day</h2>
        {dayListLoading ? <LoadingState className="mt-4" label="Loading all van days…" /> : null}
        {dayListError ? <ErrorState className="mt-4" message={dayListError} onRetry={() => { setDayListLoading(true); setDayListError(null); void fetchAllVanDays(); }} title="Van days could not be loaded" /> : null}
        {!dayListLoading && !dayListError && days.length === 0 ? (
          <EmptyState className="mt-4" title="No van days available" description="There are no van days to reconcile." />
        ) : null}
        {days.length > 0 || selectedVanDayId ? (
          <div className="mt-4 max-w-xl">
            <label className="block text-sm font-medium text-slate-800" htmlFor="van-day-selector">Van day</label>
            <select
              className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:bg-slate-100"
              disabled={selectionLocked || operationBusy || dayListLoading || Boolean(dayListError)}
              id="van-day-selector"
              onChange={(event) => selectVanDay(event.currentTarget.value)}
              ref={daySelectorRef}
              value={selectedVanDayId}
            >
              <option value="">Choose a van day</option>
              {selectedVanDayId && !selectedDayKnown ? <option value={selectedVanDayId}>Requested day · not listed</option> : null}
              {days.map((day) => <option key={day.id} value={day.id}>{dayOptionLabel(day)}</option>)}
            </select>
            {selectedDay ? <p className="mt-2 text-sm text-slate-600">Selected: {dayOptionLabel(selectedDay)}</p> : null}
          </div>
        ) : null}
        {daySwitchPrompt ? (
          <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4" role="group" aria-labelledby="unsaved-counts-heading">
            <h3 className="font-semibold text-amber-950 focus:outline-none" id="unsaved-counts-heading" ref={daySwitchHeadingRef} tabIndex={-1}>
              Unsaved counts for {selectedDay?.vanCode ?? "this van day"}
            </h3>
            <p className="mt-1 text-sm leading-6 text-amber-950">Choose whether to keep these raw product and cash entries for this day before switching.</p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <Button onClick={continueEditingDay} variant="secondary">Continue editing</Button>
              <Button onClick={() => resolveDaySwitch(false)}>Keep draft and switch day</Button>
              <Button onClick={() => resolveDaySwitch(true)} variant="danger">Discard draft and switch day</Button>
            </div>
          </div>
        ) : null}
      </section>

      {closeNotice ? <Alert variant={closeNotice.variant} title={closeNotice.title}>{closeNotice.message}</Alert> : null}
      {draftNotice?.vanDayId.toLowerCase() === selectedVanDayId.toLowerCase() ? (
        <Alert variant="warning" title="Saved counts are outdated">{draftNotice.message}</Alert>
      ) : null}

      {storageBlocked && !pendingClose ? (
        <Alert variant="error" title="Closing blocked by recovery storage">
          <p>{storageBlocked}</p>
          <p className="mt-2">Recovery is scoped to this browser tab. Do not clear the tab&apos;s site data while a closing outcome is unresolved.</p>
        </Alert>
      ) : null}

      {pendingClose ? (
        <Alert variant="warning" title={
          operationState === "persisting" ? "Saving closing recovery record" :
            operationState === "submitting" ? "Submitting closing" :
              operationState === "checking" ? "Checking closing receipt" :
                operationState === "cleanup" ? "Local recovery cleanup required" :
                  "Closing outcome unresolved"
        }>
          <p>{operationState === "persisting"
            ? "The exact request and key must be verified in tab storage before the server is contacted."
            : operationState === "submitting"
              ? "The saved request is being sent. The day and its counts are locked until the outcome is known."
              : operationState === "checking"
                ? "Checking the original actor-scoped receipt. No closing mutation is being sent automatically."
                : operationState === "cleanup"
                  ? "The server outcome is settled, but the matching local record could not be cleared. The day remains locked."
                  : "A lost response does not mean the close failed. The original payload and idempotency key are retained; do not start another closing for this day."}</p>
          <p className="mt-2 text-sm">Recovery is stored only in this browser tab. Keep the tab open while the outcome is unresolved; session data may be cleared when the tab closes, and it is not shared with other tabs.</p>
          {operationState === "unresolved" ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button disabled={operationBusy} onClick={() => void checkPendingReceipt()} variant="secondary">Check operation receipt</Button>
              <Button disabled={operationBusy || Boolean(storageBlocked)} onClick={() => void runClose(pendingClose, "retry")} variant="danger">Retry the same closing request</Button>
            </div>
          ) : null}
          {operationState === "cleanup" ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button disabled={operationBusy} onClick={() => void retryLocalCleanup()} variant="secondary">Retry local recovery cleanup</Button>
            </div>
          ) : null}
        </Alert>
      ) : null}

      {previewLoading ? <LoadingState label="Loading the authoritative reconciliation…" /> : null}
      {previewError ? (
        <ErrorState
          message={previewError}
          onRetry={() => selectedVanDayId && refreshPreview(selectedVanDayId, {
            preserveCounts: true,
            restoreDraft: draftRestoreRetries.current.has(selectedVanDayId),
          })}
          retryLabel={isClosed ? "Refresh saved reconciliation" : "Retry preview"}
          title="Reconciliation unavailable"
        />
      ) : null}

      {confirmedResult && !savedFromPreview
        ? closeResponseSummary(confirmedResult, productNamesByDay[selectedVanDayId] ?? {})
        : null}

      {!selectedVanDayId && !dayListLoading && !dayListError && days.length > 0 ? (
        <EmptyState title="Choose a van day" description="Select an OPEN day to enter counts or a CLOSED day to view its saved reconciliation." />
      ) : null}
      {selectedVanDayId && !previewLoading && !previewError && !preview ? (
        <EmptyState title="No reconciliation loaded" description="Select a day or retry its reconciliation preview." />
      ) : null}

      {previewData && !previewLoading ? (
        <>
          <section aria-labelledby="day-status-heading" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="break-words text-xl font-bold text-slate-950" id="day-status-heading">{previewData.vanDay.vanCode}</h2>
                <p className="mt-1 text-sm text-slate-600">Business date {previewData.vanDay.businessDate} · Revision {previewData.vanDay.revision}</p>
              </div>
              <span className="rounded-full bg-slate-100 px-3 py-1 text-sm font-semibold text-slate-800">
                {savedFromPreview ? "CLOSED · saved" : confirmedResult ? "CLOSED · confirmed" : previewData.vanDay.state}
              </span>
            </div>
            {previewData.vanDay.state === "PREPARING" ? (
              <Alert className="mt-4" title="Closing unavailable" variant="info">This day is still being prepared. A reconciliation preview is informational until the day is OPEN.</Alert>
            ) : null}
            {savedFromPreview ? <p className="mt-3 text-sm font-medium text-slate-700">Saved, read-only reconciliation. Closed days cannot be reopened.</p> : null}
            <p className="mt-3 rounded-lg bg-blue-50 p-3 text-sm leading-6 text-blue-950">Closing records physical stock and cash differences. It does not change invoices, payments or customer balances.</p>
            <Button
              className="mt-3"
              disabled={isLocked || operationBusy}
              onClick={() => selectedVanDayId && refreshPreview(selectedVanDayId, { preserveCounts: true })}
              size="sm"
              variant="secondary"
            >
              {isClosed ? "Refresh saved reconciliation" : "Refresh preview"}
            </Button>
          </section>

          <section aria-labelledby="stock-heading" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold text-slate-950" id="stock-heading">Stock reconciliation</h2>
                <p className="mt-1 text-sm text-slate-600">Expected quantities come from the van-day records.</p>
              </div>
              {savedFromPreview ? <span className="text-sm font-semibold text-slate-700">Saved result</span> : null}
            </div>

            {previewData.products.length === 0 ? (
              <p className="mt-4 text-sm text-slate-600">No loaded products are recorded for this day.</p>
            ) : (
              <div className="mt-4 space-y-3">
                {previewData.products.map((product) => {
                  const error = countError(product.productId);
                  const savedProduct = savedProducts.find((item) => item.productId === product.productId);
                  const confirmedProduct = confirmedResult?.data.products.find((item) => item.productId === product.productId);
                  const difference = savedFromPreview ? product.differenceQuantity : confirmedProduct?.differenceQuantity;
                  return (
                    <article className="grid min-w-0 gap-3 rounded-xl border border-slate-200 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(8rem,0.65fr)] sm:items-center" key={product.productId}>
                      <div className="min-w-0">
                        <h3 className="break-words font-semibold text-slate-950">{product.name}</h3>
                        <p className="mt-1 text-sm text-slate-600">Expected: {product.expectedQuantity} {product.unit}</p>
                      </div>
                      {editable ? (
                        <Input
                          autoComplete="off"
                          disabled={isLocked || operationBusy || Boolean(confirmedResult)}
                          error={error}
                          id={`counted-${product.productId}`}
                          inputMode="numeric"
                          label={`Counted quantity for ${product.name}`}
                          onChange={(event) => {
                            const value = event.currentTarget.value;
                            const nextCounts = { ...counts, [product.productId]: value };
                            setCounts(nextCounts);
                            storeDraft(selectedVanDayId, nextCounts, countedCash);
                            const currentPreview = previewRef.current;
                            if (draftNotice?.vanDayId.toLowerCase() === selectedVanDayId.toLowerCase() && currentPreview &&
                                validateClosingCounts(currentPreview.data.products, currentPreview.data.products.map(({ productId }) => ({ productId, countedQuantity: nextCounts[productId] ?? "" }))).valid &&
                                validateCountedCash(countedCash).valid) setDraftNotice(null);
                            setConfirmation(null);
                            setCloseNotice(null);
                          }}
                          placeholder="Enter count"
                          type="text"
                          value={counts[product.productId] ?? ""}
                        />
                      ) : savedFromPreview ? (
                        <div className="text-sm">
                          <p className="font-medium text-slate-800">Counted: {savedProduct?.countedQuantity ?? "Not recorded"}</p>
                          {difference !== null && difference !== undefined ? (
                            <p className="mt-1 font-semibold text-slate-900">{differenceKind(difference)}: {signedQuantity(difference)}</p>
                          ) : <p className="mt-1 text-slate-600">Difference unavailable</p>}
                        </div>
                      ) : confirmedProduct ? (
                        <div className="text-sm">
                          <p className="font-medium text-slate-800">Counted: {confirmedProduct.countedQuantity}</p>
                          <p className="mt-1 font-semibold text-slate-900">{differenceKind(confirmedProduct.differenceQuantity)}: {signedQuantity(confirmedProduct.differenceQuantity)}</p>
                        </div>
                      ) : (
                        <p className="text-sm text-slate-600">No physical count saved.</p>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          <section aria-labelledby="cash-heading" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
            <h2 className="text-lg font-semibold text-slate-950" id="cash-heading">Cash reconciliation</h2>
            <p className="mt-1 text-sm text-slate-600">Expected cash: <span className="font-semibold text-slate-900">{formatMoney(previewData.expectedCashCents)}</span></p>
            {editable ? (
              <div className="mt-4 max-w-sm">
                <Input
                  autoComplete="off"
                  disabled={isLocked || operationBusy}
                  error={cashError()}
                  id="counted-cash"
                  inputMode="decimal"
                  label="Counted cash (dollars)"
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setCountedCash(value);
                    storeDraft(selectedVanDayId, counts, value);
                    const currentPreview = previewRef.current;
                    if (draftNotice?.vanDayId.toLowerCase() === selectedVanDayId.toLowerCase() && currentPreview &&
                        validateClosingCounts(currentPreview.data.products, currentPreview.data.products.map(({ productId }) => ({ productId, countedQuantity: counts[productId] ?? "" }))).valid &&
                        validateCountedCash(value).valid) setDraftNotice(null);
                    setConfirmation(null);
                    setCloseNotice(null);
                  }}
                  placeholder="0.00"
                  type="text"
                  value={countedCash}
                />
              </div>
            ) : savedFromPreview ? (
              <div className="mt-3 text-sm">
                <p>Counted cash: <span className="font-semibold">{previewData.countedCashCents === null ? "Not recorded" : formatMoney(previewData.countedCashCents)}</span></p>
                {previewData.cashDifferenceCents !== null ? (
                  <p className="mt-1 font-semibold">{differenceKind(previewData.cashDifferenceCents)}: {signedCash(previewData.cashDifferenceCents)}</p>
                ) : <p className="mt-1 text-slate-600">Cash difference unavailable</p>}
              </div>
            ) : confirmedResult ? (
              <div className="mt-3 text-sm">
                <p>Counted cash: <span className="font-semibold">{formatMoney(confirmedResult.data.cash.countedCents)}</span></p>
                <p className="mt-1 font-semibold">{differenceKind(confirmedResult.data.cash.differenceCents)}: {signedCash(confirmedResult.data.cash.differenceCents)}</p>
              </div>
            ) : null}
          </section>

          <section aria-labelledby="customers-heading" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
            <h2 className="text-lg font-semibold text-slate-950" id="customers-heading">Current customer account balances</h2>
            <p className="mt-1 text-sm text-slate-600">These are current account summaries, not balances captured in the closing snapshot.</p>
            {previewData.customers.length === 0 ? (
              <p className="mt-3 text-sm text-slate-600">No customer account summaries are available for this van day.</p>
            ) : (
              <ul className="mt-4 space-y-3">
                {previewData.customers.map((customer) => (
                  <li className="rounded-xl border border-slate-200 p-3" key={customer.customerId}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <h3 className="break-words font-semibold text-slate-950">{customer.displayName}</h3>
                      {customer.reviewRequired ? <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-950">Excess payment review</span> : null}
                    </div>
                    <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-3">
                      <div><dt className="text-slate-600">Signed account balance</dt><dd className="font-semibold text-slate-950">{formatMoney(customer.signedBalanceCents)}</dd></div>
                      <div><dt className="text-slate-600">Outstanding invoices</dt><dd className="font-semibold text-slate-950">{formatMoney(customer.invoiceOutstandingTotalCents)}</dd></div>
                      <div><dt className="text-slate-600">Excess pending review</dt><dd className="font-semibold text-slate-950">{formatMoney(customer.excessPendingReviewTotalCents)}</dd></div>
                    </dl>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {editable ? (
            <section aria-labelledby="close-form-heading" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
              <h2 className="text-lg font-semibold text-slate-950" id="close-form-heading">Close this van day</h2>
              {validationVisible ? <h3 className="mt-3 rounded-lg bg-red-50 p-3 text-sm font-semibold text-red-900" id="closing-validation-heading">Review the highlighted counts and cash amount.</h3> : null}
              {countValidation && !countValidation.valid && validationVisible && (
                countValidation.issues.duplicateProductIds.length > 0 ||
                countValidation.issues.unexpectedProductIds.length > 0 ||
                countValidation.issues.invalidProductIds.length > 0
              ) ? <Alert className="mt-3" title="Count list does not match the preview" variant="error">Refresh the preview and enter exactly one count for each loaded product.</Alert> : null}
              <form className="mt-4 space-y-4" onSubmit={requestConfirmation}>
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={isLocked || operationBusy || !editable || previewLoading || Boolean(confirmedResult) || previewData.products.length === 0}
                    ref={reviewButtonRef}
                    type="submit"
                  >Review closing</Button>
                  {validationVisible && !cashValidation.valid ? <p className="self-center text-sm text-red-700" role="status">Correct the highlighted fields to continue.</p> : null}
                </div>
              </form>

              {confirmation ? (
                <section aria-labelledby="confirm-close-heading" className="mt-5 rounded-xl border-2 border-amber-400 bg-amber-50 p-4" role="group">
                  <h3 className="font-semibold text-amber-950" id="confirm-close-heading" ref={confirmationHeadingRef} tabIndex={-1}>Close {previewData.vanDay.vanCode} permanently?</h3>
                  <p className="mt-2 text-sm leading-6 text-amber-950">This cannot be undone. A closed day cannot be reopened. Confirming saves only the stock and cash counts and their differences.</p>
                  <p className="mt-2 text-sm text-amber-950">Preview revision {confirmation.revision}. Counted cash {formatMoney(confirmation.request.countedCashCents)}.</p>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <Button disabled={isLocked || operationBusy} onClick={confirmClose} variant="danger">Confirm close permanently</Button>
                    <Button disabled={isLocked || operationBusy} onClick={() => { setConfirmation(null); reviewButtonRef.current?.focus(); }} variant="secondary">Cancel</Button>
                  </div>
                </section>
              ) : null}
            </section>
          ) : null}
        </>
      ) : null}

      {operationBusy ? <LoadingState label={
        operationState === "persisting" ? "Saving the exact closing request for recovery…" :
          operationState === "checking" ? "Checking the close receipt…" :
            operationState === "submitting" ? "Closing the van day…" : "Working…"
      } /> : null}
      <p aria-live="polite" className="sr-only" role="status">{announcement}</p>
    </main>
  );
}
