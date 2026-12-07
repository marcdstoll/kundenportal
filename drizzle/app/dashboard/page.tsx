import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session";

// Startseite: alle Rollen landen auf ihrer Übersicht
export default function DashboardPage() {
  return (
    <RoleRedirect />
  );
}

async function RoleRedirect() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  redirect("/uebersicht");
  return null;
}
