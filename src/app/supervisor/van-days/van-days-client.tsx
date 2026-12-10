"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Input } from "@/components/ui/input";
import { LoadingState } from "@/components/ui/loading-state";
import { GuardedLink, useUnsavedChanges } from "@/components/unsaved-changes";
import { ApiClientError } from "@/lib/api/client";
import {
  assignVanDayVisit,
  createVanDay,
  getCustomersPage,
  getProductsPage,
  getVanDaySnapshot,
  getVanDays,
  openVanDay,
  replaceVanDayLoad,
  type CustomerRecord,
  type ProductRecord,
  type VanDayPage,
  type VanDayRecord,
} from "@/lib/api/supervisor-van-days";
import { buildReplacementItems, draftFromDay, draftRowsEqual, type DayDraft } from "@/lib/van-day-drafts";
type Notice = { variant: "info" | "success" | "warning" | "error"; title: string; message: string };
type Operation = {
  kind: "create" | "load" | "visit" | "open";
  dayId: string | null;
  key: string;
  run: () => Promise<{ replayed: boolean; value: unknown }>;
  complete: (value: unknown, replayed: boolean) => Promise<void>;
};

const pageSize = 25;
const catalogPageSize = 100;

function freshKey() {
  return globalThis.crypto.randomUUID();
}

function safeMessage(error: unknown, fallback: string) {
  if (!(error instanceof ApiClientError)) return fallback;
  if (error.status === 401 || error.status === 403) {
    return "Your session may have expired or this account cannot make that change. Sign in again or contact an administrator.";
  }
  const known: Record<string, string> = {
    VAN_DAY_CONFLICT: "Unable to create the van day. A day may already exist for this van and date, or the selected van or driver may already be assigned to another active day.",
    DRIVER_NOT_AVAILABLE: "That driver is no longer active. Refresh the page and choose an active driver.",
    PRODUCT_NOT_AVAILABLE: "One or more selected products are no longer active. Review the load and try again.",
    CUSTOMER_NOT_AVAILABLE: "That customer is no longer active. Refresh the customer list and choose another.",
    VISIT_ALREADY_ASSIGNED: "That customer is already assigned to this van day.",
    DAY_NOT_PREPARING: "This van day is no longer being prepared. Its current state has been refreshed.",
    STALE_REVISION: "This van day changed elsewhere. Your draft is preserved; review the latest saved values before reapplying it.",
    NETWORK_ERROR: "The service could not be reached.",
    CSRF_UNAVAILABLE: "The secure request could not be prepared. Try again.",
    INCONSISTENT_SNAPSHOT: "The van day changed during refresh. Refresh it again before continuing.",
  };
  return known[error.code] ?? fallback;
}

function dateLabel(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" })
    .format(new Date(Date.UTC(year, month - 1, day)));
}

function explainRefreshFailure() {
  return "The change was saved, but the latest state could not be loaded. Refresh this van day before making another change.";
}

export function SupervisorVanDaysClient({ today }: { today: string }) {
  const [days, setDays] = useState<VanDayRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [cursorStack, setCursorStack] = useState<Array<string | null>>([null]);
  const cursorRef = useRef<string | null>(null);
  const [selectedDayId, setSelectedDayId] = useState<string | null>(null);
  const selectedDayRef = useRef<string | null>(null);
  const detailRequestSequences = useRef(new Map<string, number>());
  const focusRefreshInFlight = useRef(false);
  const [details, setDetails] = useState<Record<string, VanDayRecord & { availableStock: Array<{ productId: string; quantity: number }> }>>({});
  const [drafts, setDrafts] = useState<Record<string, DayDraft>>({});
  const [drivers, setDrivers] = useState<VanDayPage["staff"]>([]);
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [customerCursor, setCustomerCursor] = useState<string | null>(null);
  const [productCursor, setProductCursor] = useState<string | null>(null);
  const [hasMoreCustomers, setHasMoreCustomers] = useState(false);
  const [hasMoreProducts, setHasMoreProducts] = useState(false);
  const [listLoading, setListLoading] = useState(true);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [loadErrors, setLoadErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState("");
  const [uncertain, setUncertain] = useState<Operation | null>(null);
  const [refreshBlocked, setRefreshBlocked] = useState<Set<string>>(new Set());
  const operationLock = useRef(false);
  const resetDraftOnRefresh = useRef(new Set<string>());
  const pageRequestSequence = useRef(0);
  const loadError = selectedDayId ? loadErrors[selectedDayId] ?? null : null;

  function setLoadErrorForDay(dayId: string, error: string | null) {
    setLoadErrors((previous) => {
      if (error === null) {
        if (!(dayId in previous)) return previous;
        const next = { ...previous };
        delete next[dayId];
        return next;
      }
      return { ...previous, [dayId]: error };
    });
  }

  const selectedDay = useMemo(
    (): (VanDayRecord & { availableStock?: Array<{ productId: string; quantity: number }> }) | null =>
      selectedDayId ? details[selectedDayId] ?? days.find((day) => day.id === selectedDayId) ?? null : null,
    [days, details, selectedDayId],
  );
  const selectedDraft = selectedDayId ? drafts[selectedDayId] : undefined;
  useUnsavedChanges("van-day-load", Object.values(drafts).some((draft) => draft.dirty), busy || Boolean(uncertain));
  const recordRef = useRef({ days, details });
  useEffect(() => { recordRef.current = { days, details }; }, [days, details]);

  const beginDetailRequest = useCallback((dayId: string) => {
    const sequence = (detailRequestSequences.current.get(dayId) ?? 0) + 1;
    detailRequestSequences.current.set(dayId, sequence);
    return sequence;
  }, []);

  const isCurrentDetailRequest = useCallback((dayId: string, sequence: number) => {
    return detailRequestSequences.current.get(dayId) === sequence;
  }, []);

  const applySnapshot = useCallback((snapshot: VanDayRecord & { availableStock: Array<{ productId: string; quantity: number }> }, resetDraft = false) => {
    setDetails((previous) => ({ ...previous, [snapshot.id]: snapshot }));
    setDays((previous) => previous.map((day) => day.id === snapshot.id ? { ...day, ...snapshot } : day));
    setDrafts((previous) => {
      const existing = previous[snapshot.id];
      if (resetDraft || !existing) return { ...previous, [snapshot.id]: draftFromDay(snapshot) };
      const changedRemotely = existing.baseRevision !== snapshot.revision;
      if (!existing.dirty) return { ...previous, [snapshot.id]: draftFromDay(snapshot) };
      return {
        ...previous,
        [snapshot.id]: {
          ...existing,
          baseRevision: snapshot.revision,
          staleBlocked: existing.staleBlocked || changedRemotely,
        },
      };
    });
    if (resetDraft) resetDraftOnRefresh.current.delete(snapshot.id);
    setRefreshBlocked((previous) => {
      if (!previous.has(snapshot.id)) return previous;
      const next = new Set(previous);
      next.delete(snapshot.id);
      return next;
    });
  }, []);

  const fetchDayPage = useCallback(async (cursor: string | null, preserveCursorStack = false) => {
    const requestSequence = ++pageRequestSequence.current;
    setListLoading(true);
    setListError(null);
    try {
      const result = await getVanDays({ cursor, limit: pageSize });
      if (requestSequence !== pageRequestSequence.current || cursorRef.current !== cursor) return null;
      setDays(result.data.vanDays);
      setDrivers(result.data.staff ?? []);
      setNextCursor(result.data.nextCursor);
      if (!preserveCursorStack && cursor === null) setCursorStack([null]);
      if (!selectedDayRef.current && result.data.vanDays[0]) {
        selectedDayRef.current = result.data.vanDays[0].id;
        setSelectedDayId(result.data.vanDays[0].id);
      }
      return result.data;
    } catch (error) {
      if (requestSequence === pageRequestSequence.current) setListError(safeMessage(error, "Van days could not be loaded."));
      return null;
    } finally {
      if (requestSequence === pageRequestSequence.current) setListLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    let pageSequence: number | null = null;
    void Promise.resolve().then(() => {
      if (!active) return;
      const request = fetchDayPage(null);
      pageSequence = pageRequestSequence.current;
      return request;
    });
    Promise.all([getCustomersPage({ limit: catalogPageSize }), getProductsPage({ limit: catalogPageSize })])
      .then(([customerResult, productResult]) => {
        if (!active) return;
        setCustomers(customerResult.data.items);
        setCustomerCursor(customerResult.data.nextCursor);
        setHasMoreCustomers(customerResult.data.nextCursor !== null);
        setProducts(productResult.data.items);
        setProductCursor(productResult.data.nextCursor);
        setHasMoreProducts(productResult.data.nextCursor !== null);
      })
      .catch((error: unknown) => {
        if (active) setCatalogError(safeMessage(error, "Products and customers could not be loaded."));
      })
      .finally(() => { if (active) setCatalogLoading(false); });
    return () => {
      active = false;
      if (pageSequence !== null && pageRequestSequence.current === pageSequence) pageRequestSequence.current += 1;
    };
  }, [fetchDayPage]);

  useEffect(() => {
    selectedDayRef.current = selectedDayId;
    if (!selectedDayId) return;
    const base = recordRef.current.details[selectedDayId] ?? recordRef.current.days.find((day) => day.id === selectedDayId);
    if (!base) return;
    const controller = new AbortController();
    let active = true;
    const requestSequence = beginDetailRequest(selectedDayId);
    setDetailLoading(true);
    setDetailError(null);
    getVanDaySnapshot(base, { signal: controller.signal })
      .then((snapshot) => {
        if (active && selectedDayRef.current === selectedDayId && isCurrentDetailRequest(selectedDayId, requestSequence)) {
          applySnapshot(snapshot, resetDraftOnRefresh.current.has(snapshot.id));
        }
      })
      .catch((error: unknown) => {
        if (active && selectedDayRef.current === selectedDayId && isCurrentDetailRequest(selectedDayId, requestSequence) && !(error instanceof DOMException && error.name === "AbortError")) {
          setDetailError(safeMessage(error, "This van day could not be refreshed."));
        }
      })
      .finally(() => {
        if (active && selectedDayRef.current === selectedDayId && isCurrentDetailRequest(selectedDayId, requestSequence)) {
          setDetailLoading(false);
        }
      });
    return () => { active = false; controller.abort(); };
  }, [applySnapshot, beginDetailRequest, isCurrentDetailRequest, selectedDayId]);

  function selectDay(dayId: string) {
    selectedDayRef.current = dayId;
    setSelectedDayId(dayId);
    setCustomerId("");
    setShowOpenConfirmation(false);
    setNotice(null);
  }

  async function refreshAfterOperation(dayId: string, resetDraft: boolean, baseOverride?: VanDayRecord, writeSucceeded = true) {
    let snapshot: VanDayRecord & { availableStock: Array<{ productId: string; quantity: number }> };
    let requestSequence: number | null = null;
    try {
      const base = baseOverride ?? recordRef.current.details[dayId] ?? recordRef.current.days.find((day) => day.id === dayId);
      if (!base) throw new Error("The van day could not be found.");
      requestSequence = beginDetailRequest(dayId);
      if (selectedDayRef.current === dayId) {
        setDetailLoading(true);
        setDetailError(null);
      }
      snapshot = await getVanDaySnapshot(base);
      if (!isCurrentDetailRequest(dayId, requestSequence)) return false;
      applySnapshot(snapshot, resetDraft);
    } catch {
      if (requestSequence !== null && !isCurrentDetailRequest(dayId, requestSequence)) return false;
      setRefreshBlocked((previous) => new Set(previous).add(dayId));
      if (writeSucceeded && resetDraft) {
        resetDraftOnRefresh.current.add(dayId);
      }
      setNotice({
        variant: "warning",
        title: writeSucceeded ? "Saved, refresh needed" : "Latest state unavailable",
        message: writeSucceeded
          ? explainRefreshFailure()
          : "The change was rejected because the day changed. Your draft is preserved; refresh before reapplying it.",
      });
      return false;
    } finally {
      if (requestSequence !== null && selectedDayRef.current === dayId && isCurrentDetailRequest(dayId, requestSequence)) {
        setDetailLoading(false);
      }
    }

    await fetchDayPage(cursorRef.current, true);
    return true;
  }

  const refreshSelectedDay = useCallback(async () => {
    if (!selectedDay) return;
    const requestedDayId = selectedDay.id;
    const requestSequence = beginDetailRequest(requestedDayId);
    setDetailLoading(true);
    setDetailError(null);
    try {
      const snapshot = await getVanDaySnapshot(selectedDay);
      if (selectedDayRef.current !== requestedDayId || !isCurrentDetailRequest(requestedDayId, requestSequence)) return;
      const shouldResetDraft = resetDraftOnRefresh.current.has(requestedDayId);
      applySnapshot(snapshot, shouldResetDraft);
      setRefreshBlocked((previous) => {
        const next = new Set(previous);
        next.delete(requestedDayId);
        return next;
      });
      if (shouldResetDraft) {
        setNotice({ variant: "success", title: "Saved state refreshed", message: "The latest saved van-day state is ready." });
      }
    } catch (error) {
      if (selectedDayRef.current !== requestedDayId || !isCurrentDetailRequest(requestedDayId, requestSequence)) return;
      setDetailError(safeMessage(error, "This van day could not be refreshed."));
    } finally {
      if (selectedDayRef.current === requestedDayId && isCurrentDetailRequest(requestedDayId, requestSequence)) {
        setDetailLoading(false);
      }
    }
  }, [applySnapshot, beginDetailRequest, isCurrentDetailRequest, selectedDay]);

  useEffect(() => {
    function refreshWhenWindowRegainsFocus() {
      if (
        document.visibilityState === "hidden" ||
        detailLoading ||
        busy ||
        uncertain ||
        operationLock.current ||
        focusRefreshInFlight.current
      ) {
        return;
      }
      focusRefreshInFlight.current = true;
      void refreshSelectedDay().finally(() => { focusRefreshInFlight.current = false; });
    }

    window.addEventListener("focus", refreshWhenWindowRegainsFocus);
    return () => window.removeEventListener("focus", refreshWhenWindowRegainsFocus);
  }, [busy, detailLoading, refreshSelectedDay, uncertain]);

  async function executeOperation(operation: Operation) {
    if (operationLock.current || (uncertain && operation !== uncertain)) return;
    operationLock.current = true;
    setBusy(true);
    setBusyLabel(operation.kind === "create" ? "Creating van day…" : operation.kind === "load" ? "Saving opening load…" : operation.kind === "visit" ? "Assigning visit…" : "Opening van day…");
    setNotice(null);
    try {
      const result = await operation.run();
      setUncertain(null);
      if (operation.dayId) {
        await operation.complete(result.value, result.replayed);
      } else {
        await operation.complete(result.value, result.replayed);
      }
    } catch (error) {
      if (error instanceof ApiClientError && error.uncertain) {
        setUncertain(operation);
        setNotice({ variant: "warning", title: "Result not confirmed", message: "The request may have been saved. Retry the exact same request to safely confirm its result." });
      } else {
        const message = safeMessage(error, "The change could not be completed.");
        setNotice({ variant: "error", title: "Change not completed", message });
        if (error instanceof ApiClientError && error.code === "STALE_REVISION" && operation.dayId) {
          await refreshAfterOperation(operation.dayId, false, undefined, false);
          setDrafts((previous) => {
            const draft = previous[operation.dayId!];
            if (!draft) return previous;
            return { ...previous, [operation.dayId!]: { ...draft, staleBlocked: true } };
          });
        } else if (error instanceof ApiClientError && error.code === "DAY_NOT_PREPARING" && operation.dayId) {
          await refreshAfterOperation(operation.dayId, false, undefined, false);
        }
      }
    } finally {
      setBusy(false);
      setBusyLabel("");
      operationLock.current = false;
    }
  }

  async function loadMoreCatalog(kind: "customers" | "products") {
    if (catalogLoading) return;
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      if (kind === "customers" && customerCursor) {
        const result = await getCustomersPage({ cursor: customerCursor, limit: catalogPageSize });
        setCustomers((current) => [...current, ...result.data.items]);
        setCustomerCursor(result.data.nextCursor);
        setHasMoreCustomers(result.data.nextCursor !== null);
      } else if (kind === "products" && productCursor) {
        const result = await getProductsPage({ cursor: productCursor, limit: catalogPageSize });
        setProducts((current) => [...current, ...result.data.items]);
        setProductCursor(result.data.nextCursor);
        setHasMoreProducts(result.data.nextCursor !== null);
      }
    } catch (error) {
      setCatalogError(safeMessage(error, "The list could not be loaded."));
    } finally {
      setCatalogLoading(false);
    }
  }

  async function retryCatalogs() {
    if (catalogLoading) return;
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const [customerResult, productResult] = await Promise.all([
        getCustomersPage({ limit: catalogPageSize }),
        getProductsPage({ limit: catalogPageSize }),
      ]);
      setCustomers((current) => [...new Map([...current, ...customerResult.data.items].map((item) => [item.id, item])).values()]);
      setProducts((current) => [...new Map([...current, ...productResult.data.items].map((item) => [item.id, item])).values()]);
      setCustomerCursor((current) => current ?? customerResult.data.nextCursor);
      setProductCursor((current) => current ?? productResult.data.nextCursor);
      setHasMoreCustomers((current) => current || customerResult.data.nextCursor !== null);
      setHasMoreProducts((current) => current || productResult.data.nextCursor !== null);
    } catch (error) {
      setCatalogError(safeMessage(error, "Products and customers could not be loaded."));
    } finally {
      setCatalogLoading(false);
    }
  }

  function updateDraft(dayId: string, update: (draft: DayDraft) => DayDraft) {
    setDrafts((previous) => {
      const current = previous[dayId] ?? (details[dayId] ? draftFromDay(details[dayId]) : undefined);
      if (!current) return previous;
      const next = update(current);
      const saved = details[dayId]?.load ?? [];
      const savedRows = saved.map(({ productId, quantity }, index) => ({ key: String(index), productId, quantity: String(quantity) }));
      return { ...previous, [dayId]: { ...next, dirty: !draftRowsEqual(next.rows, savedRows) } };
    });
  }

  function addLoadRow() {
    if (!selectedDayId) return;
    updateDraft(selectedDayId, (draft) => ({ ...draft, rows: [...draft.rows, { key: freshKey(), productId: "", quantity: "" }] }));
  }

  function updateLoadRow(key: string, field: "productId" | "quantity", value: string) {
    if (!selectedDayId) return;
    setLoadErrorForDay(selectedDayId, null);
    updateDraft(selectedDayId, (draft) => ({
      ...draft,
      rows: draft.rows.map((row) => row.key === key ? { ...row, [field]: value } : row),
    }));
  }

  function removeLoadRow(key: string) {
    if (!selectedDayId) return;
    setLoadErrorForDay(selectedDayId, null);
    updateDraft(selectedDayId, (draft) => ({ ...draft, rows: draft.rows.filter((row) => row.key !== key) }));
  }

  function saveLoad() {
    if (!selectedDay || !selectedDraft || selectedDay.state !== "PREPARING") return;
    const payload = buildReplacementItems(selectedDraft.rows);
    if (payload.error) { setLoadErrorForDay(selectedDay.id, payload.error); return; }
    setLoadErrorForDay(selectedDay.id, null);
    const body = { expectedRevision: selectedDraft.baseRevision, items: payload.items! };
    const dayId = selectedDay.id;
    const key = freshKey();
    void executeOperation({
      kind: "load", dayId, key,
      run: async () => {
        const response = await replaceVanDayLoad(dayId, body, key);
        return { replayed: response.replayed, value: response.data };
      },
      complete: async (_value, replayed) => {
        const refreshed = await refreshAfterOperation(dayId, true);
        if (!refreshed) return;
        setNotice({ variant: "success", title: replayed ? "Saved load confirmed" : "Opening load saved", message: replayed ? "The original save was confirmed. The latest saved state has been loaded." : "The full opening load has been replaced." });
      },
    });
  }

  const [vanCode, setVanCode] = useState("");
  const [businessDate, setBusinessDate] = useState(today);
  const [driverId, setDriverId] = useState("");
  const [createErrors, setCreateErrors] = useState<Record<string, string>>({});
  function submitCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const errors: Record<string, string> = {};
    if (!vanCode.trim() || vanCode.trim().length > 40) errors.vanCode = "Enter a van code with 1 to 40 characters.";
    const parsedDate = new Date(`${businessDate}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate) || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== businessDate) errors.businessDate = "Choose a valid business date.";
    if (!driverId) errors.driverId = "Choose an active driver.";
    if (Object.keys(errors).length) { setCreateErrors(errors); return; }
    setCreateErrors({});
    const body = { vanCode: vanCode.trim().toUpperCase(), businessDate, driverId };
    const key = freshKey();
    void executeOperation({
      kind: "create", dayId: null, key,
      run: async () => {
        const result = await createVanDay(body, key);
        return { replayed: result.replayed, value: result.data.data.vanDay };
      },
      complete: async (value, replayed) => {
        const created = value as { id: string; vanCode: string; businessDate: string; state: "PREPARING"; revision: number; driver: { id: string; displayName: string } };
        const record: VanDayRecord = { ...created, load: [], visits: [] };
        selectedDayRef.current = record.id;
        setSelectedDayId(record.id);
        setDetails((previous) => ({ ...previous, [record.id]: { ...record, availableStock: [] } }));
        setDrafts((previous) => ({ ...previous, [record.id]: draftFromDay(record) }));
        cursorRef.current = null;
        setCursorStack([null]);
        await fetchDayPage(null);
        const refreshed = await refreshAfterOperation(record.id, true, record);
        setVanCode("");
        if (refreshed) setNotice({ variant: "success", title: replayed ? "Van day creation confirmed" : "Van day created", message: `${record.vanCode} is ready for its opening load and visits.` });
      },
    });
  }

  const [customerId, setCustomerId] = useState("");
  const activeCustomers = customers.filter((customer) => customer.active);
  function addVisit() {
    if (!selectedDay || !selectedDayId || selectedDay.state !== "PREPARING" || !customerId) return;
    const dayId = selectedDay.id;
    const body = { customerId };
    const key = freshKey();
    void executeOperation({
      kind: "visit", dayId, key,
      run: async () => {
        const response = await assignVanDayVisit(dayId, body, key);
        return { replayed: response.replayed, value: response.data };
      },
      complete: async (_value, replayed) => {
        const refreshed = await refreshAfterOperation(dayId, false);
        setCustomerId("");
        if (refreshed) setNotice({ variant: "success", title: replayed ? "Visit assignment confirmed" : "Visit assigned", message: "The latest visit order has been loaded." });
      },
    });
  }

  const [showOpenConfirmation, setShowOpenConfirmation] = useState(false);
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null);
  const confirmHeadingRef = useRef<HTMLHeadingElement>(null);
  const confirmationWasOpen = useRef(false);
  useEffect(() => {
    if (showOpenConfirmation) {
      confirmHeadingRef.current?.focus();
      confirmationWasOpen.current = true;
    } else if (confirmationWasOpen.current) {
      reviewHeadingRef.current?.focus();
      confirmationWasOpen.current = false;
    }
  }, [showOpenConfirmation]);

  function confirmOpen() {
    if (!selectedDay || !selectedDayId || selectedDay.state !== "PREPARING" || !selectedDraft) return;
    const positiveSavedLoad = selectedDay.load.some((item) => item.quantity > 0);
    if (!positiveSavedLoad || selectedDraft.dirty || selectedDraft.staleBlocked || refreshBlocked.has(selectedDay.id)) return;
    const driverIsActive = (drivers ?? []).some((driver) => driver.id === selectedDay.driver.id);
    if (!driverIsActive) return;
    setShowOpenConfirmation(false);
    const dayId = selectedDay.id;
    const body = { expectedRevision: selectedDay.revision };
    const key = freshKey();
    void executeOperation({
      kind: "open", dayId, key,
      run: async () => {
        const response = await openVanDay(dayId, body, key);
        return { replayed: response.replayed, value: response.data };
      },
      complete: async (_value, replayed) => {
        const refreshed = await refreshAfterOperation(dayId, true);
        if (!refreshed) return;
        setNotice({ variant: "success", title: replayed ? "Opening confirmed" : "Van day opened", message: "The van day is now read-only for load and visit changes." });
      },
    });
  }

  async function changeDayPage(direction: "next" | "previous") {
    if (busy || uncertain) return;
    if (direction === "next" && nextCursor) {
      const newStack = [...cursorStack, nextCursor];
      cursorRef.current = nextCursor;
      setCursorStack(newStack);
      const page = await fetchDayPage(nextCursor, true);
      if (page?.vanDays[0]) selectDay(page.vanDays[0].id);
    } else if (direction === "previous" && cursorStack.length > 1) {
      const newStack = cursorStack.slice(0, -1);
      const cursor = newStack[newStack.length - 1] ?? null;
      cursorRef.current = cursor;
      setCursorStack(newStack);
      const page = await fetchDayPage(cursor, true);
      if (page?.vanDays[0]) selectDay(page.vanDays[0].id);
    }
  }

  const existingCustomers = new Set(selectedDay?.visits.map((visit) => visit.customer.id) ?? []);
  const loadValidation = selectedDraft ? buildReplacementItems(selectedDraft.rows) : null;
  const canSaveLoad = Boolean(
    selectedDay && selectedDraft && selectedDay.state === "PREPARING" && selectedDraft.dirty &&
    !selectedDraft.staleBlocked && !busy && !uncertain && !refreshBlocked.has(selectedDay.id) && !loadValidation?.error,
  );
  const canOpen = Boolean(
    selectedDay && selectedDraft && selectedDay.state === "PREPARING" &&
    selectedDay.load.some((item) => item.quantity > 0) && !selectedDraft.dirty && !selectedDraft.staleBlocked &&
    !refreshBlocked.has(selectedDay.id) && (drivers ?? []).some((driver) => driver.id === selectedDay.driver.id) &&
    !busy && !uncertain,
  );

  return (
    <div className="space-y-6">
      <header>
        <p className="text-sm font-semibold uppercase tracking-wide text-blue-800">Supervisor workflow</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Van days</h1>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">Create a van day, set its opening load, assign customer visits, then review and open it for the driver.</p>
      </header>

      {notice ? <Alert variant={notice.variant} title={notice.title}>{notice.message}</Alert> : null}
      {busy ? <div aria-live="polite" className="sr-only" role="status">{busyLabel}</div> : null}
      {uncertain ? (
        <Alert variant="warning" title="Request outcome is uncertain">
          <p>Retry the same request and idempotency key to confirm whether it was saved. Other changes are paused until this is resolved.</p>
          <Button className="mt-3" disabled={busy} onClick={() => void executeOperation(uncertain)} variant="secondary">Retry the same request</Button>
        </Alert>
      ) : null}

      <section aria-labelledby="create-day-heading" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        <h2 className="text-lg font-semibold text-slate-950" id="create-day-heading">Create a van day</h2>
        <form className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4" onSubmit={submitCreate}>
          <Input autoComplete="off" error={createErrors.vanCode} label="Van code" maxLength={40} onChange={(event) => setVanCode(event.target.value)} value={vanCode} />
          <Input error={createErrors.businessDate} label="Business date" onChange={(event) => setBusinessDate(event.target.value)} type="date" value={businessDate} />
          <div className="space-y-1.5">
            <label className="block text-sm font-medium text-slate-800" htmlFor="van-day-driver">Active driver</label>
            <select aria-describedby={createErrors.driverId ? "van-day-driver-error" : undefined} aria-invalid={Boolean(createErrors.driverId)} className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:bg-slate-100" disabled={drivers?.length === 0 || listLoading || busy || Boolean(uncertain)} id="van-day-driver" onChange={(event) => setDriverId(event.target.value)} value={driverId}>
              <option value="">Choose a driver</option>
              {(drivers ?? []).map((driver) => <option key={driver.id} value={driver.id}>{driver.displayName}</option>)}
            </select>
            {createErrors.driverId ? <p className="text-sm text-red-700" id="van-day-driver-error" role="alert">{createErrors.driverId}</p> : null}
            {drivers?.length === 0 ? <p className="text-sm text-slate-600">No active drivers are available.</p> : null}
            {listLoading ? <p aria-live="polite" className="text-sm text-slate-600" role="status">Loading active drivers…</p> : null}
          </div>
          <div className="flex items-end">
            <Button className="w-full sm:w-auto" disabled={busy || listLoading || Boolean(uncertain) || drivers?.length === 0} loading={busy && busyLabel.startsWith("Creating")} type="submit">Create van day</Button>
          </div>
        </form>
      </section>

      <section aria-labelledby="existing-days-heading" className="grid gap-6 xl:grid-cols-[minmax(16rem,0.8fr)_minmax(0,1.6fr)]">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-slate-950" id="existing-days-heading">Van days</h2>
            <div className="flex gap-2">
              <Button disabled={cursorStack.length <= 1 || busy || listLoading || Boolean(uncertain)} onClick={() => void changeDayPage("previous")} size="sm" variant="secondary">Previous</Button>
              <Button disabled={!nextCursor || busy || listLoading || Boolean(uncertain)} onClick={() => void changeDayPage("next")} size="sm" variant="secondary">Next</Button>
            </div>
          </div>
          {listLoading && days.length === 0 ? <LoadingState label="Loading van days…" /> : null}
          {listError ? <ErrorState message={listError} onRetry={() => void fetchDayPage(cursorRef.current)} title="Van days unavailable" /> : null}
          {!listLoading && !listError && days.length === 0 ? <EmptyState description="Create a van day to begin preparing the route." title="No van days yet" /> : null}
          <ul aria-label="Van day list" className="space-y-2" id="van-day-list">
            {days.map((day) => {
              const dayDraft = drafts[day.id];
              const isSelected = day.id === selectedDayId;
              return (
                <li key={day.id}>
                <button aria-pressed={isSelected} className={`w-full rounded-xl border p-4 text-left transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${isSelected ? "border-blue-700 bg-blue-50" : "border-slate-200 bg-white hover:border-slate-400"}`} onClick={() => selectDay(day.id)} type="button">
                  <span className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-slate-950">{day.vanCode}</span>
                    <span className="rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-700">{day.state.toLowerCase()}</span>
                  </span>
                  <span className="mt-1 block text-sm text-slate-600">{dateLabel(day.businessDate)} · {day.driver.displayName}</span>
                  <span className="mt-1 block text-xs text-slate-600">{day.load.length} load products · {day.visits.length} visits{dayDraft?.dirty ? " · unsaved draft" : ""}</span>
                </button>
                </li>
              );
            })}
          </ul>
          {listLoading && days.length > 0 ? <p aria-live="polite" className="text-sm text-slate-600" role="status">Refreshing van days…</p> : null}
        </div>

        <div className="min-w-0 space-y-5">
          {!selectedDay ? (
            <EmptyState title="Select a van day" description="Choose a day from the list, or create a new one." />
          ) : (
            <>
              <section aria-labelledby="day-summary-heading" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium text-slate-600">{dateLabel(selectedDay.businessDate)} · {selectedDay.driver.displayName}</p>
                    <h2 className="mt-1 text-xl font-bold text-slate-950" id="day-summary-heading">{selectedDay.vanCode}</h2>
                  </div>
                  <span className={`rounded-full px-3 py-1 text-sm font-semibold ${selectedDay.state === "PREPARING" ? "bg-amber-100 text-amber-900" : "bg-emerald-100 text-emerald-900"}`}>{selectedDay.state}</span>
                </div>
                <p className="mt-3 text-sm text-slate-600">Revision {selectedDay.revision}. {selectedDay.state === "PREPARING" ? "Changes are saved before the day opens." : "Load and visit assignments are read-only."}</p>
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  {detailLoading ? <p aria-live="polite" className="text-sm text-slate-600" role="status">Refreshing the latest saved state…</p> : null}
                  <Button disabled={detailLoading || busy || Boolean(uncertain)} onClick={() => void refreshSelectedDay()} size="sm" variant="secondary">Refresh van day</Button>
                  {selectedDay.state === "OPEN" ? (
                    <GuardedLink className="inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700" href={`/supervisor/reconciliation?vanDayId=${encodeURIComponent(selectedDay.id)}`}>Close this day</GuardedLink>
                  ) : selectedDay.state === "CLOSED" ? (
                    <GuardedLink className="inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700" href={`/supervisor/reconciliation?vanDayId=${encodeURIComponent(selectedDay.id)}`}>View saved reconciliation</GuardedLink>
                  ) : null}
                </div>
                {detailError ? <ErrorState className="mt-3" message={detailError} onRetry={() => void refreshSelectedDay()} title="Could not refresh van day" /> : null}
                {refreshBlocked.has(selectedDay.id) ? <Alert className="mt-3" variant="warning" title="Refresh required">The write succeeded, but its current server state is unknown. Refresh before continuing.</Alert> : null}
              </section>

              {catalogLoading ? <p aria-live="polite" className="text-sm text-slate-600" role="status">Loading customer and product choices…</p> : null}
              {catalogError ? (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800" role="alert">
                  <p>{catalogError}</p>
                  <Button className="mt-2" disabled={catalogLoading || busy} onClick={() => void retryCatalogs()} size="sm" variant="secondary">Reload choices</Button>
                </div>
              ) : null}

              {selectedDraft?.staleBlocked ? (
                <Alert variant="warning" title="Draft needs review">
                  <p>The saved van day changed while this draft was open. Your edits are preserved. Review the saved values and explicitly reapply your draft against revision {selectedDraft.baseRevision} when ready.</p>
                  <div className="mt-2">
                    <p className="font-semibold">Latest saved opening load</p>
                    {selectedDay.load.length ? (
                      <ul className="mt-1 list-inside list-disc">
                        {selectedDay.load.map((item) => <li key={item.productId}>{item.productName}: {item.quantity} {item.unit}</li>)}
                      </ul>
                    ) : <p>No products are currently saved.</p>}
                  </div>
                  <Button className="mt-3" disabled={busy || Boolean(uncertain) || refreshBlocked.has(selectedDay.id)} onClick={() => updateDraft(selectedDay.id, (draft) => ({ ...draft, staleBlocked: false }))} variant="secondary">Reapply my draft to the latest revision</Button>
                </Alert>
              ) : null}

              <section aria-labelledby="load-heading" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-lg font-semibold text-slate-950" id="load-heading">Opening load</h3>
                    <p className="mt-1 text-sm text-slate-600">Set the starting quantity for each product. Saving replaces the complete load.</p>
                  </div>
                  {selectedDay.state === "PREPARING" ? <Button disabled={!selectedDraft || detailLoading || catalogLoading || busy || Boolean(uncertain) || refreshBlocked.has(selectedDay.id) || (selectedDraft?.rows.length ?? 0) >= 100} onClick={addLoadRow} variant="secondary">Add product</Button> : null}
                </div>
                {selectedDay.state === "PREPARING" ? (
                  selectedDraft?.rows.length ? (
                    <div className="mt-4 space-y-3">
                      {selectedDraft.rows.map((row, index) => {
                        const chosen = new Set(selectedDraft.rows.filter((item) => item.key !== row.key && item.quantity.trim() !== "0").map((item) => item.productId));
                        const currentProduct = products.find((product) => product.id === row.productId);
                        const savedProduct = selectedDay.load.find((product) => product.productId === row.productId);
                        const rowValidation = loadValidation?.error && loadValidation.rowKey === row.key ? loadValidation : null;
                        const productErrorId = rowValidation?.field === "productId" ? `load-product-${row.key}-error` : undefined;
                        return (
                          <div className="grid gap-3 rounded-xl border border-slate-200 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(8rem,0.4fr)_auto] sm:items-end" key={row.key}>
                            <div className="space-y-1.5">
                              <label className="block text-sm font-medium text-slate-800" htmlFor={`load-product-${row.key}`}>Product {index + 1}</label>
                              <select aria-describedby={productErrorId} aria-invalid={Boolean(productErrorId)} className={`min-h-11 w-full rounded-lg border bg-white px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:bg-slate-100 ${productErrorId ? "border-red-500" : "border-slate-300"}`} disabled={catalogLoading || busy || Boolean(uncertain)} id={`load-product-${row.key}`} onChange={(event) => updateLoadRow(row.key, "productId", event.target.value)} value={row.productId}>
                                <option value="">Choose a product</option>
                                {!currentProduct && savedProduct ? <option value={savedProduct.productId}>{savedProduct.productName} ({savedProduct.unit}; currently loaded)</option> : null}
                                {currentProduct && !currentProduct.active ? <option value={currentProduct.id} disabled>{currentProduct.name} (inactive; already in load)</option> : null}
                                {products.filter((product) => product.active && (!chosen.has(product.id) || product.id === row.productId)).map((product) => <option key={product.id} value={product.id}>{product.name} ({product.unit})</option>)}
                              </select>
                              {currentProduct && !currentProduct.active ? <p className="text-xs text-amber-800">This saved product is inactive and cannot be newly selected.</p> : null}
                              {productErrorId ? <p className="text-sm text-red-700" id={productErrorId} role="alert">{rowValidation?.error}</p> : null}
                            </div>
                            <Input disabled={busy || Boolean(uncertain)} error={rowValidation?.field === "quantity" ? rowValidation.error : undefined} inputMode="numeric" label="Opening quantity" max={1_000_000} min={0} onChange={(event) => updateLoadRow(row.key, "quantity", event.target.value)} step={1} type="number" value={row.quantity} />
                            <Button aria-label={`Remove product row ${index + 1}`} disabled={busy || Boolean(uncertain)} onClick={() => removeLoadRow(row.key)} variant="ghost">Remove</Button>
                          </div>
                        );
                      })}
                    </div>
                  ) : <p className="mt-4 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">No products in the opening load. Add products before opening the van day.</p>
                ) : (
                  <ul className="mt-4 divide-y divide-slate-100 rounded-lg border border-slate-200">
                    {selectedDay.load.length ? selectedDay.load.map((item) => <li className="flex justify-between gap-4 p-3 text-sm" key={item.productId}><span>{item.productName} <span className="text-slate-500">({item.unit})</span></span><span className="font-semibold">{item.quantity}</span></li>) : <li className="p-3 text-sm text-slate-600">No opening load recorded.</li>}
                  </ul>
                )}
                {selectedDay.state === "PREPARING" && (loadError || (selectedDraft?.dirty && loadValidation?.error && !loadValidation.rowKey ? loadValidation.error : null)) ? <p className="mt-3 text-sm text-red-700" role="alert">{loadError ?? loadValidation?.error}</p> : null}
                {selectedDay.state === "PREPARING" && selectedDraft?.dirty && !loadError ? <p className="mt-3 text-sm font-medium text-amber-800">Unsaved load draft. Save the full replacement before opening this day.</p> : null}
                {selectedDay.state === "PREPARING" ? (
                  <div className="mt-4 flex flex-wrap items-center gap-3">
                    <Button disabled={!canSaveLoad} loading={busy && busyLabel.startsWith("Saving")} onClick={saveLoad}>Save opening load</Button>
                    <span className="text-xs text-slate-500">A quantity of zero omits that product from the replacement.</span>
                  </div>
                ) : null}
                {hasMoreProducts && selectedDay.state === "PREPARING" ? <Button className="mt-3" disabled={catalogLoading || busy || Boolean(uncertain)} onClick={() => void loadMoreCatalog("products")} size="sm" variant="secondary">Load more products</Button> : null}
              </section>

              <section aria-labelledby="visits-heading" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
                <h3 className="text-lg font-semibold text-slate-950" id="visits-heading">Customer visits</h3>
                <p className="mt-1 text-sm text-slate-600">Assign active customers in the order the driver should visit them. Visits are optional for opening.</p>
                {selectedDay.state === "PREPARING" ? (
                  <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                    <div className="space-y-1.5">
                      <label className="block text-sm font-medium text-slate-800" htmlFor="visit-customer">Active customer</label>
                      <select className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:bg-slate-100" disabled={catalogLoading || busy || Boolean(uncertain) || activeCustomers.every((customer) => existingCustomers.has(customer.id))} id="visit-customer" onChange={(event) => setCustomerId(event.target.value)} value={customerId}>
                        <option value="">Choose a customer</option>
                        {activeCustomers.filter((customer) => !existingCustomers.has(customer.id)).map((customer) => <option key={customer.id} value={customer.id}>{customer.name} — {customer.location}</option>)}
                      </select>
                    </div>
                    <Button disabled={!customerId || busy || Boolean(uncertain) || refreshBlocked.has(selectedDay.id)} loading={busy && busyLabel.startsWith("Assigning")} onClick={addVisit}>Assign visit</Button>
                  </div>
                ) : null}
                {selectedDay.visits.length ? (
                  <ol className="mt-4 space-y-2">
                    {selectedDay.visits.map((visit) => <li className="flex flex-wrap items-start gap-3 rounded-lg border border-slate-200 p-3" key={visit.id}><span aria-label={`Stop ${visit.position}`} className="flex size-7 shrink-0 items-center justify-center rounded-full bg-blue-50 text-sm font-bold text-blue-800">{visit.position}</span><span className="min-w-0 flex-1"><span className="block font-medium text-slate-900">{visit.customer.name}</span><span className="block text-sm text-slate-600">{visit.customer.location}</span>{selectedDay.state === "OPEN" && visit.invoice ? <GuardedLink aria-label={`Open invoice RB-${visit.invoice.number.padStart(6, "0")} for ${visit.customer.name}`} className="mt-2 inline-flex min-h-10 items-center rounded-lg px-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700" href={`/supervisor/invoices/${visit.invoice.id}`}>Invoice RB-{visit.invoice.number.padStart(6, "0")}</GuardedLink> : null}</span></li>)}
                  </ol>
                ) : <p className="mt-4 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">No customer visits assigned. The van day may still be opened.</p>}
                {hasMoreCustomers && selectedDay.state === "PREPARING" ? <Button className="mt-3" disabled={catalogLoading || busy} onClick={() => void loadMoreCatalog("customers")} size="sm" variant="secondary">Load more customers</Button> : null}
              </section>

              <section aria-labelledby="review-heading" className="rounded-2xl border border-blue-200 bg-blue-50 p-4 shadow-sm sm:p-6">
                <h3 className="text-lg font-semibold text-slate-950 focus:outline-none" id="review-heading" ref={reviewHeadingRef} tabIndex={-1}>Review and open</h3>
                <p className="mt-1 text-sm text-slate-700">Check the van, driver, date, opening quantities and visit order. Opening makes the load and visits read-only.</p>
                <div className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
                  <p><span className="font-semibold">Opening products:</span> {selectedDay.load.length}</p>
                  <p><span className="font-semibold">Opening units:</span> {selectedDay.load.reduce((sum, item) => sum + item.quantity, 0)}</p>
                  <p><span className="font-semibold">Customer stops:</span> {selectedDay.visits.length}</p>
                  <p><span className="font-semibold">Available stock:</span> {selectedDay.availableStock?.reduce((sum, item) => sum + item.quantity, 0) ?? "Refreshing"}</p>
                </div>
                {selectedDay.state === "PREPARING" ? (
                  <div className="mt-4 space-y-2">
                    {selectedDraft?.dirty ? <p className="text-sm font-medium text-amber-900">Save or clear the unsaved load draft before opening.</p> : null}
                    {selectedDay.load.length === 0 ? <p className="text-sm font-medium text-amber-900">A positive opening load is required before opening.</p> : null}
                    {selectedDay.load.length > 0 && !(drivers ?? []).some((driver) => driver.id === selectedDay.driver.id) ? <p className="text-sm font-medium text-amber-900">The assigned driver is no longer active.</p> : null}
                    {!showOpenConfirmation ? (
                      <Button disabled={!canOpen} onClick={() => setShowOpenConfirmation(true)}>Review and confirm opening</Button>
                    ) : (
                      <div className="rounded-xl border border-blue-300 bg-white p-4" role="group" aria-labelledby="open-confirm-heading">
                        <h4 className="font-semibold text-slate-950 focus:outline-none" id="open-confirm-heading" ref={confirmHeadingRef} tabIndex={-1}>Confirm opening {selectedDay.vanCode}?</h4>
                        <p className="mt-1 text-sm text-slate-700">The driver will be able to use this day. Load and visits become read-only.</p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <Button disabled={!canOpen} loading={busy && busyLabel.startsWith("Opening")} onClick={confirmOpen}>Confirm and open</Button>
                          <Button disabled={busy} onClick={() => setShowOpenConfirmation(false)} variant="secondary">Cancel</Button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : <Alert className="mt-4" variant="success" title="Read-only">This van day has been opened. Load and visit changes are disabled.</Alert>}
              </section>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
