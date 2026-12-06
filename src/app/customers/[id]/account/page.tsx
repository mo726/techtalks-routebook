import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { RouteBookShell } from "@/app/navigation-shell";
import { CustomerAccountClient } from "@/app/customers/[id]/account/customer-account-client";
import { getCurrentStaffProfile } from "@/lib/auth/current-staff";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Customer account | RouteBook" };

type PageProps = {
  params: Promise<{ id: string }>;
};

export default async function CustomerAccountPage({ params }: PageProps) {
  const profile = await getCurrentStaffProfile();
  if (!profile) redirect("/login");

  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    notFound();
  }

  return (
    <RouteBookShell
      activePath={profile.role === "SUPERVISOR" ? "/supervisor/customers" : "/driver/visits"}
      role={profile.role}
    >
      <CustomerAccountClient customerId={id} role={profile.role} />
    </RouteBookShell>
  );
}
