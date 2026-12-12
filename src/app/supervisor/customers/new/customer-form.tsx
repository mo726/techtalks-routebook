"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Alert, Button, Input } from "@/components/ui";
import { GuardedLink, useUnsavedChanges } from "@/components/unsaved-changes";
import { ApiClientError } from "@/lib/api/client";
import { createCustomer } from "@/lib/api/catalog";
import {
  clearPendingSupervisorOperation,
  PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE,
  persistPendingSupervisorOperation,
  readPendingSupervisorOperation,
  type PendingSupervisorOperation,
} from "@/lib/api/pending-supervisor-operation";
import { recoverSupervisorOperationReceipt } from "@/lib/api/supervisor-operation-recovery";
import {
  PageHeader,
  catalogErrorMessage,
  characterCount,
  focusFirstInvalid,
  linkButtonClasses,
  useFocusAfterRender,
  useIdempotencyKey,
} from "../../catalog-shared";

type Field = "name" | "location";
type FieldErrors = Partial<Record<Field, string>>;
type CustomerCreateOperation = Extract<PendingSupervisorOperation, { kind: "customer-create" }>;

const customerCollection = { type: "collection" } as const;

const limits: Record<Field, number> = { name: 160, location: 240 };

export function validateCustomer(values: Record<Field, string>): FieldErrors {
  const errors: FieldErrors = {};
  const name = values.name.trim();
  const location = values.location.trim();
  if (!name) errors.name = "Enter the customer's name.";
  else if (characterCount(name) > limits.name) errors.name = `Use ${limits.name} characters or fewer.`;
  if (!location) errors.location = "Enter where the customer is located.";
  else if (characterCount(location) > limits.location) errors.location = `Use ${limits.location} characters or fewer.`;
  return errors;
}

export function CustomerForm({ actorId }: { actorId: string }) {
  return <CustomerFormForActor actorId={actorId} key={actorId} />;
}

function CustomerFormForActor({ actorId }: { actorId: string }) {
  const router = useRouter();
  const keyFor = useIdempotencyKey();
  const focusAfterRender = useFocusAfterRender();
  const formRef = useRef<HTMLFormElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const [values, setValues] = useState<Record<Field, string>>({ name: "", location: "" });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isRecovering, setIsRecovering] = useState(true);
  const [hydratedActor, setHydratedActor] = useState<string | null>(null);
  const [storageBlocked, setStorageBlocked] = useState<string | null>(null);
  const [persistenceError, setPersistenceError] = useState<string | null>(null);
  const [pendingOperation, setPendingOperation] = useState<CustomerCreateOperation | null>(null);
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
    const saved = readPendingSupervisorOperation(actorId, "customer-create", customerCollection);
    if (saved.status === "blocked") {
      setStorageBlocked(saved.reason === "conflict"
        ? PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE
        : saved.reason === "corrupt"
          ? "Saved customer recovery data is invalid. No customer request was sent. Contact support before continuing."
          : "Session storage is unavailable. Customer creation is blocked until recovery storage is available.");
      setIsRecovering(false);
      setHydratedActor(actorId);
    } else if (saved.status === "empty") {
      setIsRecovering(false);
      setHydratedActor(actorId);
    } else {
      const operation = saved.operation as CustomerCreateOperation;
      // A recovered record may represent an earlier request whose response was lost.
      hasSubmittedOperation.current = true;
      setPendingOperation(operation);
      setValues(operation.requestPayload);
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
          if (!cleared) setRecoveryMessage("The customer was created, but its recovery record could not be cleared. No second customer will be submitted.");
          router.push("/supervisor/customers?created=1");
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
            ? "Saved customer recovery data is invalid. No customer request was sent. Contact support before continuing."
            : "Session storage is unavailable. Customer creation is blocked until recovery storage is available.");
          setIsRecovering(false);
          return;
        }
        setIsRecovering(false);
        setRecoveryMessage("The original customer request is still awaiting confirmation. You can retry the same request with its original details.");
      }).catch(() => {
        if (active && lifecycle.current === instance && currentActor.current === actorId) {
          setIsRecovering(false);
          setRecoveryMessage("The original customer request is still awaiting confirmation. You can retry the same request with its original details.");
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
    `customer-create:${actorId}`,
    hydratedActor === actorId && !createdSuccessfully && (values.name !== "" || values.location !== ""),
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
      const validation = validateCustomer(values);
      setErrors(validation);
      if (Object.keys(validation).length > 0) {
        focusAfterRender(() => focusFirstInvalid(formRef.current));
        return;
      }

      const body = { name: values.name.trim(), location: values.location.trim() };
      const parsed = {
        version: 1 as const,
        actorId,
        kind: "customer-create" as const,
        requestKey: keyFor(body),
        method: "POST" as const,
        route: "POST /api/customers" as const,
        resourceContext: customerCollection,
        requestPayload: body,
        state: "unresolved" as const,
      };
      const persisted = persistPendingSupervisorOperation(parsed);
      if (persisted.status !== "persisted") {
        if (persisted.status === "blocked" && persisted.reason === "conflict") {
          setStorageBlocked(PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE);
          return;
        }
        const afterFailure = readPendingSupervisorOperation(actorId, "customer-create", customerCollection);
        if (afterFailure.status === "empty") {
          setPersistenceError("Customer recovery data could not be saved. No request was sent. Check session storage and try again.");
          return;
        }
        setStorageBlocked(afterFailure.status === "blocked"
          ? afterFailure.reason === "conflict"
            ? PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE
            : afterFailure.reason === "corrupt"
              ? "Saved customer recovery data is invalid. No customer request was sent. Contact support before continuing."
              : "Session storage could not verify customer recovery data. No request was sent; reload this page to check it again."
          : "A customer recovery record exists but could not be verified as this request. No request was sent; reload this page to recover it.");
        return;
      }
      const saved = readPendingSupervisorOperation(actorId, "customer-create", customerCollection);
      if (
        saved.status !== "pending" ||
        saved.operation.actorId !== parsed.actorId ||
        saved.operation.kind !== parsed.kind ||
        saved.operation.requestKey !== parsed.requestKey ||
        saved.operation.route !== parsed.route ||
        saved.operation.requestPayload.name !== parsed.requestPayload.name ||
        saved.operation.requestPayload.location !== parsed.requestPayload.location
      ) {
        setStorageBlocked(saved.status === "blocked" && saved.reason === "conflict"
          ? PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE
          : "Saved customer recovery data could not be verified. No request was sent.");
        return;
      }
      operation = saved.operation as CustomerCreateOperation;
      setPendingOperation(operation);
    } else {
      const saved = readPendingSupervisorOperation(actorId, "customer-create", customerCollection);
      if (
        saved.status !== "pending" ||
        saved.operation.requestKey !== operation.requestKey ||
        saved.operation.kind !== operation.kind ||
        saved.operation.requestPayload.name !== operation.requestPayload.name ||
        saved.operation.requestPayload.location !== operation.requestPayload.location
      ) {
        setStorageBlocked(saved.status === "blocked" && saved.reason === "conflict"
          ? PENDING_SUPERVISOR_OPERATION_CONFLICT_MESSAGE
          : "The saved customer request could not be verified. No retry was sent.");
        return;
      }
      operation = saved.operation as CustomerCreateOperation;
    }

    const requestInstance = lifecycle.current;
    const hadEarlierAttempt = hasSubmittedOperation.current;
    submitLock.current = actorId;
    setIsSaving(true);
    hasSubmittedOperation.current = true;
    try {
      await createCustomer(operation.requestPayload, operation.requestKey);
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
      if (!cleared) setRecoveryMessage("The customer was created, but its recovery record could not be cleared. No second customer will be submitted.");
      router.push("/supervisor/customers?created=1");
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
      setSubmitError(catalogErrorMessage(error, "The customer could not be created. Check its status before retrying."));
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
  const visibleValues = actorReady ? values : { name: "", location: "" };

  return (
    <div className="space-y-6">
      <PageHeader
        backHref="/supervisor/customers"
        backLabel="Customers"
        description="New customers are active and can be added to van days straight away."
        title="New customer"
      />
      <form
        className="max-w-xl space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
        noValidate
        onSubmit={handleSubmit}
        ref={formRef}
      >
        <Input
          autoComplete="organization"
          disabled={!actorReady || isRecovering || isSaving || Boolean(pendingOperation) || Boolean(storageBlocked) || createdSuccessfully}
          error={errors.name}
          label="Customer name"
          maxLength={limits.name}
          name="name"
          onChange={(event) => update("name", event.target.value)}
          required
          value={visibleValues.name}
        />
        <Input
          disabled={!actorReady || isRecovering || isSaving || Boolean(pendingOperation) || Boolean(storageBlocked) || createdSuccessfully}
          error={errors.location}
          hint="Area, street or landmark the driver will recognise."
          label="Location"
          maxLength={limits.location}
          name="location"
          onChange={(event) => update("location", event.target.value)}
          required
          value={visibleValues.location}
        />
        {isRecovering ? <Alert>Checking for a previously submitted customer request…</Alert> : null}
        {storageBlocked ? <Alert variant="error">{storageBlocked}</Alert> : null}
        {persistenceError ? <Alert variant="error">{persistenceError}</Alert> : null}
        {recoveryMessage ? <Alert>{recoveryMessage}</Alert> : null}
        {submitError ? <Alert variant="error">{submitError}</Alert> : null}
        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <GuardedLink className={linkButtonClasses.secondary} href="/supervisor/customers">
            Cancel
          </GuardedLink>
          <Button disabled={!actorReady || isRecovering || Boolean(storageBlocked) || isSaving || createdSuccessfully} loading={isSaving || isRecovering} ref={submitRef} type="submit">
            {isRecovering ? "Checking request…" : isSaving ? "Saving..." : pendingOperation ? "Retry same request" : "Create customer"}
          </Button>
        </div>
      </form>
    </div>
  );
}
