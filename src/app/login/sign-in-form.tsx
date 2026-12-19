"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Input } from "@/components/ui";

const SESSION_CHECK_TIMEOUT_MS = 5_000;

const signInErrorMessages: Record<string, string> = {
  INVALID_CREDENTIALS: "Email or password is incorrect.",
  INVALID_CREDENTIALS_FORMAT: "Enter a valid email address and your password.",
  STAFF_ACCESS_DENIED: "This account does not have active RouteBook staff access.",
  AUTH_SERVICE_UNAVAILABLE:
    "The sign-in service is temporarily unavailable. Please try again.",
  INVALID_CSRF_TOKEN: "Your secure sign-in session expired. Please try again.",
  INVALID_ORIGIN: "Sign-in must be submitted from the RouteBook site.",
};

async function readErrorCode(response: Response): Promise<string | null> {
  try {
    const payload = (await response.json()) as { error?: { code?: unknown } };
    return typeof payload.error?.code === "string" ? payload.error.code : null;
  } catch {
    return null;
  }
}

type SignInFormProps = {
  notice?: "signed-out" | "session-expired" | null;
};

export function SignInForm({ notice = null }: SignInFormProps) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isCheckingSession, setIsCheckingSession] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(0);

  useEffect(() => {
    // The submit button is disabled while signing in, which drops keyboard
    // focus. After a failure, put focus in the (cleared) password field.
    if (failedAttempts > 0) document.getElementById("password")?.focus();
  }, [failedAttempts]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeoutId = window.setTimeout(
      () => controller.abort(),
      SESSION_CHECK_TIMEOUT_MS,
    );

    async function redirectExistingSession() {
      try {
        const existingSession = await fetch("/api/me", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (existingSession.ok) {
          router.replace("/");
        }
      } catch {
        // The form stays usable if the session check cannot complete.
      } finally {
        window.clearTimeout(timeoutId);
        if (active) setIsCheckingSession(false);
      }
    }

    void redirectExistingSession();
    return () => {
      active = false;
      window.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [router]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;
    setErrorMessage(null);
    setIsSubmitting(true);
    let signedIn = false;
    try {
      const csrfResponse = await fetch("/api/csrf", { cache: "no-store" });
      const csrfPayload = (await csrfResponse
        .json()
        .catch(() => ({}))) as { token?: unknown };
      if (!csrfResponse.ok || typeof csrfPayload.token !== "string") {
        setErrorMessage("Unable to prepare secure sign-in. Please try again.");
        return;
      }

      const response = await fetch("/api/auth/sign-in", {
        method: "POST",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfPayload.token,
        },
        body: JSON.stringify({ email: email.trim(), password }),
      });

      if (!response.ok) {
        const code = await readErrorCode(response);
        setErrorMessage(
          (code && signInErrorMessages[code]) ??
            "Sign-in failed. Please try again.",
        );
        setPassword("");
        return;
      }

      signedIn = true;
      router.replace("/");
      router.refresh();
    } catch {
      setErrorMessage("Unable to reach RouteBook. Please try again.");
    } finally {
      // Keep the button disabled while navigating away after a successful sign-in.
      if (!signedIn) {
        setIsSubmitting(false);
        setFailedAttempts((count) => count + 1);
      }
    }
  }

  return (
    <form className="mt-7 space-y-5" onSubmit={handleSubmit}>
      {isCheckingSession ? (
        <p className="text-sm text-slate-600" role="status">
          Checking for an active session...
        </p>
      ) : null}
      {notice === "signed-out" && !errorMessage ? (
        <Alert variant="success">You have been signed out.</Alert>
      ) : null}
      {notice === "session-expired" && !errorMessage ? (
        <Alert variant="warning">Your session has ended. Sign in again to continue.</Alert>
      ) : null}
      <Input
        autoComplete="username"
        id="email"
        label="Email"
        maxLength={254}
        name="email"
        onChange={(event) => setEmail(event.target.value)}
        required
        type="email"
        value={email}
      />
      <div className="space-y-2">
        <Input
          autoComplete="current-password"
          id="password"
          label="Password"
          maxLength={256}
          name="password"
          onChange={(event) => setPassword(event.target.value)}
          required
          type={showPassword ? "text" : "password"}
          value={password}
        />
        <label className="inline-flex min-h-7 cursor-pointer items-center gap-2 py-1 text-sm text-slate-600">
          <input
            checked={showPassword}
            className="size-4 rounded border-slate-300 accent-blue-700"
            onChange={(event) => setShowPassword(event.target.checked)}
            type="checkbox"
          />
          Show password
        </label>
      </div>
      {errorMessage ? <Alert variant="error">{errorMessage}</Alert> : null}
      <Button
        className="w-full"
        loading={isSubmitting}
        type="submit"
      >
        {isSubmitting ? "Signing in..." : "Sign in"}
      </Button>
    </form>
  );
}
