"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Alert, Button, Input } from "@/components/ui";
import { GuardedLink, useUnsavedChanges } from "@/components/unsaved-changes";
import { ApiClientError } from "@/lib/api/client";
import { createProduct } from "@/lib/api/catalog";
import {
  clearPendingSupervisorOperation,
  PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE,
  persistPendingSupervisorOperation,
  readPendingSupervisorOperation,
  type PendingSupervisorOperation,
} from "@/lib/api/pending-supervisor-operation";
import { recoverSupervisorOperationReceipt } from "@/lib/api/supervisor-operation-recovery";
import { formatCentsAsDollars, parseDollarsToCents } from "@/lib/money/dollars";
import { MAX_PRODUCT_PRICE_CENTS } from "@/lib/money/cents";
import {
  PageHeader,
  catalogErrorMessage,
  characterCount,
  focusFirstInvalid,
  linkButtonClasses,
  useFocusAfterRender,
  useIdempotencyKey,
} from "../../catalog-shared";

type Field = "name" | "unit" | "price";
type FieldErrors = Partial<Record<Field, string>>;
type ProductCreateOperation = Extract<PendingSupervisorOperation, { kind: "product-create" }>;

const productCollection = { type: "collection" } as const;

const textLimits = { name: 160, unit: 40 } as const;
const maxPriceLabel = formatCentsAsDollars(MAX_PRODUCT_PRICE_CENTS.toString());

export function validateProduct(values: Record<Field, string>): {
  errors: FieldErrors;
  priceCents: string | null;
} {
  const errors: FieldErrors = {};
  const name = values.name.trim();
  const unit = values.unit.trim();
  if (!name) errors.name = "Enter the product name.";
  else if (characterCount(name) > textLimits.name) errors.name = `Use ${textLimits.name} characters or fewer.`;
  if (!unit) errors.unit = "Enter the unit it is sold in, such as bottle or carton.";
  else if (characterCount(unit) > textLimits.unit) errors.unit = `Use ${textLimits.unit} characters or fewer.`;

  let priceCents: string | null = null;
  if (!values.price.trim()) {
    errors.price = "Enter the price per unit.";
  } else {
    priceCents = parseDollarsToCents(values.price);
    if (priceCents === null) {
      errors.price = "Enter a price in dollars with up to two decimals, such as 2.50.";
    } else if (BigInt(priceCents) < 1n) {
      errors.price = "The price must be at least $0.01.";
    } else if (BigInt(priceCents) > MAX_PRODUCT_PRICE_CENTS) {
      errors.price = `The price cannot be more than ${maxPriceLabel}.`;
    }
  }
  return { errors, priceCents: errors.price ? null : priceCents };
}

export function ProductForm({ actorId }: { actorId: string }) {
  return <ProductFormForActor actorId={actorId} key={actorId} />;
}

function ProductFormForActor({ actorId }: { actorId: string }) {
  const router = useRouter();
  const keyFor = useIdempotencyKey();
  const focusAfterRender = useFocusAfterRender();
  const formRef = useRef<HTMLFormElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const [values, setValues] = useState<Record<Field, string>>({ name: "", unit: "", price: "" });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isRecovering, setIsRecovering] = useState(true);
  const [hydratedActor, setHydratedActor] = useState<string | null>(null);
  const [storageBlocked, setStorageBlocked] = useState<string | null>(null);
  const [persistenceError, setPersistenceError] = useState<string | null>(null);
  const [pendingOperation, setPendingOperation] = useState<ProductCreateOperation | null>(null);
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null);
  const [createdSuccessfully, setCreatedSuccessfully] = useState(false);
  const submitLock = useRef<string | null>(null);
  const hasSubmittedOperation = useRef(false);
  const lifecycle = useRef(0);
  const currentActor = useRef(actorId);

  /* eslint-disable react-hooks/set-state-in-effect -- Hydrate the UI from actor-scoped session storage after mount. */
  useEffect(() => {
    const instance = ++lifecycle.current;
    let active = true;
    const saved = readPendingSupervisorOperation(actorId, "product-create", productCollection);
    if (saved.status === "blocked") {
      setStorageBlocked(saved.reason === "conflict"
        ? PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE
        : saved.reason === "corrupt"
          ? "Saved product recovery data is invalid. No product request was sent. Contact support before continuing."
          : "Session storage is unavailable. Product creation is blocked until recovery storage is available.");
      setIsRecovering(false);
      setHydratedActor(actorId);
    } else if (saved.status === "empty") {
      setIsRecovering(false);
      setHydratedActor(actorId);
    } else {
      const operation = saved.operation as ProductCreateOperation;
      // A recovered record may represent an earlier request whose response was lost.
      hasSubmittedOperation.current = true;
      setPendingOperation(operation);
      setValues({
        name: operation.requestPayload.name,
        unit: operation.requestPayload.unit,
        price: formatCentsAsDollars(operation.requestPayload.priceCents),
      });
      setHydratedActor(actorId);

      void recoverSupervisorOperationReceipt(operation).then((result) => {
        if (result.status === "confirmed") {
          const cleared = clearPendingSupervisorOperation(
            operation.actorId,
            operation.kind,
            operation.resourceContext,
            operation.requestKey,
          );
          if (!active || lifecycle.current !== instance || currentActor.current !== actorId) return;
          setPendingOperation(null);
          setCreatedSuccessfully(true);
          setIsRecovering(false);
          if (!cleared) setRecoveryMessage("The product was created, but its recovery record could not be cleared. No second product will be submitted.");
          router.push("/supervisor/products?created=1");
          router.refresh();
          return;
        }
        if (!active || lifecycle.current !== instance || currentActor.current !== actorId) return;
        if (result.reason === "operation_conflict") {
          setStorageBlocked(PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE);
          setIsRecovering(false);
          return;
        }
        if (result.reason === "storage_corrupt" || result.reason === "storage_unavailable") {
          setStorageBlocked(result.reason === "storage_corrupt"
            ? "Saved product recovery data is invalid. No product request was sent. Contact support before continuing."
            : "Session storage is unavailable. Product creation is blocked until recovery storage is available.");
          setIsRecovering(false);
          return;
        }
        setIsRecovering(false);
        setRecoveryMessage("The original product request is still awaiting confirmation. You can retry the same request with its original details.");
      }).catch(() => {
        if (active && lifecycle.current === instance && currentActor.current === actorId) {
          setIsRecovering(false);
          setRecoveryMessage("The original product request is still awaiting confirmation. You can retry the same request with its original details.");
        }
      });
    }
    return () => {
      active = false;
      if (lifecycle.current === instance) lifecycle.current += 1;
    };
  }, [actorId, router]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useUnsavedChanges(
    `product-create:${actorId}`,
    hydratedActor === actorId && !createdSuccessfully && (values.name !== "" || values.unit !== "" || values.price !== ""),
    isSaving || isRecovering || Boolean(pendingOperation) || Boolean(storageBlocked),
  );

  function update(field: Field, value: string) {
    if (isSaving || isRecovering || pendingOperation || storageBlocked || hydratedActor !== actorId) return;
    setValues((current) => ({ ...current, [field]: value }));
    setPersistenceError(null);
    if (errors[field]) setErrors((current) => ({ ...current, [field]: undefined }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitLock.current === actorId || isSaving || isRecovering || storageBlocked || createdSuccessfully || hydratedActor !== actorId) return;
    setSubmitError(null);
    setPersistenceError(null);

    let operation = pendingOperation;
    if (!operation) {
      const { errors: validation, priceCents } = validateProduct(values);
      setErrors(validation);
      if (Object.keys(validation).length > 0 || priceCents === null) {
        focusAfterRender(() => focusFirstInvalid(formRef.current));
        return;
      }

      const body = { name: values.name.trim(), unit: values.unit.trim(), priceCents };
      const parsed = {
        version: 1 as const,
        actorId,
        kind: "product-create" as const,
        requestKey: keyFor(body),
        method: "POST" as const,
        route: "POST /api/products" as const,
        resourceContext: productCollection,
        requestPayload: body,
        state: "unresolved" as const,
      };
      const persisted = persistPendingSupervisorOperation(parsed);
      if (persisted.status !== "persisted") {
        if (persisted.status === "blocked" && persisted.reason === "conflict") {
          setStorageBlocked(PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE);
          return;
        }
        const afterFailure = readPendingSupervisorOperation(actorId, "product-create", productCollection);
        if (afterFailure.status === "empty") {
          setPersistenceError("Product recovery data could not be saved. No request was sent. Check session storage and try again.");
          return;
        }
        setStorageBlocked(afterFailure.status === "blocked"
          ? afterFailure.reason === "conflict"
            ? PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE
            : afterFailure.reason === "corrupt"
              ? "Saved product recovery data is invalid. No product request was sent. Contact support before continuing."
              : "Session storage could not verify product recovery data. No request was sent; reload this page to check it again."
          : "A product recovery record exists but could not be verified as this request. No request was sent; reload this page to recover it.");
        return;
      }
      const verified = readPendingSupervisorOperation(actorId, "product-create", productCollection);
      if (
        verified.status !== "pending" ||
        verified.operation.actorId !== parsed.actorId ||
        verified.operation.kind !== parsed.kind ||
        verified.operation.requestKey !== parsed.requestKey ||
        verified.operation.route !== parsed.route ||
        verified.operation.requestPayload.name !== parsed.requestPayload.name ||
        verified.operation.requestPayload.unit !== parsed.requestPayload.unit ||
        verified.operation.requestPayload.priceCents !== parsed.requestPayload.priceCents
      ) {
        setStorageBlocked(verified.status === "blocked" && verified.reason === "conflict"
          ? PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE
          : "Saved product recovery data could not be verified. No request was sent.");
        return;
      }
      operation = verified.operation as ProductCreateOperation;
      setPendingOperation(operation);
    } else {
      const verified = readPendingSupervisorOperation(actorId, "product-create", productCollection);
      if (
        verified.status !== "pending" ||
        verified.operation.requestKey !== operation.requestKey ||
        verified.operation.kind !== operation.kind ||
        verified.operation.requestPayload.name !== operation.requestPayload.name ||
        verified.operation.requestPayload.unit !== operation.requestPayload.unit ||
        verified.operation.requestPayload.priceCents !== operation.requestPayload.priceCents
      ) {
        setStorageBlocked(verified.status === "blocked" && verified.reason === "conflict"
          ? PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE
          : "The saved product request could not be verified. No retry was sent.");
        return;
      }
      operation = verified.operation as ProductCreateOperation;
    }

    const requestInstance = lifecycle.current;
    const hadEarlierAttempt = hasSubmittedOperation.current;
    submitLock.current = actorId;
    setIsSaving(true);
    hasSubmittedOperation.current = true;
    try {
      await createProduct(operation.requestPayload, operation.requestKey);
      const cleared = clearPendingSupervisorOperation(
        operation.actorId,
        operation.kind,
        operation.resourceContext,
        operation.requestKey,
      );
      if (currentActor.current !== operation.actorId || lifecycle.current !== requestInstance) return;
      setCreatedSuccessfully(true);
      setPendingOperation(null);
      setIsSaving(false);
      if (!cleared) setRecoveryMessage("The product was created, but its recovery record could not be cleared. No second product will be submitted.");
      router.push("/supervisor/products?created=1");
      router.refresh();
    } catch (error) {
      const definitiveFirstAttemptRejection = !hadEarlierAttempt && error instanceof ApiClientError &&
        !error.uncertain &&
        ["VALIDATION_ERROR", "INVALID_JSON", "INVALID_IDEMPOTENCY_KEY", "PAYLOAD_TOO_LARGE"].includes(error.code);
      const cleared = definitiveFirstAttemptRejection && clearPendingSupervisorOperation(
        operation.actorId,
        operation.kind,
        operation.resourceContext,
        operation.requestKey,
      );
      if (currentActor.current !== operation.actorId || lifecycle.current !== requestInstance) return;
      setSubmitError(catalogErrorMessage(error, "The product could not be created. Check its status before retrying."));
      if (cleared) {
        setPendingOperation(null);
        setRecoveryMessage(null);
        hasSubmittedOperation.current = false;
      } else {
        setPendingOperation(operation);
        if (definitiveFirstAttemptRejection) setRecoveryMessage("The request was rejected, but its recovery record could not be cleared. Keep this operation unchanged and retry only with the same request.");
      }
      setIsSaving(false);
      focusAfterRender(() => submitRef.current?.focus());
    } finally {
      if (submitLock.current === actorId) submitLock.current = null;
      if (currentActor.current === actorId) setIsSaving(false);
    }
  }

  const actorReady = hydratedActor === actorId;
  const visibleValues = actorReady ? values : { name: "", unit: "", price: "" };

  return (
    <div className="space-y-6">
      <PageHeader
        backHref="/supervisor/products"
        backLabel="Products"
        description="New products are active and can be loaded onto vans straight away."
        title="New product"
      />
      <form
        className="max-w-xl space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
        noValidate
        onSubmit={handleSubmit}
        ref={formRef}
      >
        <Input
          disabled={!actorReady || isRecovering || isSaving || Boolean(pendingOperation) || Boolean(storageBlocked) || createdSuccessfully}
          error={errors.name}
          label="Product name"
          maxLength={textLimits.name}
          name="name"
          onChange={(event) => update("name", event.target.value)}
          required
          value={visibleValues.name}
        />
        <Input
          disabled={!actorReady || isRecovering || isSaving || Boolean(pendingOperation) || Boolean(storageBlocked) || createdSuccessfully}
          error={errors.unit}
          hint="How it is counted on the van, for example bottle, carton or bag."
          label="Unit"
          maxLength={textLimits.unit}
          name="unit"
          onChange={(event) => update("unit", event.target.value)}
          required
          value={visibleValues.unit}
        />
        <Input
          disabled={!actorReady || isRecovering || isSaving || Boolean(pendingOperation) || Boolean(storageBlocked) || createdSuccessfully}
          error={errors.price}
          hint="In US dollars, per unit."
          inputMode="decimal"
          label="Price per unit ($)"
          name="price"
          onChange={(event) => update("price", event.target.value)}
          placeholder="0.00"
          required
          value={visibleValues.price}
        />
        {isRecovering ? <Alert>Checking for a previously submitted product request…</Alert> : null}
        {storageBlocked ? <Alert variant="error">{storageBlocked}</Alert> : null}
        {persistenceError ? <Alert variant="error">{persistenceError}</Alert> : null}
        {recoveryMessage ? <Alert>{recoveryMessage}</Alert> : null}
        {submitError ? <Alert variant="error">{submitError}</Alert> : null}
        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <GuardedLink className={linkButtonClasses.secondary} href="/supervisor/products">
            Cancel
          </GuardedLink>
          <Button disabled={!actorReady || isRecovering || Boolean(storageBlocked) || isSaving || createdSuccessfully} loading={isSaving || isRecovering} ref={submitRef} type="submit">
            {isRecovering ? "Checking request…" : isSaving ? "Saving..." : pendingOperation ? "Retry same request" : "Create product"}
          </Button>
        </div>
      </form>
    </div>
  );
}
