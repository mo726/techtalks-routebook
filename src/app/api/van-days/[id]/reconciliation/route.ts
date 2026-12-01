import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";
import { z } from "zod";

import { reconciliationPreviewResponseSchema } from "@/lib/api/contracts/reconciliation";
import { requireStaff } from "@/lib/auth/require-staff";
import {
  ClosingError,
  getReconciliation,
  serializeReconciliationPreview,
} from "@/lib/reconciliation/postgres-reconciliation";

export const runtime = "nodejs";

const headers = { "Cache-Control": "private, no-store" };

function previewError(status: number, code: string, message: string) {
  return NextResponse.json(
    { success: false, error: { code, message, retryable: status === 503 } },
    { status, headers },
  );
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const access = await requireStaff(["SUPERVISOR"]);
    if (!access.ok) {
      return access.response;
    }

    const parsedId = z.uuid().safeParse((await params).id);
    if (!parsedId.success) {
      return previewError(422, "INVALID_REQUEST", "Van day ID must be a valid UUID.");
    }

    const snapshot = await getReconciliation({ vanDayId: parsedId.data.toLowerCase() });
    const body = reconciliationPreviewResponseSchema.parse(
      serializeReconciliationPreview(snapshot),
    );

    return NextResponse.json(body, { headers });
  } catch (error) {
    if (error instanceof ClosingError) {
      return previewError(error.status, error.code, error.message);
    }

    const requestId = randomUUID();
    console.error("Reconciliation preview failed", { requestId });
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "INTERNAL_ERROR",
          message: "The reconciliation preview could not be loaded.",
          retryable: false,
          requestId,
        },
      },
      { status: 500, headers },
    );
  }
}
