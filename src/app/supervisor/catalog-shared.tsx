"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { GuardedLink } from "@/components/unsaved-changes";
import { ApiClientError } from "@/lib/api/client";

export type PageResult<T> = { items: T[]; nextCursor: string | null };
type PageLoader<T> = (options: {
  cursor: string | null;
  signal: AbortSignal;
}) => Promise<{ data: PageResult<T> }>;

export const linkButtonClasses = {
  primary:
    "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 text-sm font-semibold text-white transition hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700",
  secondary:
    "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700",
};

/** Explain an API failure without exposing internal details. */
export function catalogErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof ApiClientError)) return fallback;
  if (error.status === 401) {
    return "Your session has ended. Sign in again to continue.";
  }
  const known: Record<string, string> = {
    ROLE_FORBIDDEN: "Only supervisors can manage customers and products.",
    STAFF_PROFILE_INACTIVE: "This account is no longer active. Contact an administrator.",
    VALIDATION_ERROR: "Some fields are not valid. Check the values and try again.",
    NETWORK_ERROR: "RouteBook could not be reached. Check your connection and try again.",
    CSRF_UNAVAILABLE: "The secure request could not be prepared. Try again.",
    INVALID_CSRF_TOKEN: "The secure request expired. Try again.",
    TEMPORARY_DATABASE_FAILURE: "The database is busy. Try again in a moment.",
    IDEMPOTENCY_KEY_REUSED: "This form was already submitted with different values. Reload the page and try again.",
  };
  if (known[error.code]) return known[error.code];
  if (error.status === 403) return "This account cannot make that change.";
  return fallback;
}

/** Load a cursor-paginated list and append further pages on request. */
export function usePagedList<T>(loader: PageLoader<T>) {
  const [items, setItems] = useState<T[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<unknown>(null);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<unknown>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const loaderRef = useRef(loader);
  const moreController = useRef<AbortController | null>(null);

  useEffect(() => {
    loaderRef.current = loader;
  }, [loader]);

  useEffect(() => {
    const controller = new AbortController();
    loaderRef.current({ cursor: null, signal: controller.signal })
      .then(({ data }) => {
        setItems(data.items);
        setNextCursor(data.nextCursor);
        setStatus("ready");
      })
      .catch((loadError: unknown) => {
        if (controller.signal.aborted) return;
        setError(loadError);
        setStatus("error");
      });
    return () => {
      controller.abort();
      moreController.current?.abort();
    };
  }, [reloadToken]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || isLoadingMore) return;
    const controller = new AbortController();
    moreController.current = controller;
    setIsLoadingMore(true);
    setLoadMoreError(null);
    try {
      const { data } = await loaderRef.current({
        cursor: nextCursor,
        signal: controller.signal,
      });
      setItems((current) => [...current, ...data.items]);
      setNextCursor(data.nextCursor);
    } catch (loadError) {
      if (!controller.signal.aborted) setLoadMoreError(loadError);
    } finally {
      if (!controller.signal.aborted) setIsLoadingMore(false);
    }
  }, [isLoadingMore, nextCursor]);

  const retry = useCallback(() => {
    setStatus("loading");
    setError(null);
    setReloadToken((token) => token + 1);
  }, []);

  return {
    items,
    status,
    error,
    hasMore: nextCursor !== null,
    isLoadingMore,
    loadMoreError,
    loadMore,
    retry,
  };
}

/**
 * Run a focus change after React has re-rendered, for example once a button
 * that was disabled while saving is enabled again.
 */
export function useFocusAfterRender() {
  const pending = useRef<(() => void) | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const run = pending.current;
    pending.current = null;
    run?.();
  }, [tick]);
  return useCallback((focus: () => void) => {
    pending.current = focus;
    setTick((value) => value + 1);
  }, []);
}

/** Focus the first form control that is marked invalid. */
export function focusFirstInvalid(form: HTMLFormElement | null) {
  form?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus();
}

/**
 * One idempotency key per set of form values: retrying the same values reuses
 * the key (so a lost response cannot create a duplicate), while changed values
 * get a fresh key.
 */
export function useIdempotencyKey() {
  const keyRef = useRef<{ key: string; body: string } | null>(null);
  return useCallback((body: unknown) => {
    const serialized = JSON.stringify(body);
    if (!keyRef.current || keyRef.current.body !== serialized) {
      keyRef.current = { key: globalThis.crypto.randomUUID(), body: serialized };
    }
    return keyRef.current.key;
  }, []);
}

export function PageHeader({
  title,
  description,
  action,
  backHref,
  backLabel,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  backHref?: string;
  backLabel?: string;
}) {
  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div>
        {backHref ? (
          <GuardedLink
            className="mb-1 inline-flex min-h-9 items-center rounded-md text-sm font-medium text-blue-700 hover:text-blue-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            href={backHref}
          >
            ← {backLabel}
          </GuardedLink>
        ) : null}
        <h1 className="text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">
          {title}
        </h1>
        {description ? (
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">{description}</p>
        ) : null}
      </div>
      {action}
    </header>
  );
}

export function StatusBadge({ active }: { active: boolean }) {
  return (
    <span
      className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
        active ? "bg-emerald-50 text-emerald-800" : "bg-slate-100 text-slate-600"
      }`}
    >
      {active ? "Active" : "Archived"}
    </span>
  );
}

export function formatCreatedDate(value: string) {
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeZone: "Asia/Beirut",
  }).format(new Date(value));
}

/** Count characters the way PostgreSQL limits do (Unicode code points). */
export function characterCount(value: string) {
  return Array.from(value).length;
}
