export function isMissingAuthSession(
  error: { name?: string; status?: number; code?: string } | null | undefined,
): boolean {
  return (
    error?.name === "AuthSessionMissingError" ||
    error?.status === 401 ||
    error?.code === "bad_jwt" ||
    error?.code === "session_expired" ||
    error?.code === "session_not_found" ||
    error?.code === "refresh_token_not_found" ||
    error?.code === "refresh_token_already_used"
  );
}
