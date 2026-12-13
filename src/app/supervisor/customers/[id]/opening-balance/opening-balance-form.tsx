"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Alert, Button, ErrorState, Input, LoadingState, Textarea } from "@/components/ui";
import { GuardedLink, useUnsavedChanges } from "@/components/unsaved-changes";
import { verifyOpeningBalance } from "@/lib/api/catalog";
import { ApiClientError, getCustomerAccount } from "@/lib/api/client";
import type { CustomerAccount } from "@/lib/api/contracts/customer-account";
import { isPostgresTextWithinLimit } from "@/lib/api/contracts/customer-product";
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
type OpeningBalanceOperation = {
  body: { amountCents: string; sourceReference: string; verified: true };
  key: string;
};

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

export function OpeningBalanceForm({ customerId }: { customerId: string }) {
  const router = useRouter();
  const keyFor = useIdempotencyKey();
  const focusAfterRender = useFocusAfterRender();
  const formRef = useRef<HTMLFormElement>(null);
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const accountHref = `/customers/${encodeURIComponent(customerId)}/account`;

  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [values, setValues] = useState<FormValues>({ amount: "", source: "", verified: false });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [amountCents, setAmountCents] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isLocked, setIsLocked] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [pendingOperation, setPendingOperation] = useState<OpeningBalanceOperation | null>(null);
  const [createdSuccessfully, setCreatedSuccessfully] = useState(false);

  useUnsavedChanges(
    `opening-balance-${customerId}`,
    !createdSuccessfully && (values.amount !== "" || values.source !== "" || values.verified),
    isSaving || Boolean(pendingOperation),
  );

  const [reloadToken, setReloadToken] = useState(0);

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
    if (isSaving || pendingOperation) return;
    setValues((current) => ({ ...current, [field]: value }));
    if (errors[field]) setErrors((current) => ({ ...current, [field]: undefined }));
  }

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSaving || pendingOperation) return;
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
    if (isSaving || pendingOperation) return;
    setStep("edit");
    setSaveError(null);
    focusAfterRender(() => document.getElementById("opening-balance-amount")?.focus());
  }

  async function save() {
    if (isSaving || amountCents === null) return;
    let operation = pendingOperation;
    if (!operation) {
      const body = {
        amountCents,
        sourceReference: values.source.trim(),
        verified: true as const,
      };
      operation = { body, key: keyFor(body) };
    }
    setIsSaving(true);
    setSaveError(null);
    try {
      await verifyOpeningBalance(customerId, operation.body, operation.key);
      setCreatedSuccessfully(true);
      setPendingOperation(null);
      setIsSaving(false);
      router.push(`${accountHref}?openingBalance=recorded`);
      router.refresh();
    } catch (error) {
      setIsLocked(error instanceof ApiClientError && error.code === "OPENING_BALANCE_LOCKED");
      setPendingOperation(error instanceof ApiClientError && error.uncertain ? operation : null);
      setSaveError(saveErrorMessage(error));
      setIsSaving(false);
      focusAfterRender(() => (saveRef.current ?? reviewHeadingRef.current)?.focus());
    }
  }

  if (load.status === "loading") {
    return <LoadingState label="Loading customer" />;
  }
  if (load.status === "error") {
    return (
      <ErrorState
        message={load.message}
        onRetry={() => {
          setLoad({ status: "loading" });
          setReloadToken((token) => token + 1);
        }}
        title="Customer unavailable"
      />
    );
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

  if (account.openingBalanceVerifiedAt) {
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

  if (account.invoices.length > 0 || account.nextInvoiceCursor) {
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

      {step === "edit" ? (
        <form
          className="max-w-xl space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
          noValidate
          onSubmit={review}
          ref={formRef}
        >
          <Input
            disabled={isSaving || Boolean(pendingOperation)}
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
            disabled={isSaving || Boolean(pendingOperation)}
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
                disabled={isSaving || Boolean(pendingOperation)}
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
            <Button disabled={isSaving || Boolean(pendingOperation)} type="submit">Review</Button>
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
            <Button disabled={isSaving || Boolean(pendingOperation)} onClick={backToEdit} variant="secondary">
              Go back and edit
            </Button>
            {isLocked ? null : (
              <Button loading={isSaving} onClick={() => void save()} ref={saveRef}>
                {isSaving ? "Saving..." : pendingOperation ? "Retry same request" : "Save opening balance"}
              </Button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
