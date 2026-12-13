import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { RouteBookShell } from "@/app/navigation-shell";
import { getCurrentStaffProfile } from "@/lib/auth/current-staff";
import { CustomerForm } from "./customer-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "New customer | RouteBook" };

export default async function NewCustomerPage() {
  const profile = await getCurrentStaffProfile();
  if (!profile) redirect("/login");
  if (profile.role !== "SUPERVISOR") redirect("/");

  return (
    <RouteBookShell role="SUPERVISOR" activePath="/supervisor/customers">
      <CustomerForm actorId={profile.id} />
    </RouteBookShell>
  );
}
