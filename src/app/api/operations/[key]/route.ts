import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireStaff } from "@/lib/auth/require-staff";
import { getPool } from "@/lib/db/pool";

export const runtime = "nodejs";

const noStore = {
  "Cache-Control": "private, no-store",
};

function errorResponse(status: number, code: string, message: string) {
  return NextResponse.json(
    {
      success: false,
      error: {
        code,
        message,
        retryable: status === 503,
      },
    },
    { status, headers: noStore },
  );
}

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ key: string }> },
) {
  const access = await requireStaff(["DRIVER", "SUPERVISOR"]);

  if (!access.ok) {
    return access.response;
  }

  const { key } = await context.params;

  if (!z.string().uuid().safeParse(key).success) {
    return errorResponse(
      422,
      "INVALID_REQUEST",
      "Operation key must be a valid UUID.",
    );
  }

  try {
    const result = await getPool().query<{
      http_status: number | null;
      response_body: unknown;
    }>(
      `SELECT http_status, response_body
         FROM routebook.operations
        WHERE actor_id = $1
          AND request_key = $2
        LIMIT 1`,
      [access.profile.id, key],
    );

    const operation = result.rows[0];

    if (!operation) {
      return errorResponse(
        404,
        "OPERATION_NOT_FOUND",
        "Operation receipt was not found.",
      );
    }

    if (operation.http_status === null || operation.response_body === null) {
      return errorResponse(
        409,
        "OPERATION_NOT_FINALIZED",
        "Operation receipt is not finalized.",
      );
    }

    return NextResponse.json(operation.response_body, {
      status: operation.http_status,
      headers: noStore,
    });
  } catch {
    return errorResponse(
      500,
      "INTERNAL_ERROR",
      "The operation receipt could not be retrieved.",
    );
  }
}
