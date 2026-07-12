import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import ContactDetailClient from "./contact-detail-client";

export default async function ContactDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/auth/login");

  const { data: contact } = await supabase
    .from("contacts")
    .select("*")
    .eq("id", id)
    .eq("user_id", user.id)
    .single();

  if (!contact) redirect("/dashboard");

  const { data: profile } = await supabase
    .from("profiles")
    .select("resume_summary, tone")
    .eq("user_id", user.id)
    .single();

  // Fetch threads and messages
  const { data: threads } = await supabase
    .from("threads")
    .select("*")
    .eq("contact_id", id)
    .eq("user_id", user.id)
    .order("created_at", { ascending: true });

  const threadIds = (threads || []).map((t) => t.id);
  let messages: { id: string; thread_id: string; direction: string; subject: string | null; content: string; created_at: string }[] = [];
  if (threadIds.length > 0) {
    const { data } = await supabase
      .from("messages")
      .select("id, thread_id, direction, subject, content, created_at")
      .in("thread_id", threadIds)
      .order("created_at", { ascending: true });
    messages = (data || []) as typeof messages;
  }

  return (
    <ContactDetailClient
      contact={contact as Parameters<typeof ContactDetailClient>[0]["contact"]}
      threads={(threads || []) as Parameters<typeof ContactDetailClient>[0]["threads"]}
      messages={messages}
      profile={profile || { resume_summary: "", tone: "professional" }}
    />
  );
}
