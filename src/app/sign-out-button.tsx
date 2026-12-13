"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { useUnsavedNavigation } from "@/components/unsaved-changes";

export function SignOutButton() {
  const router = useRouter();
  const requestLeave = useUnsavedNavigation();
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // The button was disabled while signing out; give keyboard focus back.
    if (errorMessage) containerRef.current?.querySelector("button")?.focus();
  }, [errorMessage]);

  async function signOut() {
    if (isSigningOut) return;
    setIsSigningOut(true);
    setErrorMessage(null);

    try {
      const csrfResponse = await fetch("/api/csrf", { cache: "no-store" });
      const csrfPayload = (await csrfResponse
        .json()
        .catch(() => ({}))) as { token?: unknown };
      if (!csrfResponse.ok || typeof csrfPayload.token !== "string") {
        throw new Error("Unable to prepare secure sign-out.");
      }

      const response = await fetch("/api/auth/sign-out", {
        method: "POST",
        cache: "no-store",
        headers: { "X-CSRF-Token": csrfPayload.token },
      });

      if (response.status === 401) {
        // The session already ended elsewhere; treat it as signed out.
        router.replace("/login?notice=session-expired");
        router.refresh();
        return;
      }
      if (!response.ok) {
        throw new Error("Sign-out failed.");
      }

      // Replace history and refresh so cached pages for this user are not reused.
      router.replace("/login?notice=signed-out");
      router.refresh();
    } catch {
      setErrorMessage("Sign-out failed. Please try again.");
      setIsSigningOut(false);
    }
  }

  function handleSignOut(event: React.MouseEvent<HTMLButtonElement>) {
    if (requestLeave(() => { void signOut(); }, event.currentTarget)) return;
    void signOut();
  }

  return (
    <div className="flex items-center gap-3" ref={containerRef}>
      {errorMessage ? (
        <span aria-live="polite" className="text-xs text-red-700" role="alert">
          {errorMessage}
        </span>
      ) : null}
      <Button loading={isSigningOut} onClick={handleSignOut} size="sm" variant="secondary">
        {isSigningOut ? "Signing out..." : "Sign out"}
      </Button>
    </div>
  );
}
