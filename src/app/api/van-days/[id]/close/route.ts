import { randomUUID } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { closeDayResponseSchema } from "@/lib/api/contracts/reconciliation";
import { requireStaff } from "@/lib/auth/require-staff";
import {
  InvalidOperationRequestError,
  isOperationRequestKey,
  OperationKeyReuseError,
  RetryableTransactionError,
  VanDayNotFoundError,
} from "@/lib/db/van-day-transaction";
import { closeDayInputSchema } from "@/lib/money";
import {
  ClosingError,
  closeVanDay,
} from "@/lib/reconciliation/postgres-reconciliation";
import { validateCsrfRequest } from "@/lib/security/csrf-request";

export const runtime = "nodejs";

const headers = { "Cache-Control": "private, no-store" };

function closeError(status: number, code: string, message: string) {
  return NextResponse.json(
    { success: false, error: { code, message, retryable: status === 503 } },
    { status, headers },
  );
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const access = await requireStaff(["SUPERVISOR"]);
    if (!access.ok) {
      return access.response;
    }

    const csrfResponse = validateCsrfRequest(request, access.profile.id);
    if (csrfResponse) {
      return csrfResponse;
    }

    const parsedId = z.uuid().safeParse((await params).id);
    if (!parsedId.success) {
      return closeError(422, "INVALID_REQUEST", "Van day ID must be a valid UUID.");
    }

    const idempotencyKey = request.headers.get("idempotency-key");
    if (!isOperationRequestKey(idempotencyKey)) {
      return closeError(422, "INVALID_IDEMPOTENCY_KEY", "Idempotency-Key must be a valid UUID.");
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return closeError(400, "INVALID_REQUEST_BODY", "Send a valid JSON request body.");
    }

    const parsed = closeDayInputSchema.safeParse(body);
    if (!parsed.success) {
      const [issue] = parsed.error.issues;
      if (issue?.path[0] === "expectedRevision") {
        return closeError(422, "INVALID_VERSION", "Expected revision must be a positive integer.");
      }
      if (issue?.path[0] === "countedCashCents") {
        return closeError(422, "INVALID_AMOUNT", "Counted cash must be a non-negative decimal string.");
      }
      if (issue?.path[0] === "counts") {
        return closeError(422, "INCOMPLETE_COUNTS", "Send one non-negative count for every loaded product.");
      }
      return closeError(422, "INVALID_REQUEST", "Send only expected revision, counted cash, and product counts.");
    }

    const result = await closeVanDay(access.profile.id, {
      ...parsed.data,
      vanDayId: parsedId.data.toLowerCase(),
      idempotencyKey,
    });
    closeDayResponseSchema.parse(result.body);

    return NextResponse.json(result.body, {
      status: result.status,
      headers: { ...headers, "Idempotency-Replayed": String(result.replayed) },
    });
  } catch (error) {
    if (
      error instanceof ClosingError ||
      error instanceof InvalidOperationRequestError ||
      error instanceof OperationKeyReuseError ||
      error instanceof RetryableTransactionError
    ) {
      return closeError(error.status, error.code, error.message);
    }
    if (error instanceof VanDayNotFoundError) {
      return closeError(404, "NOT_FOUND", "The van day was not found.");
    }

    const requestId = randomUUID();
    console.error("Van day close failed", { requestId });
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "INTERNAL_ERROR",
          message: "The van day could not be closed.",
          retryable: false,
          requestId,
        },
      },
      { status: 500, headers },
    );
  }
}
