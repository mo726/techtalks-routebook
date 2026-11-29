import { redirect } from "next/navigation";

export default function LegacyVanLoadPage() {
  redirect("/supervisor/van-days");
}
