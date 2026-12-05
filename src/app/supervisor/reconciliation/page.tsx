import { redirect } from "next/navigation";

import { RouteBookShell } from "@/app/navigation-shell";
import { getCurrentStaffProfile } from "@/lib/auth/current-staff";
import { SupervisorReconciliationClient } from "./reconciliation-client";

export const dynamic = "force-dynamic";

export default async function SupervisorReconciliationPage({
  searchParams,
}: {
  searchParams: Promise<{ vanDayId?: string | string[] }>;
}) {
  const profile = await getCurrentStaffProfile();
  if (!profile || !profile.active) redirect("/login");
  if (profile.role !== "SUPERVISOR") redirect("/");

  const params = await searchParams;
  const selected = Array.isArray(params.vanDayId)
    ? params.vanDayId[0]
    : params.vanDayId;

  return (
    <RouteBookShell role="SUPERVISOR" activePath="/supervisor/reconciliation">
      <SupervisorReconciliationClient
        initialVanDayId={selected ?? ""}
        key={profile.id}
        supervisorId={profile.id}
      />
    </RouteBookShell>
  );
}
