import OpenAI from "openai";

function getClient() {
  return new OpenAI({ apiKey: process.env.OPENAI_API_KEY! });
}

export async function generateResumeSummary(
  resumeText: string
): Promise<string> {
  const res = await getClient().chat.completions.create({
    model: "gpt-4o-mini",
    messages: [
      {
        role: "system",
        content:
          "Summarize this resume into 3-5 concise bullet points highlighting key skills, experience, and education. Keep it under 300 words.",
      },
      { role: "user", content: resumeText },
    ],
    max_tokens: 500,
  });
  return res.choices[0].message.content || "";
}

export async function generateConnectNote(input: {
  contactName: string;
  contactTitle: string;
  contactCompany: string;
  jobTitle: string;
  signals: string[];
  resumeSummary: string;
  tone: string;
  school?: string;
  mutualConnections?: string;
}): Promise<{ direct: string; warm: string; emailSubject: string; emailBody: string; reason: string }> {
  const res = await getClient().chat.completions.create({
    model: "gpt-4o-mini",
    messages: [
      {
        role: "system",
        content: `You are a networking assistant for job seekers. Generate outreach messages.
Tone: ${input.tone}. Sound natural, not AI-generated. Be concise.

Output JSON with these fields:
- "direct": LinkedIn connect note (max 300 chars), mention specific shared context if available
- "warm": LinkedIn connect note (max 300 chars), relationship-building approach
- "emailSubject": email subject line
- "emailBody": 3 short paragraphs + sign-off for a cold email
- "reason": 1 sentence (max 120 chars) explaining why this person is a good referral contact. Be specific (e.g. "Works on the pricing team you'd join, same UCSD background").

Personalize: reference shared school, mutual connections, relevant team/role overlap, or career path similarity. Do NOT be generic.
Do NOT use phrases like "I hope this message finds you well" or "I came across your profile".`,
      },
      {
        role: "user",
        content: `Contact: ${input.contactName}, ${input.contactTitle} at ${input.contactCompany}
Target role: ${input.jobTitle}
Signals: ${input.signals.join(", ") || "none"}
School: ${input.school || "unknown"}
Mutual connections: ${input.mutualConnections || "none"}
My background: ${input.resumeSummary}`,
      },
    ],
    max_tokens: 900,
    response_format: { type: "json_object" },
  });
  const raw = res.choices[0].message.content || "{}";
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("AI returned invalid JSON for connect note");
  }
}

export async function generateReply(input: {
  contactName: string;
  contactTitle: string;
  channel: string;
  recentMessages: { direction: string; content: string }[];
  inboundMessage: string;
  resumeSummary: string;
  tone: string;
}): Promise<{ concise: string; warm: string; strategy: string }> {
  const res = await getClient().chat.completions.create({
    model: "gpt-4o-mini",
    messages: [
      {
        role: "system",
        content: `You are a networking reply assistant. Channel: ${input.channel}. Tone: ${input.tone}.
Generate a reply to the latest inbound message in context of the conversation.

Output JSON:
- "concise": short direct reply
- "warm": friendlier, slightly longer reply
- "strategy": 1-2 sentence advice (push forward, wait, ask for referral, etc.)

Sound natural. For LinkedIn keep under 500 chars. For email keep under 3 paragraphs.`,
      },
      {
        role: "user",
        content: `Contact: ${input.contactName} (${input.contactTitle})
Conversation so far:
${input.recentMessages.map((m) => `${m.direction}: ${m.content}`).join("\n")}

New inbound message: ${input.inboundMessage}

My background: ${input.resumeSummary}`,
      },
    ],
    max_tokens: 600,
    response_format: { type: "json_object" },
  });
  const raw = res.choices[0].message.content || "{}";
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("AI returned invalid JSON for reply");
  }
}
