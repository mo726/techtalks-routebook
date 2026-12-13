"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { Button } from "@/components/ui/button";

type Registration = { dirty: boolean; blocked: boolean };
type NavigationAttempt = { action: () => void; trigger: HTMLElement; blocked: boolean };
type FocusReturn = { trigger: HTMLElement; automatic: boolean };
type GuardContextValue = {
  register: (key: string, value: Registration | null) => void;
  requestLeave: (action: () => void, trigger: HTMLElement | null) => boolean;
};

const GuardContext = createContext<GuardContextValue | null>(null);
const noopRequestLeave: GuardContextValue["requestLeave"] = () => false;

function canReceiveFocus(element: HTMLElement | null): element is HTMLElement {
  if (!element?.isConnected || element.matches(":disabled") || element.getAttribute("aria-disabled") === "true") return false;
  for (let current: HTMLElement | null = element; current; current = current.parentElement) {
    if (current.hidden || current.hasAttribute("inert")) return false;
    const style = window.getComputedStyle(current);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
  }
  return true;
}

function focusElement(element: HTMLElement | null): boolean {
  if (!canReceiveFocus(element)) return false;
  element.focus();
  return document.activeElement === element;
}

export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const registrations = useRef(new Map<string, Registration>());
  const [guardStatus, setGuardStatus] = useState({ dirty: false, blocked: false });
  const [attempt, setAttempt] = useState<NavigationAttempt | null>(null);
  const attemptRef = useRef<NavigationAttempt | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstActionRef = useRef<HTMLButtonElement>(null);
  const lastActionRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<FocusReturn | null>(null);

  const register = useCallback((key: string, value: Registration | null) => {
    if (value) registrations.current.set(key, value);
    else registrations.current.delete(key);
    const next = {
      dirty: [...registrations.current.values()].some((registration) => registration.dirty),
      blocked: [...registrations.current.values()].some((registration) => registration.blocked),
    };
    setGuardStatus((current) => current.dirty === next.dirty && current.blocked === next.blocked ? current : next);
    const currentAttempt = attemptRef.current;
    if (!currentAttempt) return;
    if (!next.dirty && !next.blocked) {
      if (returnFocusRef.current) returnFocusRef.current.automatic = true;
      attemptRef.current = null;
      setAttempt(null);
    } else if (currentAttempt.blocked !== next.blocked) {
      const updatedAttempt = { ...currentAttempt, blocked: next.blocked };
      attemptRef.current = updatedAttempt;
      setAttempt(updatedAttempt);
    }
  }, []);

  const requestLeave = useCallback((action: () => void, trigger: HTMLElement | null) => {
    const active = [...registrations.current.values()];
    const blocked = active.some((registration) => registration.blocked);
    if (!blocked && !active.some((registration) => registration.dirty)) return false;
    if (!trigger) return true;
    returnFocusRef.current = { trigger, automatic: false };
    const nextAttempt = { action, trigger, blocked };
    attemptRef.current = nextAttempt;
    setAttempt(nextAttempt);
    return true;
  }, []);

  const contextValue = useMemo(() => ({ register, requestLeave }), [register, requestLeave]);

  useEffect(() => {
    if (!guardStatus.dirty && !guardStatus.blocked) return;
    function preventUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", preventUnload);
    return () => window.removeEventListener("beforeunload", preventUnload);
  }, [guardStatus]);

  useEffect(() => {
    if (attempt) headingRef.current?.focus();
    else {
      const focusReturn = returnFocusRef.current;
      returnFocusRef.current = null;
      if (!focusReturn) return;

      const activeElement = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
      if (
        focusReturn.automatic &&
        activeElement !== document.body &&
        activeElement !== document.documentElement &&
        canReceiveFocus(activeElement)
      ) return;

      if (focusElement(focusReturn.trigger)) return;
      focusElement(document.getElementById("main-content"));
    }
  }, [attempt]);

  function dismissAttempt() {
    if (!attempt) return;
    returnFocusRef.current = { trigger: attempt.trigger, automatic: false };
    attemptRef.current = null;
    setAttempt(null);
  }

  function leaveAfterDiscard() {
    if (!attempt || attempt.blocked) return;
    const { action } = attempt;
    returnFocusRef.current = null;
    attemptRef.current = null;
    setAttempt(null);
    action();
  }

  function trapDialogFocus(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      dismissAttempt();
      return;
    }
    if (event.key !== "Tab") return;
    const first = firstActionRef.current;
    const last = lastActionRef.current;
    if (!first || !last) return;
    if (event.shiftKey && (document.activeElement === first || document.activeElement === headingRef.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <GuardContext.Provider value={contextValue}>
      {children}
      {attempt ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/40 p-4" onKeyDown={trapDialogFocus}>
          <section
            aria-describedby="unsaved-changes-description"
            aria-labelledby="unsaved-changes-heading"
            aria-modal="true"
            className="my-auto w-full max-w-lg min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl sm:p-6"
            role="alertdialog"
          >
            <h2 className="text-lg font-semibold text-slate-950 focus:outline-none" id="unsaved-changes-heading" ref={headingRef} tabIndex={-1}>
              {attempt.blocked ? "Pending change" : "Unsaved changes"}
            </h2>
            <p className="mt-2 text-sm leading-6 text-slate-700" id="unsaved-changes-description">
              {attempt.blocked
                ? "A submitted operation is still pending. Resolve it on this page first; discarding unsaved changes cannot cancel a submitted request."
                : "There are unsaved changes on this page. Continue editing, or discard those changes and leave."}
            </p>
            <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
              <Button onClick={dismissAttempt} ref={firstActionRef} variant="secondary">
                {attempt.blocked ? "Stay on this page" : "Continue editing"}
              </Button>
              {!attempt.blocked ? (
                <Button onClick={leaveAfterDiscard} ref={lastActionRef} variant="danger">Discard changes and leave</Button>
              ) : null}
            </div>
          </section>
        </div>
      ) : null}
    </GuardContext.Provider>
  );
}

export function useUnsavedChanges(key: string, dirty: boolean, blocked = false) {
  const context = useContext(GuardContext);
  useLayoutEffect(() => {
    context?.register(key, { dirty, blocked });
  }, [blocked, context, dirty, key]);
  useLayoutEffect(() => () => context?.register(key, null), [context, key]);
}

export function useUnsavedNavigation() {
  return useContext(GuardContext)?.requestLeave ?? noopRequestLeave;
}

type GuardedLinkProps = Omit<ComponentProps<typeof Link>, "href" | "onNavigate" | "ref"> & {
  href: string;
  onNavigate?: ComponentProps<typeof Link>["onNavigate"];
};

export function GuardedLink({ href, onNavigate, ...props }: GuardedLinkProps) {
  const router = useRouter();
  const requestLeave = useUnsavedNavigation();
  const linkRef = useRef<HTMLAnchorElement>(null);

  return (
    <Link
      {...props}
      href={href}
      onNavigate={(event) => {
        const navigate = () => {
          let cancelled = false;
          onNavigate?.({ preventDefault: () => { cancelled = true; } } as Parameters<NonNullable<typeof onNavigate>>[0]);
          if (!cancelled) router.push(href);
        };
        if (requestLeave(navigate, linkRef.current)) {
          event.preventDefault();
          return;
        }
        onNavigate?.(event);
      }}
      ref={linkRef}
    />
  );
}
