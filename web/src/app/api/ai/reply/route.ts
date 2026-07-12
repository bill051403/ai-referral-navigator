import { NextRequest, NextResponse } from "next/server";
import { getAuthUser, unauthorized, badRequest, parseJsonBody } from "@/lib/auth-helpers";
import { generateReply } from "@/lib/openai";

export async function POST(request: NextRequest) {
  const { user, supabase, error } = await getAuthUser(request);
  if (error || !user) return unauthorized();

  const { body, error: parseError } = await parseJsonBody(request);
  if (parseError || !body) return parseError!;
  if (!body.inbound_message) return badRequest("inbound_message is required");

  const { data: profile } = await supabase
    .from("profiles")
    .select("resume_summary, tone")
    .eq("user_id", user.id)
    .single();

  try {
    const result = await generateReply({
      contactName: body.contact_name || "",
      contactTitle: body.contact_title || "",
      channel: body.channel || "linkedin",
      recentMessages: body.recent_messages || [],
      inboundMessage: body.inbound_message,
      resumeSummary: profile?.resume_summary || "",
      tone: profile?.tone || "professional",
    });
    return NextResponse.json(result);
  } catch (err) {
    console.error("Reply generation error:", err);
    return NextResponse.json(
      { error: "Failed to generate reply" },
      { status: 500 }
    );
  }
}
