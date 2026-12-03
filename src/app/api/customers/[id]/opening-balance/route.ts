import type { NextRequest } from "next/server";
import { z } from "zod";

import { openingBalanceResponseSchema, verifyOpeningBalanceSchema } from "@/lib/api/contracts/opening-balance";
import {
  apiFailure,
  apiSuccess,
  idempotencyKeyForApi,
  readJsonBody,
  recheckSupervisor,
  requireStaffForApi,
  transactionFailure,
  validateCsrfForApi,
  zodFailure,
} from "@/lib/api/route-utils";
import { OperationResourceNotFoundError, runOperationTransaction } from "@/lib/db/operation-transaction";

export const runtime = "nodejs";

const paramsSchema = z.object({ id: z.uuid() });

class OpeningBalanceLockedError extends Error {}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const access = await requireStaffForApi(["SUPERVISOR"]);
    if (!access.ok) return access.response;

    const actorId = access.profile.id;
    const csrfError = await validateCsrfForApi(request, actorId);
    if (csrfError) return csrfError;

    const key = idempotencyKeyForApi(request);
    if (typeof key !== "string") return key;

    const params = paramsSchema.safeParse(await context.params);
    if (!params.success) return zodFailure(params.error);

    const body = await readJsonBody(request);
    if (!body.ok) return body.response;
    const parsed = verifyOpeningBalanceSchema.safeParse(body.value);
    if (!parsed.success) return zodFailure(parsed.error);

    const customerId = params.data.id.toLowerCase();
    const { amountCents, sourceReference } = parsed.data;
    const operation = await runOperationTransaction({
      actorId,
      requestKey: key,
      methodRoute: "POST /api/customers/{id}/opening-balance",
      resourceId: customerId,
      requestBody: {
        amountCents: amountCents.toString(),
        sourceReference,
        verified: true,
      },
      authorize: ({ client }) => recheckSupervisor(client, actorId),
      execute: async ({ client }) => {
        const { rows: [customer] } = await client.query<{ verified: boolean }>(
          `SELECT opening_balance_verified_at IS NOT NULL AS verified
             FROM routebook.customers
            WHERE id = $1
            FOR NO KEY UPDATE`,
          [customerId],
        );
        if (!customer) throw new OperationResourceNotFoundError();
        if (customer.verified) throw new OpeningBalanceLockedError();

        // A separate statement sees invoices committed by a sale that held the customer lock.
        const { rowCount } = await client.query(
          `SELECT 1
             FROM routebook.visits AS visit
             JOIN routebook.invoices AS invoice ON invoice.visit_id = visit.id
            WHERE visit.customer_id = $1
            LIMIT 1`,
          [customerId],
        );
        if (rowCount) throw new OpeningBalanceLockedError();

        const { rows: [verification] } = await client.query(
          `UPDATE routebook.customers
              SET opening_balance_cents = $2,
                  opening_balance_source = $3,
                  opening_balance_verified_by = $4,
                  opening_balance_verified_at = statement_timestamp()
            WHERE id = $1
            RETURNING opening_balance_cents::text AS "amountCents",
                      opening_balance_source AS "sourceReference",
                      opening_balance_verified_by AS "verifiedBy",
                      to_char(opening_balance_verified_at AT TIME ZONE 'UTC',
                        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "verifiedAt"`,
          [customerId, amountCents, sourceReference, actorId],
        );
        const response = openingBalanceResponseSchema.parse({ success: true, data: verification });
        return { status: 201, body: response };
      },
    });

    return apiSuccess(operation.body.data, operation.status);
  } catch (error) {
    if (error instanceof OpeningBalanceLockedError) {
      return apiFailure(409, "OPENING_BALANCE_LOCKED", "Opening debt is already verified or the customer has an invoice.");
    }
    return transactionFailure(error);
  }
}
