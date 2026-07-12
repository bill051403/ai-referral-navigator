// Follow-up rules
// LinkedIn: 2d soft, 5d second, 10d suggest dead
// Email: 3d soft, 7d final, 14d suggest dead

export type FollowUpLevel = "none" | "soft" | "second" | "suggest_dead";

export function computeFollowUpLevel(
  channel: "linkedin" | "email",
  lastInteractionAt: string | null
): FollowUpLevel {
  if (!lastInteractionAt) return "none";
  const daysSince = Math.floor(
    (Date.now() - new Date(lastInteractionAt).getTime()) / (1000 * 60 * 60 * 24)
  );

  if (channel === "linkedin") {
    if (daysSince >= 10) return "suggest_dead";
    if (daysSince >= 5) return "second";
    if (daysSince >= 2) return "soft";
  } else {
    if (daysSince >= 14) return "suggest_dead";
    if (daysSince >= 7) return "second";
    if (daysSince >= 3) return "soft";
  }
  return "none";
}

export function computeNextFollowUp(
  channel: "linkedin" | "email",
  now: Date = new Date()
): Date {
  const days = channel === "linkedin" ? 2 : 3;
  const next = new Date(now);
  next.setDate(next.getDate() + days);
  return next;
}

export function getFollowUpBadge(
  nextFollowUpAt: string | null,
  status: string
): string | null {
  if (!nextFollowUpAt) return null;
  if (!["waiting_reply", "connected"].includes(status)) return null;
  if (new Date(nextFollowUpAt) <= new Date()) {
    return "Follow-up Needed";
  }
  return null;
}
