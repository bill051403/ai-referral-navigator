import { NextRequest, NextResponse } from "next/server";
import { getAuthUser, unauthorized, badRequest, parseJsonBody } from "@/lib/auth-helpers";

export async function POST(request: NextRequest) {
  const { user, supabase, error } = await getAuthUser(request);
  if (error || !user) return unauthorized();

  const { body, error: parseError } = await parseJsonBody(request);
  if (parseError || !body) return parseError!;
  if (!body.thread_id) return badRequest("thread_id is required");
  if (!body.direction) return badRequest("direction is required");
  if (!["inbound", "outbound"].includes(body.direction as string)) {
    return badRequest("direction must be 'inbound' or 'outbound'");
  }
  if (!body.content) return badRequest("content is required");

  // Verify thread belongs to user
  const { data: thread } = await supabase
    .from("threads")
    .select("id")
    .eq("id", body.thread_id)
    .eq("user_id", user.id)
    .maybeSingle();

  if (!thread) {
    return NextResponse.json({ error: "Thread not found" }, { status: 404 });
  }

  const { data, error: dbError } = await supabase
    .from("messages")
    .insert({
      thread_id: body.thread_id,
      user_id: user.id,
      direction: body.direction,
      subject: body.subject || null,
      content: body.content,
    })
    .select()
    .single();

  if (dbError) {
    return NextResponse.json({ error: dbError.message }, { status: 500 });
  }

  return NextResponse.json(data, { status: 201 });
}
