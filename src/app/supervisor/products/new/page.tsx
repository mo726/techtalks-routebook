import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { RouteBookShell } from "@/app/navigation-shell";
import { getCurrentStaffProfile } from "@/lib/auth/current-staff";
import { ProductForm } from "./product-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "New product | RouteBook" };

export default async function NewProductPage() {
  const profile = await getCurrentStaffProfile();
  if (!profile) redirect("/login");
  if (profile.role !== "SUPERVISOR") redirect("/");

  return (
    <RouteBookShell role="SUPERVISOR" activePath="/supervisor/products">
      <ProductForm actorId={profile.id} />
    </RouteBookShell>
  );
}
