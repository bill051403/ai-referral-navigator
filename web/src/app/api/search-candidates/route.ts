import { NextRequest, NextResponse } from "next/server";
import { getAuthUser, unauthorized, badRequest, parseJsonBody } from "@/lib/auth-helpers";
import { searchPeople, ApolloCandidate } from "@/lib/apollo";

function scoreCandidates(
  candidates: ApolloCandidate[],
  userSchool: string,
  jobKeywords: string[]
): (ApolloCandidate & { score: number; reasons: string[] })[] {
  return candidates
    .map((c) => {
      let score = 0;
      const reasons: string[] = [];
      const titleLower = c.title.toLowerCase();

      if (userSchool && c.school && c.school.toLowerCase().includes(userSchool.toLowerCase())) {
        score += 30;
        reasons.push("Same school");
      }
      if (jobKeywords.some((kw) => kw.length > 2 && titleLower.includes(kw.toLowerCase()))) {
        score += 20;
        reasons.push("Title matches job keywords");
      }
      const juniorTerms = ["intern", "analyst", "associate", "junior", "entry", "coordinator"];
      if (juniorTerms.some((t) => titleLower.includes(t))) {
        score += 15;
        reasons.push("Junior level (more likely to help)");
      }
      const seniorTerms = ["director", "vp", "vice president", "head of", "principal", "chief", "president", "svp", "evp"];
      if (seniorTerms.some((t) => titleLower.includes(t))) {
        score -= 20;
        reasons.push("Senior (less likely to respond)");
      }
      return { ...c, score, reasons };
    })
    .sort((a, b) => b.score - a.score);
}

export async function POST(request: NextRequest) {
  const { user, supabase, error } = await getAuthUser(request);
  if (error || !user) return unauthorized();

  const { body, error: parseError } = await parseJsonBody(request);
  if (parseError || !body) return parseError!;
  if (!body.company) return badRequest("company is required");

  // Get user's school for scoring
  const { data: profile } = await supabase
    .from("profiles")
    .select("school")
    .eq("user_id", user.id)
    .single();

  const userSchool = profile?.school || "";
  const jobTitle = body.job_title || "";
  const jobKeywords = jobTitle.split(/\s+/).filter((w: string) => w.length > 2);

  try {
    const candidates = await searchPeople({
      company: body.company,
      titleKeywords: body.title_keywords || [],
      school: body.school,
      maxResults: 25,
    });

    const scored = scoreCandidates(candidates, userSchool, jobKeywords);

    return NextResponse.json({
      candidates: scored,
      count: scored.length,
    });
  } catch (err) {
    console.error("Search candidates error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Apollo API error", fallbackSuggested: true },
      { status: 502 }
    );
  }
}
