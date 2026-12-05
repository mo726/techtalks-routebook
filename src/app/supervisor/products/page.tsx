import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { RouteBookShell } from "@/app/navigation-shell";
import { getCurrentStaffProfile } from "@/lib/auth/current-staff";
import { ProductsClient } from "./products-client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Products | RouteBook" };

type PageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function SupervisorProductsPage({ searchParams }: PageProps) {
  const profile = await getCurrentStaffProfile();
  if (!profile) redirect("/login");
  if (profile.role !== "SUPERVISOR") redirect("/");
  const { created } = await searchParams;

  return (
    <RouteBookShell role="SUPERVISOR" activePath="/supervisor/products">
      <ProductsClient created={created === "1"} />
    </RouteBookShell>
  );
}
