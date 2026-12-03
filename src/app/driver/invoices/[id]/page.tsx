import { redirect } from "next/navigation";

import { getCurrentStaffProfile } from "@/lib/auth/current-staff";
import { RouteBookShell } from "@/app/navigation-shell";

import { DriverInvoiceClient } from "./invoice-client";

export const dynamic = "force-dynamic";

export default async function DriverInvoicePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const profile = await getCurrentStaffProfile();

  if (!profile) {
    redirect("/login");
  }

  if (profile.role !== "DRIVER") {
    redirect("/");
  }

  const { id } = await params;

  return (
    <RouteBookShell role="DRIVER" activePath="/driver/visits">
      <DriverInvoiceClient invoiceId={id} />
    </RouteBookShell>
  );
}
