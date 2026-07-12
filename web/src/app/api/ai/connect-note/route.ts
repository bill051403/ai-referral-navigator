import { NextRequest, NextResponse } from "next/server";
import { getAuthUser, unauthorized, badRequest, parseJsonBody } from "@/lib/auth-helpers";
import { generateConnectNote } from "@/lib/openai";

export async function POST(request: NextRequest) {
  const { user, supabase, error } = await getAuthUser(request);
  if (error || !user) return unauthorized();

  const { body, error: parseError } = await parseJsonBody(request);
  if (parseError || !body) return parseError!;
  if (!body.contact_name) return badRequest("contact_name is required");

  // Get user profile for tone and resume summary
  const { data: profile } = await supabase
    .from("profiles")
    .select("resume_summary, tone")
    .eq("user_id", user.id)
    .single();

  try {
    const result = await generateConnectNote({
      contactName: body.contact_name,
      contactTitle: body.contact_title || "",
      contactCompany: body.contact_company || "",
      jobTitle: body.job_title || "",
      signals: body.signals || [],
      resumeSummary: profile?.resume_summary || "",
      tone: profile?.tone || "professional",
      school: body.school || "",
      mutualConnections: body.mutual_connections || "",
    });
    return NextResponse.json(result);
  } catch (err) {
    console.error("Connect note error:", err);
    return NextResponse.json(
      { error: "Failed to generate connect note" },
      { status: 500 }
    );
  }
}
