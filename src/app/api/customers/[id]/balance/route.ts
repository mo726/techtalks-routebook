import type { NextRequest } from "next/server";
import { z } from "zod";

import { customerBalanceSchema } from "@/lib/api/contracts/customer-account";
import { apiSuccess, requireStaffForApi, transactionFailure, zodFailure } from "@/lib/api/route-utils";
import { STAFF_ROLES } from "@/lib/auth/authorization";
import { getCustomerBalance } from "@/lib/db/customer-account";

export const runtime = "nodejs";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const access = await requireStaffForApi(STAFF_ROLES);
    if (!access.ok) return access.response;

    const params = z.object({ id: z.uuid() }).safeParse(await context.params);
    if (!params.success) return zodFailure(params.error);

    const balance = await getCustomerBalance(params.data.id, access.profile);
    return apiSuccess(customerBalanceSchema.parse(balance));
  } catch (error) {
    return transactionFailure(error);
  }
}
