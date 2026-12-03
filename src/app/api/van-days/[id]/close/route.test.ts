// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

import { requireStaff } from "@/lib/auth/require-staff";
import {
  InvalidOperationRequestError,
  OperationKeyReuseError,
  RetryableTransactionError,
} from "@/lib/db/van-day-transaction";
import {
  ClosingError,
  closeVanDay,
} from "@/lib/reconciliation/postgres-reconciliation";
import { validateCsrfRequest } from "@/lib/security/csrf-request";
import { POST } from "./route";

vi.mock("@/lib/auth/require-staff", () => ({ requireStaff: vi.fn() }));
vi.mock("@/lib/security/csrf-request", () => ({ validateCsrfRequest: vi.fn(() => null) }));
vi.mock("@/lib/reconciliation/postgres-reconciliation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/reconciliation/postgres-reconciliation")>();
  return { ...actual, closeVanDay: vi.fn() };
});

const dayId = "33333333-3333-4333-8333-333333333333";
const productId = "55555555-5555-4555-8555-555555555555";
const requestKey = "77777777-7777-4777-8777-777777777777";
const actorId = "11111111-1111-4111-8111-111111111111";
const body = {
  expectedRevision: 3,
  countedCashCents: "1500",
  counts: [{ productId, countedQuantity: 85 }],
};
const successBody = {
  success: true as const,
  data: {
    vanDay: {
      id: dayId,
      vanCode: "VAN-01",
      businessDate: "2026-11-22",
      state: "CLOSED" as const,
      revision: 4,
    },
    cash: { expectedCents: "1500", countedCents: "1500", differenceCents: "0" },
    products: [
      { productId, countedQuantity: 85, expectedQuantity: 85, differenceQuantity: 0 },
    ],
  },
};

function request({
  id = dayId,
  key = requestKey,
  payload = body,
}: { id?: string; key?: string | null; payload?: unknown } = {}) {
  const headers = new Headers({
    origin: "https://routebook.test",
    "content-type": "application/json",
  });
  if (key !== null) headers.set("idempotency-key", key);
  return new NextRequest(`https://routebook.test/api/van-days/${id}/close`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
}

function context(id = dayId) {
  return { params: Promise.resolve({ id }) };
}

describe("POST /api/van-days/{id}/close", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetAllMocks();
    consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(validateCsrfRequest).mockReturnValue(null);
    vi.mocked(requireStaff).mockResolvedValue({
      ok: true,
      profile: {
        id: actorId,
        displayName: "Supervisor A",
        role: "SUPERVISOR",
        active: true,
      },
    });
    vi.mocked(closeVanDay).mockResolvedValue({ status: 201, body: successBody, replayed: false });
  });

  afterEach(() => consoleError.mockRestore());

  it("closes the day and returns the signed differences", async () => {
    const response = await POST(request(), context());

    expect(response.status).toBe(201);
    expect(response.headers.get("Idempotency-Replayed")).toBe("false");
    await expect(response.json()).resolves.toEqual(successBody);
    expect(closeVanDay).toHaveBeenCalledWith(actorId, {
      ...body,
      countedCashCents: 1500n,
      vanDayId: dayId,
      idempotencyKey: requestKey,
    });
  });

  it("rejects drivers and CSRF failures before writing", async () => {
    vi.mocked(requireStaff).mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: { code: "ROLE_FORBIDDEN" } }, { status: 403 }),
    });
    expect((await POST(request(), context())).status).toBe(403);

    vi.mocked(requireStaff).mockResolvedValue({
      ok: true,
      profile: {
        id: actorId,
        displayName: "Supervisor A",
        role: "SUPERVISOR",
        active: true,
      },
    });
    vi.mocked(validateCsrfRequest).mockReturnValue(
      NextResponse.json({ error: { code: "INVALID_CSRF_TOKEN" } }, { status: 403 }),
    );
    expect((await POST(request(), context())).status).toBe(403);
    expect(closeVanDay).not.toHaveBeenCalled();
  });

  it.each([
    [{ id: "invalid" }, "INVALID_REQUEST"],
    [{ key: null }, "INVALID_IDEMPOTENCY_KEY"],
    [{ payload: { ...body, expectedRevision: 0 } }, "INVALID_VERSION"],
    [{ payload: { ...body, countedCashCents: "-1" } }, "INVALID_AMOUNT"],
    [{ payload: { ...body, counts: [] } }, "INCOMPLETE_COUNTS"],
    [{ payload: { ...body, counts: undefined } }, "INCOMPLETE_COUNTS"],
    [{ payload: { ...body, unknown: true } }, "INVALID_REQUEST"],
  ] as const)("rejects invalid input before writing (%j)", async (options, code) => {
    const response = await POST(
      request(options as never),
      context((options as { id?: string }).id),
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code },
    });
    expect(closeVanDay).not.toHaveBeenCalled();
  });

  it.each([
    [new ClosingError("DAY_CLOSED"), 409, "DAY_CLOSED"],
    [new ClosingError("STALE_REVISION"), 409, "STALE_REVISION"],
    [new ClosingError("INCOMPLETE_COUNTS"), 422, "INCOMPLETE_COUNTS"],
    [new OperationKeyReuseError(), 409, "KEY_REUSED"],
    [new RetryableTransactionError(), 503, "TRANSACTION_RETRYABLE"],
    [new InvalidOperationRequestError(), 400, "INVALID_OPERATION_REQUEST"],
  ] as const)("maps %s to the documented response", async (error, status, code) => {
    vi.mocked(closeVanDay).mockRejectedValue(error);

    const response = await POST(request(), context());

    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code, retryable: status === 503 },
    });
  });

  it("replays the stored receipt with a header", async () => {
    vi.mocked(closeVanDay).mockResolvedValue({ status: 201, body: successBody, replayed: true });

    const response = await POST(request(), context());

    expect(response.status).toBe(201);
    expect(response.headers.get("Idempotency-Replayed")).toBe("true");
    await expect(response.json()).resolves.toEqual(successBody);
  });
});
