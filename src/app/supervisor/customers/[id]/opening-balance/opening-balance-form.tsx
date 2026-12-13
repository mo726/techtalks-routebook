"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Alert, Button, ErrorState, Input, LoadingState, Textarea } from "@/components/ui";
import { GuardedLink, useUnsavedChanges } from "@/components/unsaved-changes";
import { verifyOpeningBalance } from "@/lib/api/catalog";
import { ApiClientError, getCustomerAccount } from "@/lib/api/client";
import type { CustomerAccount } from "@/lib/api/contracts/customer-account";
import { isPostgresTextWithinLimit } from "@/lib/api/contracts/customer-product";
import {
  clearPendingSupervisorOperation,
  PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE,
  persistPendingSupervisorOperation,
  readPendingSupervisorOperation,
  type PendingSupervisorOperation,
} from "@/lib/api/pending-supervisor-operation";
import { recoverSupervisorOperationReceipt } from "@/lib/api/supervisor-operation-recovery";
import { MAX_CENTS } from "@/lib/money/cents";
import { formatCentsAsDollars, parseDollarsToCents } from "@/lib/money/dollars";
import {
  PageHeader,
  catalogErrorMessage,
  characterCount,
  focusFirstInvalid,
  linkButtonClasses,
  useFocusAfterRender,
  useIdempotencyKey,
} from "../../../catalog-shared";

type Field = "amount" | "source" | "verified";
type FieldErrors = Partial<Record<Field, string>>;
type FormValues = { amount: string; source: string; verified: boolean };
type OpeningBalanceOperation = Extract<PendingSupervisorOperation, { kind: "opening-balance-verify" }>;

const SOURCE_MIN = 5;
const SOURCE_MAX = 500;
const maxAmountLabel = formatCentsAsDollars(MAX_CENTS.toString());

export function validateOpeningBalance(values: FormValues): {
  errors: FieldErrors;
  amountCents: string | null;
} {
  const errors: FieldErrors = {};

  let amountCents: string | null = null;
  if (!values.amount.trim()) {
    errors.amount = "Enter the opening debt in dollars. Enter 0 if the customer owes nothing.";
  } else {
    amountCents = parseDollarsToCents(values.amount);
    if (amountCents === null) {
      errors.amount = "Enter an amount in dollars with up to two decimals, such as 30.00.";
    } else if (BigInt(amountCents) > MAX_CENTS) {
      errors.amount = `The amount cannot be more than ${maxAmountLabel}.`;
    }
  }

  const source = values.source.trim();
  const sourceLength = characterCount(source);
  if (sourceLength < SOURCE_MIN) {
    errors.source = `Describe where this debt is recorded (at least ${SOURCE_MIN} characters).`;
  } else if (sourceLength > SOURCE_MAX) {
    errors.source = `Use ${SOURCE_MAX} characters or fewer.`;
  } else if (!isPostgresTextWithinLimit(source, SOURCE_MAX)) {
    errors.source = "Remove unsupported characters from the source reference.";
  }

  if (!values.verified) {
    errors.verified = "Confirm that you checked this amount against the source records.";
  }

  return { errors, amountCents: errors.amount ? null : amountCents };
}

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; account: CustomerAccount };

function loadErrorMessage(error: unknown) {
  if (error instanceof ApiClientError && error.status === 404) {
    return "This customer could not be found.";
  }
  return catalogErrorMessage(error, "The customer could not be loaded.");
}

function saveErrorMessage(error: unknown) {
  if (error instanceof ApiClientError) {
    if (error.code === "OPENING_BALANCE_LOCKED") {
      return "This opening balance can no longer be recorded: it was already verified, or the customer now has an invoice.";
    }
    if (error.status === 404) {
      return "This customer could not be found.";
    }
    if (error.uncertain) {
      return "RouteBook could not confirm whether the opening balance was saved. Retry the same request; it will not be recorded twice.";
    }
  }
  return catalogErrorMessage(error, "The opening balance could not be saved. Try again.");
}

export function OpeningBalanceForm({ actorId, customerId }: { actorId: string; customerId: string }) {
  return <OpeningBalanceFormForActor actorId={actorId} customerId={customerId} key={`${actorId}:${customerId}`} />;
}

function OpeningBalanceFormForActor({ actorId, customerId }: { actorId: string; customerId: string }) {
  const router = useRouter();
  const keyFor = useIdempotencyKey();
  const focusAfterRender = useFocusAfterRender();
  const formRef = useRef<HTMLFormElement>(null);
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const accountHref = useMemo(() => `/customers/${encodeURIComponent(customerId)}/account`, [customerId]);

  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [values, setValues] = useState<FormValues>({ amount: "", source: "", verified: false });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [amountCents, setAmountCents] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isLocked, setIsLocked] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isRecovering, setIsRecovering] = useState(true);
  const [hydratedScope, setHydratedScope] = useState<string | null>(null);
  const [storageBlocked, setStorageBlocked] = useState<string | null>(null);
  const [persistenceError, setPersistenceError] = useState<string | null>(null);
  const [pendingOperation, setPendingOperation] = useState<OpeningBalanceOperation | null>(null);
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null);
  const [createdSuccessfully, setCreatedSuccessfully] = useState(false);
  const submitLock = useRef(false);
  const hasSubmittedOperation = useRef(false);
  const lifecycle = useRef(0);
  const storageContext = useMemo(() => ({ type: "customer" as const, customerId }), [customerId]);
  const scopeKey = `${actorId}:${customerId}`;

  useUnsavedChanges(
    `opening-balance-${scopeKey}`,
    hydratedScope === scopeKey && !createdSuccessfully && (values.amount !== "" || values.source !== "" || values.verified),
    isRecovering || isSaving || Boolean(pendingOperation) || Boolean(storageBlocked),
  );

  const [reloadToken, setReloadToken] = useState(0);

  /* eslint-disable react-hooks/set-state-in-effect -- Hydrate actor/customer-scoped recovery after mount. */
  useEffect(() => {
    const instance = ++lifecycle.current;
    let active = true;
    const saved = readPendingSupervisorOperation(actorId, "opening-balance-verify", storageContext);
    if (saved.status === "blocked") {
      setStorageBlocked(saved.reason === "conflict"
        ? PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE
        : saved.reason === "corrupt"
          ? "Saved opening-balance recovery data is invalid. Do not submit another verification. Contact support before continuing."
          : "Session storage is unavailable. Opening-balance mutations are blocked until recovery storage is available.");
      setIsRecovering(false);
      setHydratedScope(scopeKey);
    } else if (saved.status === "empty") {
      setIsRecovering(false);
      setHydratedScope(scopeKey);
    } else {
      const operation = saved.operation as OpeningBalanceOperation;
      hasSubmittedOperation.current = true;
      setPendingOperation(operation);
      setValues({
        amount: formatCentsAsDollars(operation.requestPayload.amountCents),
        source: operation.requestPayload.sourceReference,
        verified: operation.requestPayload.verified,
      });
      setAmountCents(operation.requestPayload.amountCents);
      setStep("review");
      setHydratedScope(scopeKey);

      void recoverSupervisorOperationReceipt(operation).then((result) => {
        if (result.status === "confirmed") {
          const cleared = clearPendingSupervisorOperation(
            operation.actorId,
            operation.kind,
            operation.resourceContext,
            operation.requestKey,
          );
          if (!active || lifecycle.current !== instance) return;
          setPendingOperation(null);
          setCreatedSuccessfully(true);
          setIsRecovering(false);
          if (!cleared) setRecoveryMessage("The opening balance was verified, but its recovery record could not be cleared. Do not submit another verification.");
          router.push(`${accountHref}?openingBalance=recorded`);
          router.refresh();
          return;
        }
        if (!active || lifecycle.current !== instance) return;
        if (result.reason === "operation_conflict") {
          setStorageBlocked(PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE);
          setIsRecovering(false);
          return;
        }
        if (result.reason === "storage_corrupt" || result.reason === "storage_unavailable") {
          setStorageBlocked(result.reason === "storage_corrupt"
            ? "Saved opening-balance recovery data is invalid. Do not submit another verification. Contact support before continuing."
            : "Session storage is unavailable. Opening-balance mutations are blocked until recovery storage is available.");
          setIsRecovering(false);
          return;
        }
        setIsRecovering(false);
        setRecoveryMessage("The original opening-balance request is still awaiting confirmation. You can retry the same request with its original details.");
      }).catch(() => {
        if (active && lifecycle.current === instance) {
          setIsRecovering(false);
          setRecoveryMessage("The original opening-balance request is still awaiting confirmation. You can retry the same request with its original details.");
        }
      });
    }
    return () => {
      active = false;
      if (lifecycle.current === instance) lifecycle.current += 1;
    };
  }, [accountHref, actorId, customerId, router, scopeKey, storageContext]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    const controller = new AbortController();
    getCustomerAccount(customerId, { signal: controller.signal })
      .then((response) => setLoad({ status: "ready", account: response.data }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoad({ status: "error", message: loadErrorMessage(error) });
      });
    return () => controller.abort();
  }, [customerId, reloadToken]);

  function update<K extends Field>(field: K, value: FormValues[K]) {
    if (isSaving || isRecovering || pendingOperation || storageBlocked || hydratedScope !== scopeKey) return;
    setValues((current) => ({ ...current, [field]: value }));
    setPersistenceError(null);
    if (errors[field]) setErrors((current) => ({ ...current, [field]: undefined }));
  }

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSaving || isRecovering || pendingOperation || storageBlocked || hydratedScope !== scopeKey) return;
    const result = validateOpeningBalance(values);
    setErrors(result.errors);
    if (Object.keys(result.errors).length > 0 || result.amountCents === null) {
      focusAfterRender(() => focusFirstInvalid(formRef.current));
      return;
    }
    setAmountCents(result.amountCents);
    setSaveError(null);
    setStep("review");
    focusAfterRender(() => reviewHeadingRef.current?.focus());
  }

  function backToEdit() {
    if (isSaving || isRecovering || pendingOperation || storageBlocked) return;
    setStep("edit");
    setSaveError(null);
    focusAfterRender(() => document.getElementById("opening-balance-amount")?.focus());
  }

  async function save() {
    if (submitLock.current || isSaving || isRecovering || storageBlocked || createdSuccessfully || hydratedScope !== scopeKey || amountCents === null) return;
    let operation = pendingOperation;
    if (!operation) {
      const body = {
        amountCents,
        sourceReference: values.source.trim(),
        verified: true as const,
      };
      const parsed = {
        version: 1 as const,
        actorId,
        kind: "opening-balance-verify" as const,
        requestKey: keyFor(body),
        method: "POST" as const,
        route: "POST /api/customers/{id}/opening-balance" as const,
        resourceContext: storageContext,
        requestPayload: body,
        state: "unresolved" as const,
      };
      const persisted = persistPendingSupervisorOperation(parsed);
      if (persisted.status !== "persisted") {
        if (persisted.status === "blocked" && persisted.reason === "conflict") {
          setStorageBlocked(PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE);
          return;
        }
        const afterFailure = readPendingSupervisorOperation(actorId, "opening-balance-verify", storageContext);
        if (afterFailure.status === "empty") {
          setPersistenceError("Opening-balance recovery data could not be saved. No request was sent. Check session storage and try again.");
          return;
        }
        setStorageBlocked(afterFailure.status === "blocked"
          ? afterFailure.reason === "conflict"
            ? PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE
            : afterFailure.reason === "corrupt"
              ? "Saved opening-balance recovery data is invalid. No request was sent. Contact support before continuing."
              : "Session storage could not verify recovery data. No request was sent; reload this page to check it again."
          : "An opening-balance recovery record exists but could not be verified as this request. No request was sent; reload to recover it.");
        return;
      }
      const verified = readPendingSupervisorOperation(actorId, "opening-balance-verify", storageContext);
      if (
        verified.status !== "pending" ||
        verified.operation.actorId !== parsed.actorId ||
        verified.operation.kind !== parsed.kind ||
        verified.operation.requestKey !== parsed.requestKey ||
        verified.operation.resourceContext.type !== "customer" ||
        verified.operation.resourceContext.customerId !== customerId ||
        verified.operation.requestPayload.amountCents !== parsed.requestPayload.amountCents ||
        verified.operation.requestPayload.sourceReference !== parsed.requestPayload.sourceReference ||
        verified.operation.requestPayload.verified !== parsed.requestPayload.verified
      ) {
        setStorageBlocked(verified.status === "blocked" && verified.reason === "conflict"
          ? PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE
          : "Saved opening-balance recovery data could not be verified. No request was sent.");
        return;
      }
      operation = verified.operation as OpeningBalanceOperation;
      setPendingOperation(operation);
    } else {
      const verified = readPendingSupervisorOperation(actorId, "opening-balance-verify", storageContext);
      if (
        verified.status !== "pending" ||
        verified.operation.requestKey !== operation.requestKey ||
        verified.operation.kind !== operation.kind ||
        verified.operation.resourceContext.type !== "customer" ||
        verified.operation.resourceContext.customerId !== customerId ||
        verified.operation.requestPayload.amountCents !== operation.requestPayload.amountCents ||
        verified.operation.requestPayload.sourceReference !== operation.requestPayload.sourceReference ||
        verified.operation.requestPayload.verified !== operation.requestPayload.verified
      ) {
        setStorageBlocked(verified.status === "blocked" && verified.reason === "conflict"
          ? PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE
          : "The saved opening-balance request could not be verified. No retry was sent.");
        return;
      }
      operation = verified.operation as OpeningBalanceOperation;
    }
    const requestInstance = lifecycle.current;
    const hadEarlierAttempt = hasSubmittedOperation.current;
    submitLock.current = true;
    setIsSaving(true);
    hasSubmittedOperation.current = true;
    setSaveError(null);
    setPersistenceError(null);
    try {
      await verifyOpeningBalance(customerId, operation.requestPayload, operation.requestKey);
      const cleared = clearPendingSupervisorOperation(
        operation.actorId,
        operation.kind,
        operation.resourceContext,
        operation.requestKey,
      );
      if (lifecycle.current !== requestInstance) return;
      setCreatedSuccessfully(true);
      setPendingOperation(null);
      if (!cleared) setRecoveryMessage("The opening balance was verified, but its recovery record could not be cleared. Do not submit another verification.");
      router.push(`${accountHref}?openingBalance=recorded`);
      router.refresh();
    } catch (error) {
      const definitiveFirstAttemptRejection = !hadEarlierAttempt && error instanceof ApiClientError &&
        !error.uncertain &&
        ["VALIDATION_ERROR", "INVALID_JSON", "INVALID_IDEMPOTENCY_KEY", "PAYLOAD_TOO_LARGE", "OPENING_BALANCE_LOCKED"].includes(error.code);
      const cleared = definitiveFirstAttemptRejection && clearPendingSupervisorOperation(
        operation.actorId,
        operation.kind,
        operation.resourceContext,
        operation.requestKey,
      );
      if (lifecycle.current !== requestInstance) return;
      const locked = error instanceof ApiClientError && error.code === "OPENING_BALANCE_LOCKED";
      setIsLocked(locked);
      setSaveError(saveErrorMessage(error));
      if (cleared) {
        setPendingOperation(null);
        setRecoveryMessage(null);
        hasSubmittedOperation.current = false;
      } else {
        setPendingOperation(operation);
        if (definitiveFirstAttemptRejection) setRecoveryMessage("The request was rejected, but its recovery record could not be cleared. Keep this operation unchanged and retry only with the same request.");
        else if (locked) setRecoveryMessage("The server reports this balance is locked. The original request still needs receipt verification before it can be resolved.");
      }
      focusAfterRender(() => (saveRef.current ?? reviewHeadingRef.current)?.focus());
    } finally {
      submitLock.current = false;
      setIsSaving(false);
    }
  }

  if (hydratedScope !== scopeKey) {
    return <LoadingState label="Loading customer" />;
  }
  if (load.status === "error") {
    return (
      <div className="space-y-6">
        <PageHeader
          backHref={accountHref}
          backLabel="Customer account"
          description="A saved opening-balance request can still be checked without changing its original details."
          title="Opening balance"
        />
        <ErrorState
          message={load.message}
          onRetry={() => {
            setLoad({ status: "loading" });
            setReloadToken((token) => token + 1);
          }}
          title="Customer unavailable"
        />
        {storageBlocked ? <Alert variant="error">{storageBlocked}</Alert> : null}
        {pendingOperation ? (
          <section aria-labelledby="opening-balance-recovery-title" className="max-w-xl space-y-4 rounded-2xl border border-amber-300 bg-white p-6 shadow-sm">
            <h2 className="text-lg font-semibold text-slate-950" id="opening-balance-recovery-title">Saved opening-balance request</h2>
            <Alert variant="warning">
              {recoveryMessage ?? "This original request remains unresolved. Its saved amount, source and request key are preserved."}
            </Alert>
            <dl className="space-y-3 text-sm">
              <div>
                <dt className="text-slate-500">Opening debt</dt>
                <dd className="mt-0.5 text-xl font-bold tabular-nums text-slate-950">
                  {formatCentsAsDollars(pendingOperation.requestPayload.amountCents)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Source reference</dt>
                <dd className="mt-0.5 whitespace-pre-wrap break-words font-medium text-slate-950">
                  {pendingOperation.requestPayload.sourceReference}
                </dd>
              </div>
            </dl>
            {saveError ? <Alert variant="error">{saveError}</Alert> : null}
            <Button
              disabled={isRecovering || isSaving || Boolean(storageBlocked) || createdSuccessfully}
              loading={isRecovering || isSaving}
              onClick={() => void save()}
            >
              {isRecovering ? "Checking request…" : isSaving ? "Saving..." : "Retry same request"}
            </Button>
          </section>
        ) : null}
      </div>
    );
  }

  if (load.status === "loading" || isRecovering) {
    return <LoadingState label="Loading customer" />;
  }

  const { account } = load;
  const header = (
    <PageHeader
      backHref={accountHref}
      backLabel={`${account.customerName} account`}
      description="Record a debt this customer already owed before RouteBook, after checking it against the original records."
      title="Opening balance"
    />
  );
  const backToAccount = (
    <GuardedLink className={linkButtonClasses.secondary} href={accountHref}>
      Back to customer account
    </GuardedLink>
  );

  if (account.openingBalanceVerifiedAt && !pendingOperation && !storageBlocked) {
    return (
      <div className="space-y-6">
        {header}
        <Alert title="Opening balance already recorded" variant="info">
          {account.customerName}&apos;s opening balance of{" "}
          {formatCentsAsDollars(account.openingBalanceCents)} was verified
          {account.openingBalanceVerifiedByName ? ` by ${account.openingBalanceVerifiedByName}` : ""}.
          A verified opening balance cannot be changed.
        </Alert>
        {backToAccount}
      </div>
    );
  }

  if ((account.invoices.length > 0 || account.nextInvoiceCursor) && !pendingOperation && !storageBlocked) {
    return (
      <div className="space-y-6">
        {header}
        <Alert title="Opening balance can no longer be recorded" variant="warning">
          {account.customerName} already has invoices in RouteBook. An opening balance can only be
          recorded before the customer&apos;s first invoice.
        </Alert>
        {backToAccount}
      </div>
    );
  }

  const sourceLength = characterCount(values.source.trim());

  return (
    <div className="space-y-6">
      {header}
      <p className="text-sm text-slate-700">
        Customer: <span className="font-semibold text-slate-950">{account.customerName}</span>
        {" · "}
        {account.customerLocation}
      </p>

      {storageBlocked ? <Alert variant="error">{storageBlocked}</Alert> : null}
      {persistenceError ? <Alert variant="error">{persistenceError}</Alert> : null}
      {recoveryMessage ? <Alert>{recoveryMessage}</Alert> : null}

      {step === "edit" ? (
        <form
          className="max-w-xl space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
          noValidate
          onSubmit={review}
          ref={formRef}
        >
          <Input
            disabled={isRecovering || isSaving || Boolean(pendingOperation) || Boolean(storageBlocked)}
            error={errors.amount}
            hint="The verified amount the customer owed before RouteBook, in US dollars."
            id="opening-balance-amount"
            inputMode="decimal"
            label="Opening debt ($)"
            name="amount"
            onChange={(event) => update("amount", event.target.value)}
            placeholder="0.00"
            required
            value={values.amount}
          />
          <Textarea
            disabled={isRecovering || isSaving || Boolean(pendingOperation) || Boolean(storageBlocked)}
            error={errors.source}
            hint={
              <>
                <p>
                  Where this debt is written down, for example &ldquo;Paper ledger 2025, page 14,
                  checked with the owner on 5 Dec&rdquo;. Do not include passwords or card numbers.
                </p>
                <p aria-live="polite" className="mt-1 tabular-nums">
                  {sourceLength} / {SOURCE_MAX} characters
                </p>
              </>
            }
            label="Source reference"
            maxLength={SOURCE_MAX + 20}
            name="sourceReference"
            onChange={(event) => update("source", event.target.value)}
            required
            value={values.source}
          />
          <div className="space-y-1.5">
            <label className="flex cursor-pointer items-start gap-3 py-1 text-sm text-slate-800">
              <input
                aria-describedby={errors.verified ? "opening-balance-verified-error" : undefined}
                aria-invalid={errors.verified ? true : undefined}
                checked={values.verified}
                className="mt-0.5 size-5 shrink-0 rounded border-slate-300 accent-blue-700"
                disabled={isRecovering || isSaving || Boolean(pendingOperation) || Boolean(storageBlocked)}
                name="verified"
                onChange={(event) => update("verified", event.target.checked)}
                type="checkbox"
              />
              <span>I checked this amount against the source records.</span>
            </label>
            {errors.verified ? (
              <p className="text-sm text-red-700" id="opening-balance-verified-error" role="alert">
                {errors.verified}
              </p>
            ) : null}
          </div>
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <GuardedLink className={linkButtonClasses.secondary} href={accountHref}>
              Cancel
            </GuardedLink>
            <Button disabled={isRecovering || isSaving || Boolean(pendingOperation) || Boolean(storageBlocked)} type="submit">Review</Button>
          </div>
        </form>
      ) : (
        <section
          aria-labelledby="opening-balance-review-title"
          className="max-w-xl space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
        >
          <h2
            className="text-lg font-semibold text-slate-950 focus:outline-none"
            id="opening-balance-review-title"
            ref={reviewHeadingRef}
            tabIndex={-1}
          >
            Check before saving
          </h2>
          <dl className="space-y-3 text-sm">
            <div>
              <dt className="text-slate-500">Customer</dt>
              <dd className="mt-0.5 font-medium text-slate-950">{account.customerName}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Opening debt</dt>
              <dd className="mt-0.5 text-2xl font-bold tabular-nums text-slate-950">
                {formatCentsAsDollars(amountCents ?? "0")}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Source reference</dt>
              <dd className="mt-0.5 whitespace-pre-wrap break-words font-medium text-slate-950">
                {values.source.trim()}
              </dd>
            </div>
          </dl>
          <Alert variant="warning">
            Once saved, this opening balance cannot be changed in RouteBook. It is added to the
            customer&apos;s account balance, and you are recorded as the person who verified it.
          </Alert>
          {saveError ? (
            <Alert variant="error">
              {saveError}{" "}
              {isLocked ? (
                <GuardedLink className="font-semibold underline" href={accountHref}>
                  View the customer account
                </GuardedLink>
              ) : null}
            </Alert>
          ) : null}
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <Button disabled={isSaving || isRecovering || Boolean(pendingOperation) || Boolean(storageBlocked)} onClick={backToEdit} variant="secondary">
              Go back and edit
            </Button>
            {!isLocked || pendingOperation ? (
              <Button disabled={isRecovering || Boolean(storageBlocked) || createdSuccessfully} loading={isSaving || isRecovering} onClick={() => void save()} ref={saveRef}>
                {isRecovering ? "Checking request…" : isSaving ? "Saving..." : pendingOperation ? "Retry same request" : "Save opening balance"}
              </Button>
            ) : null}
          </div>
        </section>
      )}
    </div>
  );
}
