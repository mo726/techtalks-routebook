import type { NextRequest } from "next/server";
import { z } from "zod";

import { customerAccountSchema } from "@/lib/api/contracts/customer-account";
import { apiSuccess, requireStaffForApi, transactionFailure, zodFailure } from "@/lib/api/route-utils";
import { STAFF_ROLES } from "@/lib/auth/authorization";
import { getCustomerAccount } from "@/lib/db/customer-account";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const access = await requireStaffForApi(STAFF_ROLES);
    if (!access.ok) return access.response;

    const params = z.object({ id: z.uuid() }).safeParse(await context.params);
    if (!params.success) return zodFailure(params.error);

    const customerId = params.data.id.toLowerCase();
    const account = await getCustomerAccount(customerId, access.profile, request.nextUrl.searchParams);
    return apiSuccess(customerAccountSchema.parse(account));
  } catch (error) {
    return transactionFailure(error);
  }
}
