import { describe, it, expect } from "vitest";
import {
  computeFollowUpLevel,
  computeNextFollowUp,
  getFollowUpBadge,
} from "../followup";

describe("computeFollowUpLevel", () => {
  it("returns 'none' when no last interaction", () => {
    expect(computeFollowUpLevel("linkedin", null)).toBe("none");
  });

  it("returns 'none' for linkedin within 2 days", () => {
    const oneDayAgo = new Date(Date.now() - 1 * 86400000).toISOString();
    expect(computeFollowUpLevel("linkedin", oneDayAgo)).toBe("none");
  });

  it("returns 'soft' for linkedin after 2 days", () => {
    const threeDaysAgo = new Date(Date.now() - 3 * 86400000).toISOString();
    expect(computeFollowUpLevel("linkedin", threeDaysAgo)).toBe("soft");
  });

  it("returns 'second' for linkedin after 5 days", () => {
    const sixDaysAgo = new Date(Date.now() - 6 * 86400000).toISOString();
    expect(computeFollowUpLevel("linkedin", sixDaysAgo)).toBe("second");
  });

  it("returns 'suggest_dead' for linkedin after 10 days", () => {
    const elevenDaysAgo = new Date(Date.now() - 11 * 86400000).toISOString();
    expect(computeFollowUpLevel("linkedin", elevenDaysAgo)).toBe(
      "suggest_dead"
    );
  });

  it("returns 'none' for email within 3 days", () => {
    const twoDaysAgo = new Date(Date.now() - 2 * 86400000).toISOString();
    expect(computeFollowUpLevel("email", twoDaysAgo)).toBe("none");
  });

  it("returns 'soft' for email after 3 days", () => {
    const fourDaysAgo = new Date(Date.now() - 4 * 86400000).toISOString();
    expect(computeFollowUpLevel("email", fourDaysAgo)).toBe("soft");
  });

  it("returns 'second' for email after 7 days", () => {
    const eightDaysAgo = new Date(Date.now() - 8 * 86400000).toISOString();
    expect(computeFollowUpLevel("email", eightDaysAgo)).toBe("second");
  });

  it("returns 'suggest_dead' for email after 14 days", () => {
    const fifteenDaysAgo = new Date(Date.now() - 15 * 86400000).toISOString();
    expect(computeFollowUpLevel("email", fifteenDaysAgo)).toBe("suggest_dead");
  });
});

describe("computeNextFollowUp", () => {
  it("returns 2 days later for linkedin", () => {
    const now = new Date("2026-03-09T12:00:00Z");
    const result = computeNextFollowUp("linkedin", now);
    expect(result.toISOString()).toBe("2026-03-11T12:00:00.000Z");
  });

  it("returns 3 days later for email", () => {
    const now = new Date("2026-03-09T12:00:00Z");
    const result = computeNextFollowUp("email", now);
    expect(result.toISOString()).toBe("2026-03-12T12:00:00.000Z");
  });
});

describe("getFollowUpBadge", () => {
  it("returns null when no followup date", () => {
    expect(getFollowUpBadge(null, "waiting_reply")).toBeNull();
  });

  it("returns null for irrelevant statuses", () => {
    const past = new Date(Date.now() - 86400000).toISOString();
    expect(getFollowUpBadge(past, "draft")).toBeNull();
    expect(getFollowUpBadge(past, "dead")).toBeNull();
  });

  it("returns badge when past due and waiting_reply", () => {
    const past = new Date(Date.now() - 86400000).toISOString();
    expect(getFollowUpBadge(past, "waiting_reply")).toBe("Follow-up Needed");
  });

  it("returns badge when past due and connected", () => {
    const past = new Date(Date.now() - 86400000).toISOString();
    expect(getFollowUpBadge(past, "connected")).toBe("Follow-up Needed");
  });

  it("returns null when followup is in the future", () => {
    const future = new Date(Date.now() + 86400000).toISOString();
    expect(getFollowUpBadge(future, "waiting_reply")).toBeNull();
  });
});
