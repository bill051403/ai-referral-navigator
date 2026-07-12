import { NextRequest, NextResponse } from "next/server";
import { getAuthUser, unauthorized, badRequest, parseJsonBody } from "@/lib/auth-helpers";

const VALID_STATUSES = ["draft", "connected", "waiting_reply", "replied", "referral_given", "interview_stage", "long_term", "dead"];
const VALID_EMAIL_SOURCES = ["visible", "manual", "suggested"];

export async function GET(request: NextRequest) {
  const { user, supabase, error } = await getAuthUser(request);
  if (error || !user) return unauthorized();

  const { searchParams } = new URL(request.url);
  const status = searchParams.get("status");
  const linkedinUrl = searchParams.get("linkedin_url");

  let query = supabase
    .from("contacts")
    .select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false });

  if (status) query = query.eq("status", status);
  if (linkedinUrl) query = query.eq("linkedin_url", linkedinUrl);

  const { data, error: dbError } = await query;

  if (dbError) {
    return NextResponse.json({ error: dbError.message }, { status: 500 });
  }

  return NextResponse.json({ contacts: data });
}

export async function POST(request: NextRequest) {
  const { user, supabase, error } = await getAuthUser(request);
  if (error || !user) return unauthorized();

  const { body, error: parseError } = await parseJsonBody(request);
  if (parseError || !body) return parseError!;
  if (!body.name) return badRequest("name is required");
  if (body.status && !VALID_STATUSES.includes(body.status as string)) {
    return badRequest(`status must be one of: ${VALID_STATUSES.join(", ")}`);
  }
  if (body.email_source && !VALID_EMAIL_SOURCES.includes(body.email_source as string)) {
    return badRequest(`email_source must be one of: ${VALID_EMAIL_SOURCES.join(", ")}`);
  }

  const { data, error: dbError } = await supabase
    .from("contacts")
    .insert({
      user_id: user.id,
      name: body.name,
      company: body.company || null,
      role: body.role || null,
      linkedin_url: body.linkedin_url || null,
      email: body.email || null,
      email_source: body.email_source || null,
      company_domain: body.company_domain || null,
      job_title: body.job_title || null,
      job_url: body.job_url || null,
      status: body.status || "draft",
      signals: body.signals || null,
    })
    .select()
    .single();

  if (dbError) {
    return NextResponse.json({ error: dbError.message }, { status: 500 });
  }

  return NextResponse.json(data, { status: 201 });
}
