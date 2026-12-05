"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { Alert, Button, Input } from "@/components/ui";
import { createCustomer } from "@/lib/api/catalog";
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

export function CustomerForm() {
  const router = useRouter();
  const keyFor = useIdempotencyKey();
  const focusAfterRender = useFocusAfterRender();
  const formRef = useRef<HTMLFormElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const [values, setValues] = useState<Record<Field, string>>({ name: "", location: "" });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  function update(field: Field, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
    if (errors[field]) setErrors((current) => ({ ...current, [field]: undefined }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSaving) return;
    setSubmitError(null);

    const validation = validateCustomer(values);
    setErrors(validation);
    if (Object.keys(validation).length > 0) {
      focusAfterRender(() => focusFirstInvalid(formRef.current));
      return;
    }

    const body = { name: values.name.trim(), location: values.location.trim() };
    setIsSaving(true);
    try {
      await createCustomer(body, keyFor(body));
      router.push("/supervisor/customers?created=1");
      router.refresh();
    } catch (error) {
      setSubmitError(catalogErrorMessage(error, "The customer could not be created. Try again."));
      setIsSaving(false);
      // The submit button was disabled while saving; give keyboard focus back.
      focusAfterRender(() => submitRef.current?.focus());
    }
  }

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
          error={errors.name}
          label="Customer name"
          maxLength={limits.name}
          name="name"
          onChange={(event) => update("name", event.target.value)}
          required
          value={values.name}
        />
        <Input
          error={errors.location}
          hint="Area, street or landmark the driver will recognise."
          label="Location"
          maxLength={limits.location}
          name="location"
          onChange={(event) => update("location", event.target.value)}
          required
          value={values.location}
        />
        {submitError ? <Alert variant="error">{submitError}</Alert> : null}
        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <Link className={linkButtonClasses.secondary} href="/supervisor/customers">
            Cancel
          </Link>
          <Button loading={isSaving} ref={submitRef} type="submit">
            {isSaving ? "Saving..." : "Create customer"}
          </Button>
        </div>
      </form>
    </div>
  );
}
