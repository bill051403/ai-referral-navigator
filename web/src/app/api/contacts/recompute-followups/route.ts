import { NextRequest, NextResponse } from "next/server";
import { getAuthUser, unauthorized } from "@/lib/auth-helpers";
import { computeNextFollowUp } from "@/lib/followup";

export async function POST(request: NextRequest) {
  const { user, supabase, error } = await getAuthUser(request);
  if (error || !user) return unauthorized();

  const { data: contacts, error: fetchError } = await supabase
    .from("contacts")
    .select("id, last_interaction_at")
    .eq("user_id", user.id)
    .in("status", ["waiting_reply", "connected"]);

  if (fetchError) {
    return NextResponse.json({ error: fetchError.message }, { status: 500 });
  }

  if (!contacts || contacts.length === 0) {
    return NextResponse.json({ updated: 0 });
  }

  let updated = 0;
  const errors: string[] = [];

  for (const c of contacts) {
    if (!c.last_interaction_at) continue;

    const { data: threads, error: threadError } = await supabase
      .from("threads")
      .select("channel_type")
      .eq("contact_id", c.id)
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(1);

    if (threadError) {
      errors.push(`Thread lookup failed for contact ${c.id}`);
      continue;
    }

    const channel = (threads?.[0]?.channel_type as "linkedin" | "email") || "linkedin";
    const nextFollowup = computeNextFollowUp(channel, new Date(c.last_interaction_at));

    const { error: updateError } = await supabase
      .from("contacts")
      .update({ next_followup_at: nextFollowup.toISOString() })
      .eq("id", c.id)
      .eq("user_id", user.id);

    if (updateError) {
      errors.push(`Update failed for contact ${c.id}`);
      continue;
    }

    updated++;
  }

  return NextResponse.json({ updated, ...(errors.length > 0 ? { errors } : {}) });
}
