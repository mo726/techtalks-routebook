"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { Alert, Button, Input } from "@/components/ui";
import { GuardedLink, useUnsavedChanges } from "@/components/unsaved-changes";
import { ApiClientError } from "@/lib/api/client";
import { createProduct } from "@/lib/api/catalog";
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
type ProductCreateOperation = {
  body: { name: string; unit: string; priceCents: string };
  key: string;
};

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

export function ProductForm() {
  const router = useRouter();
  const keyFor = useIdempotencyKey();
  const focusAfterRender = useFocusAfterRender();
  const formRef = useRef<HTMLFormElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const [values, setValues] = useState<Record<Field, string>>({ name: "", unit: "", price: "" });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [pendingOperation, setPendingOperation] = useState<ProductCreateOperation | null>(null);
  const [createdSuccessfully, setCreatedSuccessfully] = useState(false);
  useUnsavedChanges(
    "product-create",
    !createdSuccessfully && (values.name !== "" || values.unit !== "" || values.price !== ""),
    isSaving || Boolean(pendingOperation),
  );

  function update(field: Field, value: string) {
    if (isSaving || pendingOperation) return;
    setValues((current) => ({ ...current, [field]: value }));
    if (errors[field]) setErrors((current) => ({ ...current, [field]: undefined }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSaving) return;
    setSubmitError(null);

    let operation = pendingOperation;
    if (!operation) {
      const { errors: validation, priceCents } = validateProduct(values);
      setErrors(validation);
      if (Object.keys(validation).length > 0 || priceCents === null) {
        focusAfterRender(() => focusFirstInvalid(formRef.current));
        return;
      }

      const body = { name: values.name.trim(), unit: values.unit.trim(), priceCents };
      operation = { body, key: keyFor(body) };
    }

    setIsSaving(true);
    try {
      await createProduct(operation.body, operation.key);
      setCreatedSuccessfully(true);
      setPendingOperation(null);
      setIsSaving(false);
      router.push("/supervisor/products?created=1");
      router.refresh();
    } catch (error) {
      setSubmitError(catalogErrorMessage(error, "The product could not be created. Try again."));
      setPendingOperation(error instanceof ApiClientError && error.uncertain ? operation : null);
      setIsSaving(false);
      // The submit button was disabled while saving; give keyboard focus back.
      focusAfterRender(() => submitRef.current?.focus());
    }
  }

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
          disabled={isSaving || Boolean(pendingOperation)}
          error={errors.name}
          label="Product name"
          maxLength={textLimits.name}
          name="name"
          onChange={(event) => update("name", event.target.value)}
          required
          value={values.name}
        />
        <Input
          disabled={isSaving || Boolean(pendingOperation)}
          error={errors.unit}
          hint="How it is counted on the van, for example bottle, carton or bag."
          label="Unit"
          maxLength={textLimits.unit}
          name="unit"
          onChange={(event) => update("unit", event.target.value)}
          required
          value={values.unit}
        />
        <Input
          disabled={isSaving || Boolean(pendingOperation)}
          error={errors.price}
          hint="In US dollars, per unit."
          inputMode="decimal"
          label="Price per unit ($)"
          name="price"
          onChange={(event) => update("price", event.target.value)}
          placeholder="0.00"
          required
          value={values.price}
        />
        {submitError ? <Alert variant="error">{submitError}</Alert> : null}
        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <GuardedLink className={linkButtonClasses.secondary} href="/supervisor/products">
            Cancel
          </GuardedLink>
          <Button loading={isSaving} ref={submitRef} type="submit">
            {isSaving ? "Saving..." : pendingOperation ? "Retry same request" : "Create product"}
          </Button>
        </div>
      </form>
    </div>
  );
}
