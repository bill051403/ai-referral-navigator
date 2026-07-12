import { NextRequest, NextResponse } from "next/server";
import { getAuthUser, unauthorized, badRequest, parseJsonBody } from "@/lib/auth-helpers";
import { computeNextFollowUp } from "@/lib/followup";

const VALID_STATUSES = ["draft", "connected", "waiting_reply", "replied", "referral_given", "interview_stage", "long_term", "dead"];

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const { user, supabase, error } = await getAuthUser(request);
  if (error || !user) return unauthorized();

  const { body, error: parseError } = await parseJsonBody(request);
  if (parseError || !body) return parseError!;
  if (body.status && !VALID_STATUSES.includes(body.status as string)) {
    return badRequest(`status must be one of: ${VALID_STATUSES.join(", ")}`);
  }

  // Build update payload
  const update: Record<string, unknown> = {};

  const allowedFields = [
    "name", "company", "role", "linkedin_url", "email",
    "email_source", "company_domain", "job_title", "job_url",
    "status", "signals", "last_interaction_at",
  ];

  for (const field of allowedFields) {
    if (body[field] !== undefined) {
      update[field] = body[field];
    }
  }

  // Auto-compute next_followup_at when status becomes waiting_reply
  // or when last_interaction_at is set
  if (
    body.status === "waiting_reply" ||
    body.last_interaction_at ||
    body.recompute_followup
  ) {
    // Determine channel from existing threads
    const { data: threads } = await supabase
      .from("threads")
      .select("channel_type")
      .eq("contact_id", id)
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(1);

    const channel = (threads?.[0]?.channel_type as "linkedin" | "email") || "linkedin";
    const interactionTime = body.last_interaction_at
      ? new Date(body.last_interaction_at)
      : new Date();
    update.next_followup_at = computeNextFollowUp(channel, interactionTime).toISOString();
  }

  const { data, error: dbError } = await supabase
    .from("contacts")
    .update(update)
    .eq("id", id)
    .eq("user_id", user.id)
    .select()
    .single();

  if (dbError) {
    if (dbError.code === "PGRST116") {
      return NextResponse.json({ error: "Contact not found" }, { status: 404 });
    }
    return NextResponse.json({ error: dbError.message }, { status: 500 });
  }

  return NextResponse.json(data);
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const { user, supabase, error } = await getAuthUser(request);
  if (error || !user) return unauthorized();

  const { data } = await supabase
    .from("contacts")
    .select("*")
    .eq("id", id)
    .eq("user_id", user.id)
    .single();

  if (!data) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json(data);
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const { user, supabase, error } = await getAuthUser(request);
  if (error || !user) return unauthorized();

  const { error: dbError } = await supabase
    .from("contacts")
    .delete()
    .eq("id", id)
    .eq("user_id", user.id);

  if (dbError) {
    return NextResponse.json({ error: dbError.message }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
