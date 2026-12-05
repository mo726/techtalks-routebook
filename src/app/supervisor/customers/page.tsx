import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { RouteBookShell } from "@/app/navigation-shell";
import { getCurrentStaffProfile } from "@/lib/auth/current-staff";
import { CustomersClient } from "./customers-client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Customers | RouteBook" };

type PageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function SupervisorCustomersPage({ searchParams }: PageProps) {
  const profile = await getCurrentStaffProfile();
  if (!profile) redirect("/login");
  if (profile.role !== "SUPERVISOR") redirect("/");
  const { created } = await searchParams;

  return (
    <RouteBookShell role="SUPERVISOR" activePath="/supervisor/customers">
      <CustomersClient created={created === "1"} />
    </RouteBookShell>
  );
}
