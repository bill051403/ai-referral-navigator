import { NextRequest, NextResponse } from "next/server";
import { getAuthUser, unauthorized, badRequest, parseJsonBody } from "@/lib/auth-helpers";

export async function POST(request: NextRequest) {
  const { user, supabase, error } = await getAuthUser(request);
  if (error || !user) return unauthorized();

  const { body, error: parseError } = await parseJsonBody(request);
  if (parseError || !body) return parseError!;
  if (!body.contact_id) return badRequest("contact_id is required");
  if (!body.channel_type) return badRequest("channel_type is required");
  if (!["linkedin", "email"].includes(body.channel_type as string)) {
    return badRequest("channel_type must be 'linkedin' or 'email'");
  }

  // Check if thread already exists for this contact + channel
  const { data: existing, error: lookupError } = await supabase
    .from("threads")
    .select("*")
    .eq("contact_id", body.contact_id)
    .eq("user_id", user.id)
    .eq("channel_type", body.channel_type)
    .maybeSingle();

  if (lookupError) {
    return NextResponse.json({ error: lookupError.message }, { status: 500 });
  }

  if (existing) {
    return NextResponse.json(existing);
  }

  const { data, error: dbError } = await supabase
    .from("threads")
    .insert({
      contact_id: body.contact_id,
      user_id: user.id,
      channel_type: body.channel_type,
    })
    .select()
    .single();

  if (dbError) {
    return NextResponse.json({ error: dbError.message }, { status: 500 });
  }

  return NextResponse.json(data, { status: 201 });
}
