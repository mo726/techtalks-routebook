import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { RouteBookShell } from "@/app/navigation-shell";
import { getCurrentStaffProfile } from "@/lib/auth/current-staff";
import { OpeningBalanceForm } from "./opening-balance-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Opening balance | RouteBook" };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type PageProps = {
  params: Promise<{ id: string }>;
};

export default async function OpeningBalancePage({ params }: PageProps) {
  const profile = await getCurrentStaffProfile();
  if (!profile) redirect("/login");
  // Recording opening debt is supervisor-only; the API also rejects drivers with 403.
  if (profile.role !== "SUPERVISOR") redirect("/");

  const { id } = await params;
  if (!UUID_PATTERN.test(id)) notFound();

  return (
    <RouteBookShell role="SUPERVISOR" activePath="/supervisor/customers">
      <OpeningBalanceForm actorId={profile.id} customerId={id.toLowerCase()} />
    </RouteBookShell>
  );
}
