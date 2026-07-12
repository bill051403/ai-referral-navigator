import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { getFollowUpBadge } from "@/lib/followup";
import DashboardClient from "./dashboard-client";

export default async function DashboardPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/auth/login");

  // Check if profile exists
  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("user_id", user.id)
    .single();

  if (!profile) redirect("/onboarding");

  const { data: contacts } = await supabase
    .from("contacts")
    .select("*")
    .eq("user_id", user.id)
    .order("updated_at", { ascending: false });

  const contactsWithBadges = (contacts || []).map((c) => ({
    ...c,
    badge: getFollowUpBadge(c.next_followup_at, c.status),
  }));

  return <DashboardClient contacts={contactsWithBadges} userEmail={user.email || ""} />;
}
