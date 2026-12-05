import { redirect } from "next/navigation";

import { RouteBookShell } from "@/app/navigation-shell";
import { getCurrentStaffProfile } from "@/lib/auth/current-staff";
import { SupervisorInvoiceClient } from "./invoice-client";

export const dynamic = "force-dynamic";

export default async function SupervisorInvoicePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const profile = await getCurrentStaffProfile();
  if (!profile || !profile.active) redirect("/login");
  if (profile.role !== "SUPERVISOR") redirect("/");

  const { id } = await params;

  return (
    <RouteBookShell role="SUPERVISOR" activePath="/supervisor/van-days">
      <SupervisorInvoiceClient key={`${profile.id}:${id}`} invoiceId={id} supervisorId={profile.id} />
    </RouteBookShell>
  );
}
