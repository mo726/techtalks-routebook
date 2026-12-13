import { redirect } from "next/navigation";
import { RouteBookShell } from "@/app/navigation-shell";
import { getCurrentStaffProfile } from "@/lib/auth/current-staff";
import { todayInBeirut } from "@/lib/business-date";
import { SupervisorVanDaysClient } from "./van-days-client";

export const dynamic = "force-dynamic";

export default async function SupervisorVanDaysPage() {
  const profile = await getCurrentStaffProfile();
  if (!profile) redirect("/login");
  if (profile.role !== "SUPERVISOR") redirect("/");

  return (
    <RouteBookShell role="SUPERVISOR" activePath="/supervisor/van-days">
      <SupervisorVanDaysClient actorId={profile.id} today={todayInBeirut()} />
    </RouteBookShell>
  );
}
