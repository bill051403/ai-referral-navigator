import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import type { ProfileCard, JobInfo, ProfileSignals } from "./linkedin-parsers";
import { getSession, signIn, signOut, getProfile, createContact, getContacts, generateConnectNote } from "./api";
import { canDeepScan, recordDeepScan, getRemaining } from "./rate-limit";

type ScoredCandidate = ProfileCard & { score: number; reasons: string[] };
type ConnectNotes = { direct: string; warm: string; emailSubject: string; emailBody: string; reason: string };

// Send a message to the content script running on the active LinkedIn tab
async function sendToTab(message: Record<string, unknown>, timeoutMs = 10000) {
  if (!chrome?.runtime?.id) throw new Error("Extension context invalidated");
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error("No active tab");

  return Promise.race([
    chrome.tabs.sendMessage(tab.id, message),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("Message timeout")), timeoutMs)
    ),
  ]);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForContentScript(maxWait = 8000, expectedUrlPattern?: string): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < maxWait) {
    try {
      const res = await sendToTab({ type: "detect_page" });
      if (res && res.pageType) {
        // If we expect a specific URL pattern, verify the content script is on the new page
        if (expectedUrlPattern) {
          const urlRes = await sendToTab({ type: "get_current_url" });
          if (!urlRes?.url || !urlRes.url.includes(expectedUrlPattern)) {
            await sleep(500);
            continue; // Still on old page
          }
        }
        return true;
      }
    } catch {
      // Content script not ready yet
    }
    await sleep(500);
  }
  return false;
}

async function sendToTabWithRetry(
  message: Record<string, unknown>,
  retries = 3
): Promise<ReturnType<typeof sendToTab>> {
  try {
    return await sendToTab(message);
  } catch (e) {
    if (retries > 0) {
      await sleep(1000);
      return sendToTabWithRetry(message, retries - 1);
    }
    throw e;
  }
}

// Navigate the active tab directly via Chrome API (avoids content script race condition)
async function navigateTab(url: string): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error("No active tab");
  await chrome.tabs.update(tab.id, { url });
}

// Simple scoring (runs in side panel — pure logic, no DOM needed)
function scoreCandidate(
  card: ProfileCard,
  userSchool: string,
  jobKeywords: string[]
): { score: number; reasons: string[] } {
  let score = 0;
  const reasons: string[] = [];
  const titleLower = card.title.toLowerCase();
  const allTextLower = `${card.title} ${card.school} ${card.mutualConnections}`.toLowerCase();

  if (userSchool && allTextLower.includes(userSchool.toLowerCase())) {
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
  if (card.mutualConnections && /mutual/i.test(card.mutualConnections)) {
    score += 10;
    reasons.push("Has mutual connections");
  }
  const seniorTerms = ["director", "vp", "vice president", "head of", "principal", "chief", "president", "svp", "evp"];
  if (seniorTerms.some((t) => titleLower.includes(t))) {
    score -= 20;
    reasons.push("Senior (less likely to respond)");
  }
  return { score, reasons };
}

// 3-tier referral strategy: Primary → Secondary → High-impact bets
type ReferralStrategy = {
  primary: string[];
  secondary: string[];
  highImpact: string[];
  note: string;
  alumniNote: string | null;
};

// Extract team/department signals from JD text
type TeamSignals = {
  teamName: string | null;
  functionalKeywords: string[];  // department names, functional areas from JD
  crossFunctional: string[];
  isCampusHiring: boolean;       // program/graduate/campus context detected
};

function extractTeamSignals(description: string): TeamSignals {
  if (!description) return { teamName: null, functionalKeywords: [], crossFunctional: [], isCampusHiring: false };

  let teamName: string | null = null;
  const crossFunctional: string[] = [];
  const functionalKeywords: string[] = [];
  const text = description.replace(/\s+/g, " ");
  const textLower = text.toLowerCase();

  // Unit keywords that signal a team/department name
  const unitRe =
    "team|department|unit|group|division|function|organization|org";

  // Try structured patterns first (most context → least context)
  const teamPatterns: RegExp[] = [
    // "join/part of/within/under/in the X team"
    new RegExp(
      `(?:join|part of|within|under|in|on|across)\\s+(?:the|our)\\s+` +
        `([A-Za-z][\\w&/\\-]+(?:\\s+(?:and|&)\\s+[A-Za-z][\\w&/\\-]+|\\s+[A-Za-z][\\w&/\\-]+){0,3})` +
        `\\s+(?:${unitRe})`,
      "i"
    ),
    // "reports to the Director/Head of X"
    new RegExp(
      `reports?\\s+to\\s+(?:the\\s+)?[\\w]+\\s+(?:of|in|for)\\s+(?:the\\s+)?` +
        `([A-Za-z][\\w&/\\-]+(?:\\s+(?:and|&)\\s+[A-Za-z][\\w&/\\-]+|\\s+[A-Za-z][\\w&/\\-]+){0,3})`,
      "i"
    ),
    // "The/Our X team" at sentence start
    new RegExp(
      `(?:^|[.!?]\\s+)(?:The|Our)\\s+` +
        `([A-Za-z][\\w&/\\-]+(?:\\s+(?:and|&)\\s+[A-Za-z][\\w&/\\-]+|\\s+[A-Za-z][\\w&/\\-]+){0,3})` +
        `\\s+(?:${unitRe})`,
      "im"
    ),
    // Generic: "X team" (requires uppercase first letter — avoids noise)
    new RegExp(
      `([A-Z][\\w&/\\-]*(?:\\s+(?:and|&)\\s+[A-Za-z][\\w&/\\-]*|\\s+[A-Z][\\w&/\\-]*){0,3})` +
        `\\s+(?:${unitRe})\\b`
    ),
  ];

  const noise =
    /^(the|our|a|an|this|that|your|its|each|one|any|all|new|key|same|other|entire|whole|broader|wider|larger|relevant|current|growing|dynamic|diverse)$/i;

  for (const pat of teamPatterns) {
    const m = pat.exec(text);
    if (m?.[1]) {
      const name = m[1].trim();
      if (name.length >= 2 && name.length <= 45 && !noise.test(name)) {
        teamName = name;
        break;
      }
    }
  }

  // Extract functional / department keywords from JD
  // These are domain-specific terms that appear in the JD as organizational units
  const functionalPatterns = [
    // Industry verticals & business lines
    /\b(Commercial Lines|Personal Lines|Specialty Lines|Reinsurance|Underwriting|Claims|Actuarial)\b/gi,
    /\b(Private Equity|Investment Banking|Asset Management|Wealth Management|Capital Markets)\b/gi,
    /\b(Supply Chain|Operations|Logistics|Procurement|Manufacturing)\b/gi,
    // Functional areas
    /\b(P&C|Property & Casualty|Risk Advisory|Risk Management|Compliance|Internal Audit)\b/gi,
    /\b(Corporate Strategy|Business Development|Corporate Finance|FP&A|Financial Planning)\b/gi,
    /\b(Product Management|Product Design|User Research|Growth|Marketing|Brand)\b/gi,
    /\b(Data Science|Data Engineering|Machine Learning|Platform Engineering|Infrastructure)\b/gi,
    /\b(People Operations|Total Rewards|Talent Management|Learning & Development)\b/gi,
    // Department-like "X department/practice/line"
    /\b([A-Z][\w&/\-]+(?:\s+[A-Z][\w&/\-]+){0,2})\s+(?:practice|line of business|LOB|vertical|segment|pillar)\b/g,
  ];

  const seenFn = new Set<string>();
  for (const pat of functionalPatterns) {
    let fm;
    while ((fm = pat.exec(text)) !== null) {
      const kw = (fm[1] || fm[0]).trim();
      const kwLower = kw.toLowerCase();
      if (kw.length >= 2 && !noise.test(kw) && !seenFn.has(kwLower) && kw !== teamName) {
        seenFn.add(kwLower);
        functionalKeywords.push(kw);
      }
    }
  }

  // Cross-functional collaboration mentions
  const crossRe = new RegExp(
    `(?:partner|collaborate|work closely|liaise|coordinate|interface)\\s+with\\s+(?:the\\s+)?` +
      `([A-Za-z][\\w&/\\-]+(?:\\s+(?:and|&)\\s+[A-Za-z][\\w&/\\-]+|\\s+[A-Za-z][\\w&/\\-]+){0,3})` +
      `\\s+(?:teams?|departments?|functions?|groups?)`,
    "gi"
  );
  let cm;
  while ((cm = crossRe.exec(text)) !== null) {
    const fn = cm[1].trim();
    if (
      fn.length >= 2 &&
      fn !== teamName &&
      !noise.test(fn) &&
      !crossFunctional.includes(fn)
    ) {
      crossFunctional.push(fn);
    }
  }

  // Detect campus/program hiring context
  const campusSignals = [
    "campus", "graduate program", "rotational program", "early career",
    "new grad", "university recruit", "june 2025", "june 2026", "july 2025",
    "july 2026", "summer 2025", "summer 2026", "class of",
  ];
  const isCampusHiring = campusSignals.some((s) => textLower.includes(s));

  return {
    teamName,
    functionalKeywords: functionalKeywords.slice(0, 3),
    crossFunctional: crossFunctional.slice(0, 3),
    isCampusHiring,
  };
}

// Weighted target suggestion for ranking by relationship strength
type TargetSuggestion = { text: string; weight: number };

// Build strategy: rank primary targets by relationship leverage, not static order
function generateReferralStrategy(
  job: JobInfo,
  userProfile: { school?: string; target_role?: string } | null
): ReferralStrategy {
  const { teamName, crossFunctional } = extractTeamSignals(job.description);

  const hasSchool = !!userProfile?.school;
  const school = userProfile?.school || "";

  // Derive role stem for fallback
  const roleStem = job.jobTitle
    .replace(/[^a-zA-Z\s]/g, "")
    .split(/\s+/)
    .filter((w) => w.length > 2)
    .slice(0, 3)
    .join(" ");

  const titleLower = job.jobTitle.toLowerCase();
  const isJunior = [
    "intern", "analyst", "associate", "junior", "entry", "coordinator",
  ].some((t) => titleLower.includes(t));
  const level = isJunior ? "1–3 yrs" : "1–5 yrs";

  // --- Score each target category ---
  // Weights: school +3, team +2, function +1, junior/mid +1
  const targets: TargetSuggestion[] = [];

  // Alumni + Team (school 3 + team 2 = 5)
  if (hasSchool && teamName) {
    targets.push({
      text: `${school} alumni in ${teamName} (highest trust leverage)`,
      weight: 5,
    });
  }

  // Alumni at company (school 3)
  if (hasSchool) {
    targets.push({
      text: `${school} alumni at ${job.company} (${level})`,
      weight: 3,
    });
  }

  // Team members (team 2 + function 1 = 3)
  if (teamName) {
    targets.push({
      text: `Members of ${teamName} (${level})`,
      weight: 3,
    });
  }

  // Same-function peers (function 1 + junior/mid 1 = 2)
  if (roleStem) {
    targets.push({
      text: `Same-function peers: ${roleStem} or similar (${level})`,
      weight: 2,
    });
  }

  // Skill collaborators (function 1)
  if (job.keySkills.length > 0) {
    targets.push({
      text: `Collaborators working with ${job.keySkills.slice(0, 3).join(", ")}`,
      weight: 1,
    });
  }

  // Cross-functional contacts (1)
  if (crossFunctional.length > 0) {
    targets.push({
      text: `Cross-functional contacts in ${crossFunctional.join(", ")}`,
      weight: 1,
    });
  }

  // Sort by weight descending, take top 4
  targets.sort((a, b) => b.weight - a.weight);
  const primary = targets.slice(0, 4).map((t) => t.text);

  if (primary.length < 2) {
    primary.push(
      "Mid-level employees near the hiring team (highest reply rate)"
    );
  }

  // --- Secondary ---
  const secondary = [
    "Recruiter / TA — useful for confirming role status, clarifying process, or best channel to apply",
    "HRBP / People Ops — only if tied to this team or mentioned in the posting",
  ];

  // --- High-impact bets ---
  const highImpact: string[] = [];
  if (hasSchool) {
    highImpact.push(
      `Senior ${school} alumni — shared background can offset seniority gap`
    );
  }
  if (teamName) {
    highImpact.push(
      `${teamName} Director / VP — worth a targeted attempt when fit is strong`
    );
  } else {
    highImpact.push(
      "Director / VP in the org — worth a targeted attempt when your fit is strong"
    );
  }

  // --- Alumni awareness note ---
  let alumniNote: string | null = null;
  if (hasSchool) {
    alumniNote = `${school} alumni at ${job.company} — prioritize these first (warm ties convert 4–5× better).`;
  }

  return {
    primary,
    secondary,
    highImpact: highImpact.slice(0, 2),
    note: "Default play: start with high-reply targets, escalate if needed.",
    alumniNote,
  };
}

// Conditional outreach angles based on available signals
function generateOutreachAngles(
  job: JobInfo,
  userProfile: { school?: string; target_role?: string } | null
): string[] {
  const angles: string[] = [];
  const hasSchool = !!userProfile?.school;

  // 1) Message type — conditional on warm tie strength
  if (hasSchool && job.keySkills.length > 0) {
    angles.push(
      'Warm tie detected — low-friction referral ask is OK ("Would you be open to referring me?")'
    );
  } else {
    angles.push('Lead with an advice ask — not a direct referral request');
  }

  // 2) Skill mention + brevity
  if (job.keySkills.length >= 2) {
    angles.push(
      `Mention ${job.keySkills.slice(0, 2).join(" & ")} · keep first message ≤90 words`
    );
  } else {
    angles.push("Keep first message short: 50–90 words, personalize 1–2 points");
  }

  // 3) Channel + escalation
  if (hasSchool) {
    angles.push("Start on LinkedIn · switch to email after 1–2 follow-ups if no reply");
  } else {
    angles.push(
      "LinkedIn first · email if available and no reply after 1 follow-up"
    );
  }

  // 4) Follow-up cadence
  angles.push("Follow up every 3–4 days · max 2–3 follow-ups · each must add value");

  return angles.slice(0, 4);
}

// Multi-query search step — each step has a cluster of independent queries
type SearchStep = {
  label: string;
  queries: string[];
  reason: string;
};

// Compress a job title into a short, searchable role keyword (max 3 words)
function compressRoleKeyword(title: string): string {
  // Strip division/brand suffixes after " - " (e.g. "Credit Analyst - Advance Partners")
  let cleaned = title.split(/\s+[-–—]\s+/)[0].trim();

  // Strip program/context words
  cleaned = cleaned
    .replace(/\b(program|rotational|rotation|initiative|track|cohort|opportunity)\b/gi, "")
    .replace(/[^a-zA-Z\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  // Strip level prefixes
  cleaned = cleaned
    .replace(/^(senior|junior|lead|principal|staff|entry level|sr|jr)\s+/i, "")
    .trim();

  // Strip only truly generic filler words (keep analyst, coordinator, specialist, associate)
  const filler = /^(management|admin|support|assistant|and|or|the|for|of)$/i;
  const words = cleaned.split(/\s+/).filter((w) => w.length > 2 && !filler.test(w));
  return words.slice(0, 3).join(" ");
}

function generateSearchPlan(
  job: JobInfo,
  userProfile: { school?: string; target_role?: string } | null,
  signals: TeamSignals
): SearchStep[] {
  const steps: SearchStep[] = [];
  const titleLower = job.jobTitle.toLowerCase();
  const { teamName, functionalKeywords, isCampusHiring } = signals;

  const isIntern = isCampusHiring || ["intern", "internship", "co-op", "entry level"].some(
    (t) => titleLower.includes(t)
  );

  // Compressed role keyword for search
  const roleKw = compressRoleKeyword(job.jobTitle);

  // Pick the best function label for leadership queries:
  // Prefer short functional keywords (e.g. "P&C", "Risk") over long team names
  const fnKeywordsSorted = [...functionalKeywords].sort((a, b) => a.length - b.length);
  const primaryFunction = fnKeywordsSorted[0] || teamName || roleKw;
  // Secondary function for variety in leadership cluster
  const secondaryFunction = fnKeywordsSorted[1] || teamName || null;

  let totalQueries = 0;

  // --- Layer 1: Alumni — highest trust leverage ---
  if (userProfile?.school) {
    steps.push({
      label: "Alumni",
      queries: [userProfile.school],
      reason: "Highest trust leverage",
    });
    totalQueries += 1;
  }

  // --- Layer 2: Team / Function — organizational proximity ---
  // Prefer short, domain-specific keywords; deduplicate
  const teamQueries: string[] = [];
  const seen = new Set<string>();

  const addTeamQuery = (q: string) => {
    const key = q.toLowerCase();
    if (!seen.has(key) && teamQueries.length < 3) {
      seen.add(key);
      teamQueries.push(q);
    }
  };

  // Functional keywords first (shorter, more precise)
  for (const fk of fnKeywordsSorted) addTeamQuery(fk);
  // Then team name
  if (teamName) addTeamQuery(teamName);
  // Fallback: derive function from job title if no team signals found
  if (teamQueries.length === 0 && roleKw) addTeamQuery(roleKw);

  if (teamQueries.length > 0) {
    steps.push({
      label: "Team / Function",
      queries: teamQueries,
      reason: "Close to hiring manager",
    });
    totalQueries += teamQueries.length;
  }

  // --- Layer 3: Same role — only if different from team queries ---
  if (roleKw && !seen.has(roleKw.toLowerCase())) {
    steps.push({
      label: "Same role",
      queries: [roleKw],
      reason: "Same function peers",
    });
    totalQueries += 1;
  }

  // --- Layer 4: Recruiter cluster — context-aware ---
  if (steps.length > 0 && totalQueries < 10) {
    const rq: string[] = ["Recruiter", "Talent Acquisition"];
    if (isIntern) {
      rq.push("Campus Recruiter");
    }
    steps.push({
      label: "Recruiter",
      queries: rq.slice(0, 3),
      reason: isIntern ? "Campus hiring pipeline" : "Process acceleration",
    });
    totalQueries += rq.length;
  }

  // --- Layer 5: Leadership cluster — function-aligned ---
  // Use the shortest, most specific function labels
  if (primaryFunction && totalQueries < 11) {
    const lq: string[] = [`Director ${primaryFunction}`];
    if (secondaryFunction && secondaryFunction !== primaryFunction) {
      lq.push(`VP ${secondaryFunction}`);
    } else {
      lq.push(`VP ${primaryFunction}`);
    }
    lq.push(`Head of ${primaryFunction}`);
    steps.push({
      label: "Leadership",
      queries: lq.slice(0, 3),
      reason: "High-leverage escalation",
    });
  }

  return steps;
}

function shortTitle(title: string): string {
  let short = title.split(/(?:Current:|Skills:|Education:|Past:|About:|Location:)/i)[0].trim();
  if (short.length > 60) short = short.slice(0, 57) + "...";
  return short;
}

export default function SidePanel() {
  const [authed, setAuthed] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [pageType, setPageType] = useState<string>("unknown");
  const [jobInfo, setJobInfo] = useState<JobInfo | null>(null);
  const [candidates, setCandidates] = useState<ScoredCandidate[]>([]);
  const [profileSignals, setProfileSignals] = useState<ProfileSignals | null>(null);
  const [loading, setLoading] = useState("");
  const [notes, setNotes] = useState<Record<string, ConnectNotes>>({});
  const [tracked, setTracked] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState("");
  const [remaining, setRemaining] = useState(30);
  const [profile, setProfile] = useState<{ school?: string; target_role?: string } | null>(null);

  const [jdExpanded, setJdExpanded] = useState(false);

  // Search plan state — stepIndex is the step, subIndex is the query within the step
  const [searchPlan, setSearchPlan] = useState<SearchStep[]>([]);
  const [stepIndex, setStepIndex] = useState(0);
  const [subIndex, setSubIndex] = useState(0);
  const [peopleBaseUrl, setPeopleBaseUrl] = useState("");
  const [expandedSteps, setExpandedSteps] = useState<Set<number>>(new Set());
  const [expandedCandidates, setExpandedCandidates] = useState<Set<number>>(new Set());

  // Automation state
  const [automationRunning, setAutomationRunning] = useState(false);
  const [automationProgress, setAutomationProgress] = useState<{
    currentStep: number;
    totalQueries: number;
    queryIndex: number;
    candidatesFound: number;
    status: string;
  } | null>(null);
  const automationAbortRef = useRef(false);
  const candidatesRef = useRef<ScoredCandidate[]>([]);
  const messageTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Computed strategy outputs (cheap heuristics, recompute on change)
  const strategy: ReferralStrategy | null = useMemo(
    () => (jobInfo ? generateReferralStrategy(jobInfo, profile) : null),
    [jobInfo, profile]
  );
  const outreachAngles: string[] | null = useMemo(
    () => (jobInfo ? generateOutreachAngles(jobInfo, profile) : null),
    [jobInfo, profile]
  );
  // Preview search plan on job page (before CTA click)
  const searchPreview: SearchStep[] = useMemo(() => {
    if (!jobInfo) return [];
    const signals = extractTeamSignals(jobInfo.description);
    return generateSearchPlan(jobInfo, profile, signals);
  }, [jobInfo, profile]);

  function showTemporaryMessage(text: string, durationMs = 3000) {
    if (messageTimerRef.current) clearTimeout(messageTimerRef.current);
    setMessage(text);
    messageTimerRef.current = setTimeout(() => setMessage(""), durationMs);
  }

  // Detect page type and auto-load relevant data
  const detectAndLoad = useCallback(async () => {
    // Skip detection when candidates are displayed (user must click "New Search" to reset)
    if (candidatesRef.current.length > 0) return;

    try {
      const res = await sendToTab({ type: "detect_page" });
      const type = res.pageType || "unknown";
      setPageType(type);

      // Auto-load job info when on a job page
      if (type === "job") {
        const { jobInfo: info } = await sendToTab({ type: "parse_job" });
        if (info) {
          setJobInfo(info);
          setJdExpanded(false);
        }
      }
    } catch {
      // Expected when tab has no content script (non-LinkedIn pages, during navigation)
      setPageType("unknown");
    }
  }, []);

  useEffect(() => {
    checkAuth();
    getRemaining().then(setRemaining);
    detectAndLoad();

    // Listen for URL changes from content script
    const onMessage = (msg: { type: string; pageType?: string }) => {
      if (msg.type === "url_changed" && msg.pageType) {
        setPageType(msg.pageType);
        detectAndLoad();
      }
    };

    const onActivated = () => { detectAndLoad(); };
    const onUpdated = (_tabId: number, info: chrome.tabs.TabChangeInfo) => {
      if (info.status === "complete") detectAndLoad();
    };

    // Wrap listener setup — context may be invalidated during hot-reload
    try {
      chrome.runtime.onMessage.addListener(onMessage);
      chrome.tabs.onActivated.addListener(onActivated);
      chrome.tabs.onUpdated.addListener(onUpdated);
    } catch {
      // Extension context invalidated during hot-reload — safe to ignore.
      // chrome.runtime.id will be undefined; listeners cannot be attached.
    }

    return () => {
      try {
        chrome.runtime.onMessage.removeListener(onMessage);
        chrome.tabs.onActivated.removeListener(onActivated);
        chrome.tabs.onUpdated.removeListener(onUpdated);
      } catch {
        // Context already invalidated during cleanup — safe to ignore.
      }
      if (messageTimerRef.current) clearTimeout(messageTimerRef.current);
    };
  }, [detectAndLoad]);

  async function checkAuth() {
    try {
      if (!chrome?.runtime?.id) return; // context invalidated
      const session = await getSession();
      if (session) {
        setAuthed(true);
        const p = await getProfile();
        setProfile(p);
      }
    } catch (e) {
      console.warn("[checkAuth]", e instanceof Error ? e.message : e);
    }
  }

  async function handleSignIn() {
    setAuthError("");
    try {
      const { error } = await signIn(email, password);
      if (error) {
        setAuthError(error.message);
      } else {
        setAuthed(true);
        const p = await getProfile();
        setProfile(p);
      }
    } catch (e: unknown) {
      setAuthError(e instanceof Error ? e.message : "Sign in failed");
    }
  }

  async function handleSignOut() {
    await signOut();
    setAuthed(false);
    setProfile(null);
  }

  async function handleFindReferrals() {
    setLoading("finding");
    setMessage("");

    try {
      const { pageType: type } = await sendToTab({ type: "detect_page" });

      if (type === "job") {
        const { jobInfo: info } = await sendToTab({ type: "parse_job" });
        if (info) {
          setJobInfo(info);

          // Generate search plan from job + profile + team signals
          const signals = extractTeamSignals(info.description);
          const plan = generateSearchPlan(info, profile, signals);
          setSearchPlan(plan);
          setStepIndex(0);
          setSubIndex(0);

          const { url: peopleUrl } = await sendToTab({ type: "get_company_people_url" });
          if (peopleUrl) {
            setPeopleBaseUrl(peopleUrl);
            const firstQuery = plan[0]?.queries[0] || "";
            setMessage(
              `Navigating to ${info.company} People — Step 1: "${firstQuery}"`
            );
            await navigateTab(`${peopleUrl}?keywords=${encodeURIComponent(firstQuery)}`);
          } else {
            setMessage(
              `Search plan ready (${plan.length} steps). Navigate to the company People page manually.`
            );
          }
        } else {
          setMessage("Could not detect job info. Try clicking on a specific job listing first.");
        }
      } else if (type === "people") {
        await handleScanPeople();
      } else {
        setMessage("Navigate to a LinkedIn Job page or Company People page first.");
      }
    } catch (e) {
      console.warn("[handleFindReferrals]", e instanceof Error ? e.message : e);
      setMessage("Could not communicate with the page. Make sure you're on linkedin.com and refresh.");
    }
    setLoading("");
  }

  // Advance to next sub-query within current step, or next step
  async function handleNextSearch() {
    const currentStep = searchPlan[stepIndex];
    const nextSub = subIndex + 1;

    let nextStepIdx = stepIndex;
    let nextSubIdx = nextSub;

    if (nextSub >= currentStep.queries.length) {
      // Move to next step
      nextStepIdx = stepIndex + 1;
      nextSubIdx = 0;
      if (nextStepIdx >= searchPlan.length) {
        setMessage("All search steps completed.");
        return;
      }
    }

    setStepIndex(nextStepIdx);
    setSubIndex(nextSubIdx);
    const query = searchPlan[nextStepIdx].queries[nextSubIdx];
    setMessage(`Step ${nextStepIdx + 1}${searchPlan[nextStepIdx].queries.length > 1 ? ` (${nextSubIdx + 1}/${searchPlan[nextStepIdx].queries.length})` : ""}: "${query}"`);

    try {
      if (peopleBaseUrl) {
        await navigateTab(`${peopleBaseUrl}?keywords=${encodeURIComponent(query)}`);
      }
    } catch (e) {
      console.warn("[handleNextSearch]", e instanceof Error ? e.message : e);
      setMessage(`Navigate manually and search: "${query}"`);
    }
  }

  // Skip entire current step and advance to next
  function handleSkipStep() {
    const nextIdx = stepIndex + 1;
    if (nextIdx >= searchPlan.length) {
      setMessage("All search steps completed.");
      return;
    }
    setStepIndex(nextIdx);
    setSubIndex(0);
    setMessage(`Skipped to Step ${nextIdx + 1}: ${searchPlan[nextIdx].label}`);
  }

  // Toggle expand/collapse a step's sub-queries in preview
  function toggleStepExpand(idx: number) {
    setExpandedSteps((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  }

  function handleNewSearch() {
    setCandidates([]); candidatesRef.current = [];
    setNotes({});
    setTracked(new Set());
    setMessage("");
    detectAndLoad();
  }

  // ========= ONE-CLICK AUTOMATION =========

  async function handleStartAutomation() {
    setLoading("finding");
    setMessage("");
    setCandidates([]); candidatesRef.current = [];
    setNotes({});
    setTracked(new Set());

    try {
      const { pageType: type } = await sendToTab({ type: "detect_page" });
      if (type !== "job") {
        setMessage("Navigate to a LinkedIn Job page first.");
        setLoading("");
        return;
      }

      const { jobInfo: info } = await sendToTab({ type: "parse_job" });
      if (!info) {
        setMessage("Could not detect job info.");
        setLoading("");
        return;
      }
      setJobInfo(info);

      // --- LinkedIn automation ---
      setMessage("Starting LinkedIn search...");

      const { url: peopleUrl } = await sendToTab({ type: "get_company_people_url" });
      if (!peopleUrl) {
        setMessage("Could not find company People page URL.");
        setLoading("");
        return;
      }
      setPeopleBaseUrl(peopleUrl);

      // Navigate to company page to extract numeric company ID for search
      setMessage("Extracting company info...");
      try {
        await navigateTab(peopleUrl);
        await waitForContentScript(12000, "/people");
        await sleep(2000);
      } catch (e) {
        console.warn("[handleStartAutomation:navToCompany]", e instanceof Error ? e.message : e);
      }

      // Attempt 1: Extract company ID from /people/ page
      let companyId: string | null = null;
      try {
        const res = await sendToTabWithRetry({ type: "get_company_id" });
        companyId = res.companyId || null;
      } catch (e) {
        console.warn("[handleStartAutomation:getCompanyId]", e instanceof Error ? e.message : e);
      }

      // Attempt 2: If failed, try company main page (more likely to have ID in DOM)
      if (!companyId) {
        try {
          setMessage("Retrying company ID extraction...");
          const mainPageUrl = peopleUrl.replace(/\/people\/?$/, "/");
          await navigateTab(mainPageUrl);
          await waitForContentScript(8000, "/company/");
          await sleep(2000);
          const res = await sendToTabWithRetry({ type: "get_company_id" });
          companyId = res.companyId || null;
        } catch (e) {
          console.warn("[handleStartAutomation:getCompanyId:mainPage]", e instanceof Error ? e.message : e);
        }
      }

      setLoading("");
      setMessage("");

      automationAbortRef.current = false;
      const profileSnapshot = profile ? { ...profile } : null;

      // Build search URL: always use global search, never fall back to /people/ page
      let searchBaseUrl: string;
      if (companyId) {
        searchBaseUrl = `https://www.linkedin.com/search/results/people/?currentCompany=%5B%22${companyId}%22%5D`;
      } else {
        // Fallback: use company slug as keyword in global search
        const slugMatch = peopleUrl.match(/\/company\/([^/?#]+)/);
        const companyName = slugMatch ? slugMatch[1].replace(/-/g, " ") : "";
        searchBaseUrl = `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(companyName)}`;
        console.warn("[AI-Nav] Could not extract companyId, using company name fallback");
      }
      console.log("[AI-Nav] searchBaseUrl:", searchBaseUrl, "companyId:", companyId);
      await runAutomation(info, searchBaseUrl, profileSnapshot);
    } catch (e) {
      console.warn("[handleStartAutomation]", e instanceof Error ? e.message : e);
      setMessage("Could not communicate with the page. Refresh and try again.");
      setLoading("");
    }
  }

  async function runAutomation(info: JobInfo, baseUrl: string, profileSnap: { school?: string; target_role?: string } | null) {
    setAutomationRunning(true);

    const signals = extractTeamSignals(info.description);
    const plan = generateSearchPlan(info, profileSnap, signals);
    setSearchPlan(plan);

    const keyword = info.jobTitle || profileSnap?.target_role || "";
    const keywords = keyword.split(/\s+/).filter((w: string) => w.length > 2);
    const totalQueries = plan.reduce((n, s) => n + s.queries.length, 0);
    const accumulated = new Map<string, ScoredCandidate>();
    let queryIdx = 0;

    for (let si = 0; si < plan.length; si++) {
      const step = plan[si];
      setStepIndex(si);

      for (let qi = 0; qi < step.queries.length; qi++) {
        if (automationAbortRef.current) break;

        setSubIndex(qi);
        queryIdx++;
        const query = step.queries[qi];

        setAutomationProgress({
          currentStep: si,
          totalQueries,
          queryIndex: queryIdx,
          candidatesFound: accumulated.size,
          status: `Navigating: "${query}"...`,
        });

        // 1. Navigate (with retry — CS may not be ready after previous page reload)
        if (automationAbortRef.current) break;
        const separator = baseUrl.includes("?") ? "&" : "?";
        const targetUrl = `${baseUrl}${separator}keywords=${encodeURIComponent(query)}`;
        try {
          await navigateTab(targetUrl);
        } catch (e) {
          console.warn("[runAutomation:navigate]", e instanceof Error ? e.message : e);
          continue;
        }

        // 2. Wait for content script on NEW page (verify URL contains this query)
        const csReady = await waitForContentScript(12000, encodeURIComponent(query));
        if (!csReady) {
          console.warn(`[automation] Content script not ready after navigating to "${query}"`);
          continue;
        }

        if (automationAbortRef.current) break;

        // 3. Wait for DOM results FIRST (detects empty + loaded states)
        setAutomationProgress((prev) =>
          prev ? { ...prev, status: `Waiting for results: "${query}"...` } : null
        );

        let waitResult: { ready: boolean; empty: boolean } = { ready: false, empty: false };
        try {
          waitResult = await sendToTabWithRetry({ type: "wait_for_people_results", timeout: 12000 });
        } catch (e) {
          console.warn("[runAutomation:waitForPeople]", e instanceof Error ? e.message : e);
          continue;
        }

        // 4. Only check CAPTCHA if DOM wait timed out (no results AND not empty)
        if (!waitResult.ready) {
          try {
            const { captcha } = await sendToTabWithRetry({ type: "check_captcha" });
            if (captcha) {
              setAutomationProgress((prev) =>
                prev ? { ...prev, status: "CAPTCHA detected — please solve it manually" } : null
              );
              setMessage("CAPTCHA detected. Solve it in the page, then the search will resume.");
              let solved = false;
              for (let i = 0; i < 20; i++) {
                await sleep(3000);
                if (automationAbortRef.current) break;
                try {
                  const { captcha: still } = await sendToTabWithRetry({ type: "check_captcha" });
                  if (!still) { solved = true; break; }
                } catch (e) { console.warn("[runAutomation:captchaPoll]", e instanceof Error ? e.message : e); break; }
              }
              if (!solved) {
                setMessage("CAPTCHA not resolved. Automation stopped.");
                break;
              }
              setMessage("");
              // Retry DOM wait after CAPTCHA solved
              try {
                waitResult = await sendToTabWithRetry({ type: "wait_for_people_results", timeout: 12000 });
              } catch (e) {
                console.warn("[runAutomation:postCaptchaWait]", e instanceof Error ? e.message : e);
                continue;
              }
            }
          } catch (e) {
            console.warn("[runAutomation:captchaCheck]", e instanceof Error ? e.message : e);
            continue;
          }
        }

        if (automationAbortRef.current) break;

        if (waitResult.empty) {
          setAutomationProgress((prev) =>
            prev ? { ...prev, status: `No results for "${query}", skipping...` } : null
          );
          await sleep(1000);
          continue;
        }

        // 5. Scan visible cards
        if (automationAbortRef.current) break;
        setAutomationProgress((prev) =>
          prev ? { ...prev, status: `Scanning: "${query}"...` } : null
        );

        try {
          const { cards } = await sendToTabWithRetry({ type: "scan_people" });
          console.log("[AI-Nav] scan result for query", JSON.stringify(query), ":", cards?.length ?? 0, "cards");
          if (cards && cards.length > 0) {
            for (const card of cards as ProfileCard[]) {
              if (!accumulated.has(card.profileUrl)) {
                const { score, reasons } = scoreCandidate(card, profileSnap?.school || "", keywords);
                accumulated.set(card.profileUrl, { ...card, score, reasons });
              }
            }
          }
        } catch (e) {
          console.warn("[runAutomation:scan]", e instanceof Error ? e.message : e);
        }

        setAutomationProgress((prev) =>
          prev ? { ...prev, candidatesFound: accumulated.size } : null
        );

        // 6. Rate-limit delay between queries (4-8s randomized to reduce detection risk)
        if (queryIdx < totalQueries && !automationAbortRef.current) {
          const delay = 4000 + Math.random() * 4000;
          setAutomationProgress((prev) =>
            prev ? { ...prev, status: "Pausing..." } : null
          );
          await sleep(delay);
        }
      }
      if (automationAbortRef.current) break;
    }

    // Pick top 5
    const top5 = [...accumulated.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);

    setCandidates(top5); candidatesRef.current = top5;
    syncTrackedFromDB(top5.map((c) => c.profileUrl));
    setAutomationRunning(false);
    setAutomationProgress(null);

    // Navigate back to the original job post page
    // candidatesRef.current is already set, so detectAndLoad will skip automatically
    if (info.jobUrl) {
      try {
        await navigateTab(info.jobUrl);
      } catch (e) {
        console.warn("[runAutomation:navBack]", e instanceof Error ? e.message : e);
      }
    }

    if (top5.length === 0) {
      setMessage(`Searched ${queryIdx} queries — no candidates found.`);
    } else {
      setMessage(`Found ${accumulated.size} total, showing top ${top5.length}. Generating notes...`);
      await generateNotesForTop5(top5, info);
    }
  }

  async function generateNotesForTop5(topCandidates: ScoredCandidate[], info: JobInfo) {
    const results = await Promise.allSettled(
      topCandidates.map(async (c) => {
        const result = await generateConnectNote({
          contact_name: c.name,
          contact_title: c.title,
          contact_company: info.company || "",
          job_title: info.jobTitle || profile?.target_role || "",
          signals: c.reasons,
          school: c.school,
          mutual_connections: c.mutualConnections,
        });
        return { profileUrl: c.profileUrl, notes: result };
      })
    );

    const newNotes: Record<string, ConnectNotes> = {};
    for (const r of results) {
      if (r.status === "fulfilled" && r.value.notes &&
          typeof r.value.notes.direct === "string" &&
          typeof r.value.notes.warm === "string") {
        newNotes[r.value.profileUrl] = r.value.notes;
      }
    }

    setNotes((prev) => ({ ...prev, ...newNotes }));
    const count = Object.keys(newNotes).length;
    setMessage(`Done! Top ${topCandidates.length} candidates with ${count} notes generated.`);
  }

  // ========= END AUTOMATION =========

  async function handleScanPeople() {
    setLoading("scanning");
    setMessage("");

    try {
      const { cards } = await sendToTab({ type: "scan_people" });
      const keyword = jobInfo?.jobTitle || profile?.target_role || "";
      const keywords = keyword.split(/\s+/).filter((w: string) => w.length > 2);

      const scored = (cards || [])
        .map((card: ProfileCard) => {
          const { score, reasons } = scoreCandidate(card, profile?.school || "", keywords);
          return { ...card, score, reasons };
        })
        .sort((a: ScoredCandidate, b: ScoredCandidate) => b.score - a.score);

      setCandidates(scored); candidatesRef.current = scored;
      syncTrackedFromDB(scored.map((c) => c.profileUrl));

      if (scored.length === 0) {
        setMessage("No profile cards detected. Scroll down to load more profiles, then Scan again.");
      } else {
        setMessage(`Found ${scored.length} profiles.`);
      }
    } catch (e) {
      console.warn("[handleScanPeople]", e instanceof Error ? e.message : e);
      setMessage("Could not scan page. Make sure you're on a LinkedIn People page and refresh.");
    }
    setLoading("");
  }

  async function handleDeepScan() {
    const allowed = await canDeepScan();
    if (!allowed) {
      setMessage("Daily deep scan limit reached (30/day).");
      return;
    }

    setLoading("deepscanning");
    try {
      const { signals } = await sendToTab({ type: "parse_profile" });
      await recordDeepScan();
      setProfileSignals(signals);
      setRemaining(await getRemaining());
      setMessage("Signals extracted from visible content.");
    } catch (e) {
      console.warn("[handleDeepScan]", e instanceof Error ? e.message : e);
      setMessage("Could not extract signals. Make sure you're on a LinkedIn profile page.");
    }
    setLoading("");
  }

  async function handleGenerateNote(candidate: ScoredCandidate) {
    const key = candidate.profileUrl;
    setLoading(`note-${key}`);
    try {
      const result = await generateConnectNote({
        contact_name: candidate.name,
        contact_title: candidate.title,
        contact_company: jobInfo?.company || "",
        job_title: jobInfo?.jobTitle || profile?.target_role || "",
        signals: candidate.reasons,
        school: candidate.school,
        mutual_connections: candidate.mutualConnections,
      });
      // Validate response has required fields
      if (!result || typeof result.direct !== "string" || typeof result.warm !== "string") {
        setMessage("Note generation returned incomplete data. Try again.");
        setLoading("");
        return;
      }
      setNotes((prev) => ({ ...prev, [key]: result }));
    } catch (e) {
      console.warn("[handleGenerateNote]", e instanceof Error ? e.message : e);
      setMessage("Failed to generate note. Check your connection.");
    }
    setLoading("");
  }

  async function syncTrackedFromDB(candidateUrls: string[]) {
    try {
      const result = await getContacts();
      if (result?.contacts) {
        const dbUrls = new Set(
          result.contacts
            .map((c: { linkedin_url?: string }) => c.linkedin_url)
            .filter(Boolean)
        );
        setTracked(new Set(candidateUrls.filter((url) => dbUrls.has(url))));
      }
    } catch (e) {
      console.warn("[syncTrackedFromDB]", e);
    }
  }

  async function handleTrack(candidate: ScoredCandidate) {
    try {
      await createContact({
        name: candidate.name,
        company: jobInfo?.company || "",
        role: candidate.title,
        linkedin_url: candidate.profileUrl,
        job_title: jobInfo?.jobTitle || "",
        job_url: jobInfo?.jobUrl || "",
        status: "draft",
      });
      setTracked((prev) => new Set(prev).add(candidate.profileUrl));
      showTemporaryMessage(`Tracked ${candidate.name}!`, 3000);
    } catch (e) {
      console.warn("[handleTrack]", e instanceof Error ? e.message : e);
      setMessage("Failed to track. Check your connection.");
    }
  }

  function copyText(text: string) {
    navigator.clipboard.writeText(text);
    showTemporaryMessage("Copied!", 2000);
  }

  return (
    <div style={S.container}>
      {/* Header */}
      <div style={S.header}>
        <strong style={{ fontSize: 15 }}>AI Referral Navigator</strong>
        {authed && (
          <span onClick={handleSignOut} style={S.link}>
            Sign Out
          </span>
        )}
      </div>

      {/* Auth */}
      {!authed ? (
        <div style={S.section}>
          <p style={S.muted}>Sign in to get started</p>
          {authError && <p style={S.error}>{authError}</p>}
          <input
            type="email"
            placeholder="Email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            style={S.input}
          />
          <input
            type="password"
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={S.input}
            onKeyDown={(e) => e.key === "Enter" && handleSignIn()}
          />
          <button onClick={handleSignIn} style={S.primaryBtn}>
            Sign In
          </button>
        </div>
      ) : (
        <>
          {/* Status bar */}
          <div style={{ ...S.section, paddingBottom: 0 }}>
            <p style={{ ...S.muted, fontSize: 10 }}>
              {profile?.school
                ? `School: ${profile.school} · `
                : "No school set · "}
              Deep scans: {remaining}
            </p>
          </div>

          {/* Message */}
          {message && <div style={S.toast}>{message}</div>}

          {/* ===== JOB PAGE ===== */}
          {pageType === "job" && (
            <div style={S.section}>
              {jobInfo && strategy && outreachAngles ? (
                <>
                  {/* Job Snapshot — compact */}
                  <div style={S.card}>
                    <div style={S.cardLabel}>JOB SNAPSHOT</div>
                    <p style={{ margin: "0 0 2px", fontWeight: 700, fontSize: 14, color: "#111" }}>
                      {jobInfo.jobTitle}
                    </p>
                    <p style={{ margin: "0 0 6px", fontSize: 13, fontWeight: 500 }}>
                      {jobInfo.companyUrl ? (
                        <span
                          onClick={() => chrome.tabs.create({ url: jobInfo.companyUrl })}
                          style={{ color: "#2563eb", cursor: "pointer" }}
                        >
                          {jobInfo.company}
                        </span>
                      ) : (
                        <span style={{ color: "#2563eb" }}>{jobInfo.company}</span>
                      )}
                    </p>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                      {jobInfo.location && <span style={S.metaTag}>{jobInfo.location}</span>}
                      {jobInfo.postedTime && <span style={S.metaTag}>{jobInfo.postedTime}</span>}
                      {jobInfo.salary && (
                        <span style={{ ...S.metaTag, background: "#dcfce7", color: "#166534" }}>
                          {jobInfo.salary}
                        </span>
                      )}
                      {jobInfo.employmentType && <span style={S.metaTag}>{jobInfo.employmentType}</span>}
                      {jobInfo.workType && <span style={S.metaTag}>{jobInfo.workType}</span>}
                    </div>
                  </div>

                  {/* Referral Strategy — 3 tiers, ranked by relationship */}
                  <div style={S.card}>
                    <div style={S.cardLabel}>REFERRAL STRATEGY</div>

                    {/* Alumni awareness */}
                    {strategy.alumniNote && (
                      <div style={S.alumniNote}>{strategy.alumniNote}</div>
                    )}

                    {/* Primary */}
                    <p style={S.tierHeadingGreen}>
                      Primary targets
                      <span style={S.tierQualifier}> (ranked by relationship strength)</span>
                    </p>
                    <p style={S.tierSubtext}>Higher reply rate, good conversion</p>
                    <ul style={S.bulletList}>
                      {strategy.primary.map((t, i) => (
                        <li key={i}>{t}</li>
                      ))}
                    </ul>

                    {/* Secondary */}
                    <p style={S.tierHeadingAmber}>Secondary targets</p>
                    <p style={S.tierSubtext}>Situational — process acceleration</p>
                    <ul style={S.bulletList}>
                      {strategy.secondary.map((t, i) => (
                        <li key={i}>{t}</li>
                      ))}
                    </ul>

                    {/* High-impact bets */}
                    <p style={S.tierHeadingBlue}>High-impact bets</p>
                    <p style={S.tierSubtext}>Lower reply, higher leverage — use sparingly</p>
                    <ul style={S.bulletList}>
                      {strategy.highImpact.map((t, i) => (
                        <li key={i}>{t}</li>
                      ))}
                    </ul>

                    {/* Strategy note */}
                    <p style={S.strategyNote}>{strategy.note}</p>
                  </div>

                  {/* Search Plan Preview — expandable clusters */}
                  {searchPreview.length > 0 && (
                    <div style={S.card}>
                      <div style={S.cardLabel}>
                        SEARCH PLAN · {searchPreview.reduce((n, s) => n + s.queries.length, 0)} queries
                      </div>
                      {searchPreview.map((step, i) => {
                        const hasCluster = step.queries.length > 1;
                        const isExpanded = expandedSteps.has(i);
                        return (
                          <div key={i} style={{ padding: "3px 0" }}>
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 6,
                                cursor: hasCluster ? "pointer" : "default",
                              }}
                              onClick={() => hasCluster && toggleStepExpand(i)}
                            >
                              <span style={S.stepBadge}>{i + 1}</span>
                              <span style={{ fontSize: 12, fontWeight: 600, color: "#111" }}>
                                {step.label}
                              </span>
                              {hasCluster ? (
                                <span style={{ fontSize: 10, color: "#6b7280" }}>
                                  {isExpanded ? "▾" : "▸"} {step.queries.length} queries
                                </span>
                              ) : (
                                <span style={{ fontSize: 11, color: "#6b7280" }}>
                                  "{step.queries[0]}"
                                </span>
                              )}
                              <span style={{
                                fontSize: 10,
                                color: "#9ca3af",
                                marginLeft: "auto",
                                whiteSpace: "nowrap" as const,
                              }}>
                                {step.reason}
                              </span>
                            </div>
                            {hasCluster && isExpanded && (
                              <div style={{ paddingLeft: 26, marginTop: 2 }}>
                                {step.queries.map((q, j) => (
                                  <div key={j} style={{ fontSize: 11, color: "#374151", padding: "1px 0" }}>
                                    <span style={{ color: "#9ca3af", marginRight: 4 }}>·</span>
                                    "{q}"
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Key skills tags (compact) */}
                  {jobInfo.keySkills.length > 0 && (
                    <div style={S.card}>
                      <div style={S.cardLabel}>KEY SKILLS</div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                        {jobInfo.keySkills.map((skill, i) => (
                          <span key={i} style={S.skillTag}>
                            {skill}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Collapsed JD — hidden by default */}
                  {jobInfo.description && (
                    <div style={{ ...S.card, background: "#fafafa" }}>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                        }}
                      >
                        <span style={S.cardLabel}>JOB DESCRIPTION</span>
                        <button
                          onClick={() => setJdExpanded(!jdExpanded)}
                          style={S.copyBtn}
                        >
                          {jdExpanded ? "Hide" : "View JD"}
                        </button>
                      </div>
                      {jdExpanded && (
                        <p
                          style={{
                            margin: "6px 0 0",
                            fontSize: 11,
                            lineHeight: "1.5",
                            color: "#374151",
                            whiteSpace: "pre-wrap",
                            maxHeight: 300,
                            overflow: "auto",
                          }}
                        >
                          {jobInfo.description.slice(0, 1500)}
                          {jobInfo.description.length > 1500 && "…"}
                        </p>
                      )}
                    </div>
                  )}
                </>
              ) : (
                /* Skeleton loading */
                <>
                  <div style={{ ...S.card, minHeight: 56 }}>
                    <div style={S.skeleton} />
                    <div style={{ ...S.skeleton, width: "55%", marginTop: 6 }} />
                    <div style={{ ...S.skeleton, width: "40%", marginTop: 6 }} />
                  </div>
                  <div style={{ ...S.card, minHeight: 72 }}>
                    <div style={S.skeleton} />
                    <div style={{ ...S.skeleton, width: "90%", marginTop: 6 }} />
                    <div style={{ ...S.skeleton, width: "70%", marginTop: 6 }} />
                    <div style={{ ...S.skeleton, width: "80%", marginTop: 6 }} />
                  </div>
                  <div style={{ ...S.card, minHeight: 48 }}>
                    <div style={S.skeleton} />
                    <div style={{ ...S.skeleton, width: "85%", marginTop: 6 }} />
                  </div>
                </>
              )}
            </div>
          )}

          {/* Sticky CTA for job page */}
          {pageType === "job" && jobInfo && (
            <div style={S.stickyCta}>
              <button
                onClick={candidates.length > 0 ? handleNewSearch : handleStartAutomation}
                disabled={loading === "finding" || automationRunning}
                style={S.ctaBtn}
              >
                {loading === "finding"
                  ? "Finding…"
                  : automationRunning
                    ? "Running..."
                    : candidates.length > 0
                      ? "New Search"
                      : "Find Referrals (Auto)"}
              </button>
            </div>
          )}

          {/* ===== AUTOMATION PROGRESS ===== */}
          {automationRunning && automationProgress && (
            <div style={S.section}>
              <div style={S.card}>
                <div style={S.cardLabel}>AUTOMATION RUNNING</div>
                <div style={{ marginBottom: 6 }}>
                  <div style={{ height: 4, background: "#e5e7eb", borderRadius: 2, overflow: "hidden" }}>
                    <div
                      style={{
                        height: "100%",
                        width: `${(automationProgress.queryIndex / automationProgress.totalQueries) * 100}%`,
                        background: "#2563eb",
                        borderRadius: 2,
                        transition: "width 0.3s ease",
                      }}
                    />
                  </div>
                </div>
                <p style={{ fontSize: 12, margin: "4px 0", color: "#374151" }}>
                  Query {automationProgress.queryIndex}/{automationProgress.totalQueries}
                </p>
                <p style={{ fontSize: 11, color: "#6b7280", margin: "2px 0" }}>
                  {automationProgress.status}
                </p>
                <p style={{ fontSize: 11, color: "#166534", margin: "2px 0" }}>
                  {automationProgress.candidatesFound} candidates found
                </p>
                <button
                  onClick={() => { automationAbortRef.current = true; }}
                  style={{ ...S.smallBtn, marginTop: 6, color: "#dc2626", borderColor: "#fca5a5" }}
                >
                  Stop
                </button>
              </div>
            </div>
          )}

          {/* ===== PEOPLE PAGE ===== */}
          {pageType === "people" && !automationRunning && (
            <div style={S.section}>
              {jobInfo && (
                <div style={{ ...S.card, background: "#eff6ff", borderColor: "#bfdbfe" }}>
                  <p style={{ margin: 0, fontSize: 11, color: "#1e40af" }}>
                    Searching for referrals: <strong>{jobInfo.jobTitle}</strong> at {jobInfo.company}
                  </p>
                </div>
              )}

              {/* Search Plan Checklist — cluster-aware */}
              {searchPlan.length > 0 && (
                <div style={S.card}>
                  <div style={S.cardLabel}>
                    SEARCH PLAN · Step {stepIndex + 1} of {searchPlan.length}
                    {searchPlan[stepIndex]?.queries.length > 1 &&
                      ` · Query ${subIndex + 1}/${searchPlan[stepIndex].queries.length}`}
                  </div>
                  {searchPlan.map((step, i) => {
                    const isDone = i < stepIndex;
                    const isActive = i === stepIndex;
                    return (
                      <div key={i} style={{ opacity: isDone ? 0.5 : 1, padding: "2px 0" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <span style={{ fontSize: 12, width: 16, textAlign: "center" }}>
                            {isDone ? "✓" : isActive ? "→" : "○"}
                          </span>
                          <span
                            style={{
                              fontSize: 12,
                              fontWeight: isActive ? 600 : 400,
                              color: isActive ? "#111" : "#6b7280",
                              flex: 1,
                            }}
                          >
                            {step.label}
                            {step.queries.length === 1 && (
                              <span style={{ fontWeight: 400, color: "#9ca3af", marginLeft: 4 }}>
                                "{step.queries[0]}"
                              </span>
                            )}
                          </span>
                        </div>
                        {/* Show sub-queries for active cluster steps */}
                        {isActive && step.queries.length > 1 && (
                          <div style={{ paddingLeft: 22, marginTop: 2 }}>
                            {step.queries.map((q, j) => (
                              <div
                                key={j}
                                style={{
                                  fontSize: 11,
                                  padding: "1px 0",
                                  color: j === subIndex ? "#2563eb" : j < subIndex ? "#9ca3af" : "#374151",
                                  fontWeight: j === subIndex ? 600 : 400,
                                }}
                              >
                                <span style={{ marginRight: 4 }}>
                                  {j < subIndex ? "✓" : j === subIndex ? "→" : "·"}
                                </span>
                                "{q}"
                              </div>
                            ))}
                          </div>
                        )}
                        {/* Show completed cluster summary */}
                        {isDone && step.queries.length > 1 && (
                          <div style={{ paddingLeft: 22 }}>
                            <span style={{ fontSize: 10, color: "#9ca3af" }}>
                              {step.queries.length} queries completed
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* Step actions */}
                  <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                    {stepIndex < searchPlan.length - 1 || subIndex < searchPlan[stepIndex]?.queries.length - 1 ? (
                      <>
                        <button onClick={handleNextSearch} style={S.stepBtn}>
                          Next Query →
                        </button>
                        <button
                          onClick={handleSkipStep}
                          style={{ ...S.stepBtn, background: "#fff", color: "#6b7280" }}
                        >
                          Skip Step
                        </button>
                      </>
                    ) : (
                      <p style={{ ...S.muted, fontSize: 10, margin: "0" }}>
                        All steps covered.
                      </p>
                    )}
                  </div>
                </div>
              )}

              <button onClick={handleScanPeople} disabled={loading === "scanning"} style={S.primaryBtn}>
                {loading === "scanning" ? "Scanning..." : "Scan Visible People"}
              </button>
            </div>
          )}

          {/* ===== PROFILE PAGE ===== */}
          {pageType === "profile" && (
            <div style={S.section}>
              <button
                onClick={handleDeepScan}
                disabled={loading === "deepscanning" || remaining <= 0}
                style={S.primaryBtn}
              >
                {loading === "deepscanning" ? "Extracting..." : "Extract Signals"}
              </button>
            </div>
          )}

          {/* ===== UNKNOWN PAGE ===== */}
          {pageType === "unknown" && (
            <div style={S.section}>
              <p style={S.muted}>Navigate to a LinkedIn Job, Company People, or Profile page to get started.</p>
            </div>
          )}

          {/* Profile signals */}
          {profileSignals && (
            <div style={S.card}>
              <div style={S.cardLabel}>SIGNALS EXTRACTED</div>
              {profileSignals.headline && <p style={S.text}>Headline: {profileSignals.headline}</p>}
              {profileSignals.about && <p style={S.text}>About: {profileSignals.about.slice(0, 150)}...</p>}
              {profileSignals.education && <p style={S.text}>Education: {profileSignals.education}</p>}
              {profileSignals.currentRole && <p style={S.text}>Current: {profileSignals.currentRole}</p>}
              {profileSignals.emails.length > 0 && (
                <p style={S.text}>Emails: {profileSignals.emails.join(", ")}</p>
              )}
            </div>
          )}

          {/* Candidates */}
          {candidates.length > 0 && (
            <div style={S.section}>
              <div style={S.cardLabel}>TOP CANDIDATES ({candidates.length})</div>
              {candidates.slice(0, 10).map((c, i) => {
                const isOpen = expandedCandidates.has(i);
                const toggleExpand = () => {
                  setExpandedCandidates((prev) => {
                    const next = new Set(prev);
                    if (next.has(i)) next.delete(i);
                    else {
                      next.add(i);
                      if (!notes[c.profileUrl] && loading !== `note-${c.profileUrl}`) {
                        handleGenerateNote(c);
                      }
                    }
                    return next;
                  });
                };
                return (
                  <div key={i} style={{ ...S.card, cursor: "pointer" }} onClick={toggleExpand}>
                    {/* Header row: name + arrow */}
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <p style={{ margin: 0, fontWeight: 600, fontSize: 13, color: "#111" }}>{c.name}</p>
                      <span style={{ fontSize: 11, color: "#9ca3af" }}>{isOpen ? "\u25BE" : "\u25B8"}</span>
                    </div>
                    {/* Title + AI reason or first scoring reason */}
                    <p style={{ margin: "2px 0 0", fontSize: 12, color: "#6b7280" }}>
                      {shortTitle(c.title)}
                    </p>
                    <p style={{ margin: "2px 0 0", fontSize: 11, color: "#166534" }}>
                      {notes[c.profileUrl]?.reason || c.reasons[0] || ""}
                    </p>
                    {/* View Profile link */}
                    <span
                      onClick={(e) => { e.stopPropagation(); chrome.tabs.create({ url: c.profileUrl }); }}
                      style={{ fontSize: 11, color: "#2563eb", cursor: "pointer", display: "inline-block", marginTop: 3 }}
                    >
                      View Profile
                    </span>

                    {/* Expanded: connection note + track */}
                    {isOpen && (
                      <div
                        style={{ marginTop: 8, borderTop: "1px solid #e5e7eb", paddingTop: 8 }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {loading === `note-${c.profileUrl}` ? (
                          <p style={{ fontSize: 12, color: "#6b7280" }}>Generating note...</p>
                        ) : notes[c.profileUrl] ? (
                          <>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                              <span style={S.cardLabel}>CONNECTION NOTE</span>
                              <button onClick={() => copyText(notes[c.profileUrl].direct)} style={S.copyBtn}>Copy</button>
                            </div>
                            <p style={{ fontSize: 12, margin: 0, lineHeight: "1.5", color: "#374151" }}>
                              {notes[c.profileUrl].direct}
                            </p>
                          </>
                        ) : (
                          <button
                            onClick={() => handleGenerateNote(c)}
                            style={S.smallBtn}
                          >
                            Generate Note
                          </button>
                        )}
                        <div style={{ marginTop: 8 }}>
                          <button
                            onClick={() => handleTrack(c)}
                            disabled={tracked.has(c.profileUrl)}
                            style={S.smallBtn}
                          >
                            {tracked.has(c.profileUrl) ? "Tracked" : "Track"}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

const S: Record<string, React.CSSProperties> = {
  container: {
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    fontSize: 13,
    color: "#1a1a1a",
    background: "#f9fafb",
    minHeight: "100vh",
  },
  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    padding: "12px 16px",
    background: "#fff",
    borderBottom: "1px solid #e5e7eb",
    position: "sticky",
    top: 0,
    zIndex: 1,
  },
  section: { padding: "8px 16px" },
  card: {
    background: "#fff",
    border: "1px solid #e5e7eb",
    borderRadius: 8,
    padding: 10,
    marginBottom: 8,
  },
  cardLabel: {
    fontSize: 10,
    fontWeight: 700,
    textTransform: "uppercase" as const,
    color: "#6b7280",
    marginBottom: 4,
    letterSpacing: "0.5px",
  },
  text: { margin: "4px 0", fontSize: 12, lineHeight: "1.4" },
  muted: { color: "#6b7280", fontSize: 12, margin: "2px 0" },
  error: { color: "#dc2626", fontSize: 12, marginBottom: 4 },
  toast: {
    background: "#dbeafe",
    color: "#1e40af",
    padding: "6px 16px",
    fontSize: 12,
    margin: "0 16px 4px",
    borderRadius: 6,
  },
  input: {
    display: "block",
    width: "100%",
    padding: "8px 10px",
    border: "1px solid #d1d5db",
    borderRadius: 6,
    marginBottom: 6,
    fontSize: 13,
    boxSizing: "border-box" as const,
  },
  primaryBtn: {
    width: "100%",
    padding: "10px 16px",
    background: "#2563eb",
    color: "#fff",
    border: "none",
    borderRadius: 8,
    cursor: "pointer",
    fontSize: 13,
    fontWeight: 600,
    marginBottom: 4,
  },
  smallBtn: {
    padding: "4px 8px",
    fontSize: 11,
    background: "#f3f4f6",
    border: "1px solid #d1d5db",
    borderRadius: 4,
    cursor: "pointer",
  },
  copyBtn: {
    fontSize: 10,
    padding: "1px 6px",
    background: "#eff6ff",
    border: "1px solid #bfdbfe",
    borderRadius: 4,
    cursor: "pointer",
    color: "#2563eb",
  },
  link: { color: "#dc2626", cursor: "pointer", fontSize: 12 },
  score: {
    background: "#dbeafe",
    color: "#1e40af",
    padding: "2px 8px",
    borderRadius: 10,
    fontSize: 11,
    fontWeight: 700,
    whiteSpace: "nowrap" as const,
  },
  tag: {
    background: "#f0fdf4",
    color: "#166534",
    padding: "1px 6px",
    borderRadius: 4,
    fontSize: 10,
  },
  metaTag: {
    background: "#f3f4f6",
    color: "#374151",
    padding: "2px 8px",
    borderRadius: 4,
    fontSize: 11,
    fontWeight: 500,
  },
  skillTag: {
    background: "#eff6ff",
    color: "#1e40af",
    padding: "2px 8px",
    borderRadius: 4,
    fontSize: 11,
    fontWeight: 500,
    border: "1px solid #bfdbfe",
  },
  bulletList: {
    margin: "2px 0 0",
    paddingLeft: 16,
    fontSize: 12,
    lineHeight: "1.6",
    color: "#1f2937",
  },
  alumniNote: {
    margin: "0 0 8px",
    padding: "6px 8px",
    fontSize: 11,
    color: "#1e40af",
    background: "#eff6ff",
    border: "1px solid #bfdbfe",
    borderRadius: 4,
    fontWeight: 500,
    lineHeight: "1.4",
  },
  tierQualifier: {
    fontWeight: 400,
    color: "#6b7280",
    fontSize: 10,
  },
  tierHeadingGreen: {
    margin: "0 0 0",
    fontSize: 11,
    fontWeight: 700,
    color: "#166534",
  },
  tierHeadingAmber: {
    margin: "10px 0 0",
    fontSize: 11,
    fontWeight: 700,
    color: "#92400e",
  },
  tierHeadingBlue: {
    margin: "10px 0 0",
    fontSize: 11,
    fontWeight: 700,
    color: "#1e40af",
  },
  tierSubtext: {
    margin: "0 0 2px",
    fontSize: 10,
    color: "#6b7280",
    fontStyle: "italic" as const,
  },
  strategyNote: {
    margin: "10px 0 0",
    padding: "6px 8px",
    fontSize: 10,
    color: "#374151",
    background: "#f3f4f6",
    borderRadius: 4,
    fontWeight: 500,
  },
  skeleton: {
    height: 12,
    background: "#e5e7eb",
    borderRadius: 4,
    width: "80%",
  },
  stickyCta: {
    position: "sticky" as const,
    bottom: 0,
    padding: "10px 16px 14px",
    background: "#f9fafb",
    borderTop: "1px solid #e5e7eb",
    zIndex: 2,
  },
  ctaBtn: {
    width: "100%",
    padding: "12px 16px",
    background: "#2563eb",
    color: "#fff",
    border: "none",
    borderRadius: 8,
    cursor: "pointer",
    fontSize: 13,
    fontWeight: 700,
    letterSpacing: "0.2px",
  },
  stepBtn: {
    padding: "5px 12px",
    fontSize: 11,
    fontWeight: 600,
    background: "#eff6ff",
    color: "#2563eb",
    border: "1px solid #bfdbfe",
    borderRadius: 5,
    cursor: "pointer",
  },
  stepBadge: {
    fontSize: 10,
    fontWeight: 700,
    color: "#fff",
    background: "#2563eb",
    borderRadius: 10,
    width: 18,
    height: 18,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
};
