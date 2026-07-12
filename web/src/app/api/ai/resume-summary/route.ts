import { NextRequest, NextResponse } from "next/server";
import { getAuthUser, unauthorized, badRequest, parseJsonBody } from "@/lib/auth-helpers";
import { generateResumeSummary } from "@/lib/openai";

export async function POST(request: NextRequest) {
  const { user, error } = await getAuthUser(request);
  if (error || !user) return unauthorized();

  const { body, error: parseError } = await parseJsonBody(request);
  if (parseError || !body) return parseError!;
  if (!body.resume_text) return badRequest("resume_text is required");

  try {
    const summary = await generateResumeSummary(body.resume_text);
    return NextResponse.json({ summary });
  } catch (err) {
    console.error("Resume summary error:", err);
    return NextResponse.json(
      { error: "Failed to generate summary" },
      { status: 500 }
    );
  }
}
