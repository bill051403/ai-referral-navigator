import { NextRequest, NextResponse } from "next/server";
import { getAuthUser, unauthorized, badRequest, parseJsonBody } from "@/lib/auth-helpers";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const { user, supabase, error } = await getAuthUser(request);
  if (error || !user) return unauthorized();

  const { body, error: parseError } = await parseJsonBody(request);
  if (parseError || !body) return parseError!;

  // Update contact with enriched signals
  const update: Record<string, unknown> = {};
  if (body.signals) update.signals = body.signals;
  if (body.email) {
    update.email = body.email;
    update.email_source = body.email_source || "visible";
  }

  if (Object.keys(update).length === 0) {
    return badRequest("At least one of signals or email is required");
  }

  const { data, error: dbError } = await supabase
    .from("contacts")
    .update(update)
    .eq("id", id)
    .eq("user_id", user.id)
    .select()
    .single();

  if (dbError) {
    return NextResponse.json({ error: dbError.message }, { status: 500 });
  }

  return NextResponse.json(data);
}
