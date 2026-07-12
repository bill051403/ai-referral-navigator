// LinkedIn DOM parsers — reads ONLY currently visible content

export type ProfileCard = {
  name: string;
  title: string;
  profileUrl: string;
  school: string;
  mutualConnections: string;
};

export type JobInfo = {
  jobTitle: string;
  company: string;
  companyUrl: string;
  jobUrl: string;
  location: string;
  salary: string;
  workType: string;       // On-site, Hybrid, Remote
  employmentType: string; // Full-time, Part-time, Contract, Intern
  postedTime: string;
  applicants: string;
  description: string;    // Full JD text
  keySkills: string[];    // Extracted skill keywords from JD
};

export type ProfileSignals = {
  headline: string;
  about: string;
  currentRole: string;
  education: string;
  firstExperience: string;
  recentActivity: string;
  emails: string[];
};

// Detect current LinkedIn page type
export function detectPageType(): "job" | "people" | "profile" | "unknown" {
  const url = window.location.href;
  if (/linkedin\.com\/jobs\/(view|collections|search)/.test(url)) return "job";
  if (
    /linkedin\.com\/company\/[^/]+\/people/.test(url) ||
    /linkedin\.com\/search\/results\/people/.test(url) ||
    /linkedin\.com\/school\/[^/]+\/alumni/.test(url)
  )
    return "people";
  if (/linkedin\.com\/in\//.test(url)) return "profile";
  return "unknown";
}

// Parse job page — extracts full job details from visible content
export function parseJobPage(): JobInfo | null {
  // Job title
  const titleEl =
    document.querySelector(".job-details-jobs-unified-top-card__job-title h1") ||
    document.querySelector(".jobs-unified-top-card__job-title") ||
    document.querySelector("h1.t-24") ||
    document.querySelector(".top-card-layout__title") ||
    document.querySelector("h1");

  if (!titleEl) return null;

  // Company name + link
  const companyLinkEl =
    (document.querySelector(
      ".job-details-jobs-unified-top-card__company-name a"
    ) as HTMLAnchorElement) ||
    (document.querySelector(
      ".jobs-unified-top-card__company-name a"
    ) as HTMLAnchorElement) ||
    (document.querySelector(
      "a[data-tracking-control-name*='company']"
    ) as HTMLAnchorElement);

  const companyTextEl =
    companyLinkEl ||
    document.querySelector(".job-details-jobs-unified-top-card__company-name") ||
    document.querySelector(".jobs-unified-top-card__company-name");

  // Location — usually in the top card metadata line
  const topCardText =
    document.querySelector(".job-details-jobs-unified-top-card__primary-description-container")?.textContent ||
    document.querySelector(".jobs-unified-top-card__subtitle-primary-grouping")?.textContent ||
    "";
  // Location is typically the first segment: "New York, NY · 1 hour ago · 5 applicants"
  const metaParts = topCardText.split("·").map((s) => s.trim()).filter(Boolean);
  const location = metaParts[0] || "";
  const postedTime = metaParts.find((p) => /ago|hour|day|week|minute|just now/i.test(p)) || "";
  const applicants = metaParts.find((p) => /applicant|people|click/i.test(p)) || "";

  // Tags: salary, work type, employment type — from the pill/badge elements
  const tagEls = document.querySelectorAll(
    ".job-details-jobs-unified-top-card__job-insight span, " +
    ".jobs-unified-top-card__workplace-type, " +
    ".ui-label, " +
    ".job-details-fit-level-preferences span"
  );
  let salary = "";
  let workType = "";
  let employmentType = "";

  tagEls.forEach((el) => {
    const txt = el.textContent?.trim() || "";
    if (/\$|salary|\/yr|\/hr|K\/yr/i.test(txt) && !salary) {
      salary = txt;
    } else if (/on-site|hybrid|remote/i.test(txt) && !workType) {
      workType = txt.replace(/^✓\s*/, "");
    } else if (/full-time|part-time|contract|internship|temporary/i.test(txt) && !employmentType) {
      employmentType = txt.replace(/^✓\s*/, "");
    }
  });

  // Also check the list items with checkmarks that LinkedIn renders
  const insightItems = document.querySelectorAll(
    ".job-details-jobs-unified-top-card__job-insight-view-model-secondary, " +
    "li.job-details-jobs-unified-top-card__job-insight"
  );
  insightItems.forEach((el) => {
    const txt = el.textContent?.trim() || "";
    if (/\$/.test(txt) && !salary) salary = txt;
    if (/on-site|hybrid|remote/i.test(txt) && !workType) workType = txt;
    if (/full-time|part-time|contract|internship/i.test(txt) && !employmentType) employmentType = txt;
  });

  // Job description — the full JD text
  const descEl =
    document.querySelector("#job-details > div") ||
    document.querySelector(".jobs-description__content") ||
    document.querySelector(".jobs-description-content") ||
    document.querySelector("[class*='jobs-description']") ||
    document.querySelector(".jobs-box__html-content");
  const description = descEl?.textContent?.trim().slice(0, 3000) || "";

  // Extract key skills/keywords from description
  const keySkills = extractSkillsFromJD(description);

  return {
    jobTitle: titleEl.textContent?.trim() || "",
    company: companyTextEl?.textContent?.trim() || "",
    companyUrl: companyLinkEl?.href || "",
    jobUrl: window.location.href,
    location,
    salary,
    workType,
    employmentType,
    postedTime,
    applicants,
    description,
    keySkills,
  };
}

// Extract skill keywords from JD text
function extractSkillsFromJD(jd: string): string[] {
  if (!jd) return [];
  const jdLower = jd.toLowerCase();

  // Common skill categories to look for
  const skillPatterns = [
    // Technical
    "excel", "sql", "python", "r", "tableau", "power bi", "sap", "erp",
    "quickbooks", "salesforce", "jira", "javascript", "typescript", "java",
    "c\\+\\+", "react", "node\\.js", "aws", "azure", "gcp", "docker",
    "kubernetes", "git", "html", "css", "figma", "photoshop",
    // Finance/Accounting
    "gaap", "ifrs", "cpa", "cfa", "financial modeling", "budgeting",
    "forecasting", "accounts payable", "accounts receivable", "reconciliation",
    "audit", "tax", "payroll", "bookkeeping", "cost accounting",
    // Business
    "project management", "data analysis", "data entry", "communication",
    "presentation", "leadership", "problem solving", "team management",
    "strategic planning", "stakeholder management", "agile", "scrum",
    // Soft skills
    "detail-oriented", "analytical", "organizational", "multitasking",
    "time management", "critical thinking", "negotiation",
  ];

  const found: string[] = [];
  for (const pattern of skillPatterns) {
    const regex = new RegExp(`\\b${pattern}\\b`, "i");
    if (regex.test(jdLower) && found.length < 12) {
      // Capitalize nicely
      const match = jd.match(new RegExp(`\\b${pattern}\\b`, "i"));
      if (match) found.push(match[0]);
    }
  }

  return [...new Set(found)];
}

// Get company People page URL from job page
export function getCompanyPeopleUrl(): string | null {
  // Find company link on job page
  const companyLink =
    (document.querySelector(
      ".job-details-jobs-unified-top-card__company-name a"
    ) as HTMLAnchorElement) ||
    (document.querySelector(
      ".jobs-unified-top-card__company-name a"
    ) as HTMLAnchorElement) ||
    (document.querySelector(
      "a[data-tracking-control-name*='company']"
    ) as HTMLAnchorElement);

  if (companyLink?.href) {
    // Extract company slug — handle hrefs like /company/rabobank/life/default/
    const match = companyLink.href.match(/linkedin\.com\/company\/([^/?#]+)/);
    if (match) {
      return `https://www.linkedin.com/company/${match[1]}/people/`;
    }
  }

  return null;
}

// Extract LinkedIn numeric company ID from the current page DOM
export function extractCompanyId(): string | null {
  // Strategy 1: data-urn attributes containing fsd_company
  const urnEl = document.querySelector('[data-urn*="fsd_company:"]');
  if (urnEl) {
    const urn = urnEl.getAttribute("data-urn") || "";
    const match = urn.match(/fsd_company:(\d+)/);
    if (match) return match[1];
  }

  // Strategy 2: Search page source for company ID patterns (check first 200KB)
  const html = document.documentElement.innerHTML.slice(0, 200000);
  const patterns = [
    /"companyId":(\d+)/,
    /fsd_company:(\d+)/,
    /urn:li:company:(\d+)/,
    /"objectUrn":"urn:li:company:(\d+)"/,
    /"entityUrn":"urn:li:fs_normalized_company:(\d+)"/,
    /"companyUrn":"urn:li:fsd_company:(\d+)"/,
  ];
  for (const pat of patterns) {
    const m = pat.exec(html);
    if (m) return m[1];
  }

  // Strategy 3: Check meta tags or script tags
  const scripts = document.querySelectorAll('script[type="application/ld+json"], code[id*="bpr-guid"]');
  for (const script of scripts) {
    const text = script.textContent || "";
    const m = text.match(/fsd_company:(\d+)|"companyId":(\d+)/);
    if (m) return m[1] || m[2];
  }

  // Strategy 4: Check <meta> and <link> tags for company identifiers
  const metas = document.querySelectorAll('meta[content*="company:"], link[href*="/company/"]');
  for (const meta of metas) {
    const content = meta.getAttribute("content") || meta.getAttribute("href") || "";
    const m = content.match(/company:(\d+)/);
    if (m) return m[1];
  }

  return null;
}

// Find the "People you may know" or "School alumni" section container
function findPymkSection(root: Element): Element | null {
  // Search broader set of elements — LinkedIn may use span, div, or heading for section titles
  const candidates = root.querySelectorAll("h2, h3, h4, span, div, [class*='heading'], [class*='title']");
  for (const h of candidates) {
    // Match both "People you may know" and "School alumni that work here"
    if (!/People you may know|School alumni/i.test(h.textContent || "")) continue;
    // Avoid matching on huge containers whose textContent happens to contain the phrase
    if ((h.textContent || "").length > 200) continue;

    // Walk up to find the section/container that wraps the heading + cards
    let section: Element | null = h;
    for (let i = 0; i < 5; i++) {
      section = section?.parentElement || null;
      if (!section) break;
      if (section.querySelectorAll('a[href*="/in/"]').length >= 1) {
        return section;
      }
    }
  }
  return null;
}

// Parse People page visible profile cards
// Covers: Company People page grid cards, "People you may know" cards, Search results
export function parsePeopleCards(): ProfileCard[] {
  const cards: ProfileCard[] = [];
  const seen = new Set<string>();

  const mainEl = document.querySelector('main') || document.body;
  const cardContainers = new Set<Element>();

  // Strategy 0: Find "People you may know" or "School alumni" section first
  const pymkSection = findPymkSection(mainEl);
  console.log("[AI-Nav] parsePeopleCards called, URL:", window.location.href);
  console.log("[AI-Nav] Strategy 0: PYMK section", pymkSection ? "FOUND" : "not found");
  if (pymkSection) {
    const pymkLinks = pymkSection.querySelectorAll('a[href*="/in/"]');
    console.log("[AI-Nav] Strategy 0: /in/ links in section:", pymkLinks.length);
    pymkLinks.forEach((link) => {
      // Walk up to find individual card container (with Connect/Message button)
      let el: Element | null = link;
      for (let i = 0; i < 10; i++) {
        el = el?.parentElement || null;
        if (!el || el === pymkSection) break;
        const hasButton = el.querySelector(
          'button, [data-control-name*="connect"], [data-control-name*="message"]'
        );
        if (hasButton && el.querySelector('a[href*="/in/"]')) {
          cardContainers.add(el);
          break;
        }
      }
      // Fallback: use closest li or card-like container
      if (cardContainers.size === 0 || !link.closest('[data-added]')) {
        const container = link.closest("li") || link.closest('[class*="card"]');
        if (container && pymkSection.contains(container)) {
          cardContainers.add(container);
        }
      }
    });
  }

  // Strategy 1: Company People page grid cards + Search results
  // Note: LinkedIn uses BEM naming — actual class is org-people-profile-card__profile-card-spacing
  // so we use [class*=] contains selector instead of exact .org-people-profile-card
  if (cardContainers.size === 0) {
    mainEl
      .querySelectorAll(
        'li[class*="org-people-profile-card"], ' +
        'li.reusable-search__result-container, ' +
        'li.org-people-profiles-module__profile-item, ' +
        'div[data-view-name="search-entity-result-universal-template"], ' +
        '[class*="entity-result"]'
      )
      .forEach((el) => {
        if (el.querySelector('a[href*="/in/"]')) {
          cardContainers.add(el);
        }
      });
    if (cardContainers.size > 0) {
      console.log("[AI-Nav] Strategy 1: found", cardContainers.size, "cards");
    }
  }

  // Strategy 2: Button heuristic — walk up from profile links to find card containers
  if (cardContainers.size === 0) {
    const allLinks = mainEl.querySelectorAll('a[href*="/in/"]');
    allLinks.forEach((link) => {
      if (link.closest('[class*="msg-overlay"], [class*="msg-convo"]')) return;
      if (link.closest('.scaffold-layout__aside, [class*="similar-pages"]')) return;
      // Skip "follows this page" type links (not real profile cards)
      const parentText = link.parentElement?.textContent || "";
      if (/follows this page/i.test(parentText) && parentText.length < 100) return;

      let el: Element | null = link;
      for (let i = 0; i < 10; i++) {
        el = el?.parentElement || null;
        if (!el) break;
        const hasButton = el.querySelector(
          'button, [data-control-name*="connect"], [data-control-name*="message"]'
        );
        if (hasButton && el.querySelector('a[href*="/in/"]')) {
          cardContainers.add(el);
          break;
        }
      }
    });
  }

  // Strategy 3: Known class selectors (broader)
  if (cardContainers.size === 0) {
    mainEl
      .querySelectorAll(
        'section.artdeco-card, .scaffold-finite-scroll__content > div > div, ' +
        '[data-view-name="profile-component"], ' +
        '[class*="org-people-profile-card"], ' +
        '[class*="discover-entity-type-card"], [class*="discover-entity-card"], ' +
        '[class*="pymk"], li[class*="pvs-list"], ' +
        '[class*="entity-result"]'
      )
      .forEach((el) => {
        if (el.querySelector('a[href*="/in/"]')) {
          cardContainers.add(el);
        }
      });
    if (cardContainers.size > 0) {
      console.log("[AI-Nav] Strategy 3: found", cardContainers.size, "cards");
    }
  }

  // Strategy 4: Generic fallback — closest li or card container
  if (cardContainers.size === 0) {
    const allLinks = mainEl.querySelectorAll('a[href*="/in/"]');
    allLinks.forEach((link) => {
      if (link.closest('[class*="msg-overlay"], [class*="msg-convo"]')) return;
      if (link.closest('.scaffold-layout__aside, [class*="similar-pages"]')) return;
      const parentText = link.parentElement?.textContent || "";
      if (/follows this page/i.test(parentText) && parentText.length < 100) return;

      const container =
        link.closest("li") ||
        link.closest('[class*="card"]') ||
        link.closest("section") ||
        link.parentElement?.parentElement?.parentElement;
      if (container) cardContainers.add(container);
    });
  }

  console.log("[AI-Nav] Total card containers found:", cardContainers.size);
  if (cardContainers.size === 0) {
    // Diagnostic: dump what we can find
    const allInLinks = mainEl.querySelectorAll('a[href*="/in/"]');
    console.log("[AI-Nav] DIAGNOSTIC: /in/ links on page:", allInLinks.length);
    const firstChildren = Array.from(mainEl.children).slice(0, 5)
      .map(c => `${c.tagName}.${Array.from(c.classList).slice(0, 2).join(".")}`);
    console.log("[AI-Nav] DIAGNOSTIC: main children:", firstChildren);
  }

  cardContainers.forEach((card) => {
    const linkEl = card.querySelector('a[href*="/in/"]') as HTMLAnchorElement;
    if (!linkEl) return;

    const href = linkEl.href || linkEl.getAttribute("href") || "";
    const profileUrl = href.startsWith("http")
      ? href.split("?")[0]
      : `https://www.linkedin.com${href}`.split("?")[0];

    if (seen.has(profileUrl)) return;
    seen.add(profileUrl);

    // Extract name: usually the bold text or link text, excluding degree (· 2nd, · 3rd)
    let name = "";
    // Try aria-hidden spans (LinkedIn's common pattern)
    const nameSpan = linkEl.querySelector("span[aria-hidden='true']");
    if (nameSpan) {
      name = nameSpan.textContent?.trim() || "";
    }
    if (!name) {
      // Fallback: link text, cleaned up
      name = linkEl.textContent?.trim().split("\n")[0]?.trim() || "";
    }
    // Remove degree indicators
    name = name.replace(/\s*[·•]\s*(1st|2nd|3rd\+?|[\d]+th).*$/, "").trim();
    if (!name || name.length < 2) return;

    // Extract title/headline — text near the name but not the name itself
    const allText = card.textContent || "";
    const lines = allText
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && l !== name && !l.match(/^(Connect|Message|Follow|Pending)$/i));

    // Title is usually the line after the name
    let title = "";
    let school = "";
    let mutualConnections = "";

    for (const line of lines) {
      if (line.includes("mutual connection") || line.includes("mutual")) {
        mutualConnections = line;
        continue;
      }
      if ((line.includes("·") || line.includes("•")) && (line.includes("1st") || line.includes("2nd") || line.includes("3rd"))) {
        continue; // skip degree line
      }
      // Skip standalone degree indicators (e.g. "1st", "2nd", "3rd+", "3rd")
      if (/^(1st|2nd|3rd\+?|[\d]+th)\s*$/i.test(line)) {
        continue;
      }
      if (!title && line !== name && line.length > 3 && !line.match(/^(Connect|Message|Follow|Pending|\d+)$/i)) {
        title = line;
      }
    }

    // Check if title looks like a school name
    const schoolPatterns = /university|college|institute|school of|graduate|alumni|bachelor|master|mba/i;
    if (schoolPatterns.test(title)) {
      school = title;
    }

    cards.push({ name, title, profileUrl, school, mutualConnections });
  });

  return cards;
}

// Score a candidate
export function scoreCandidate(
  card: ProfileCard,
  userSchool: string,
  jobKeywords: string[]
): { score: number; reasons: string[] } {
  let score = 0;
  const reasons: string[] = [];

  const titleLower = card.title.toLowerCase();
  const allTextLower = `${card.title} ${card.school} ${card.mutualConnections}`.toLowerCase();

  // +30 school match
  if (
    userSchool &&
    (allTextLower.includes(userSchool.toLowerCase()) ||
      card.school.toLowerCase().includes(userSchool.toLowerCase()))
  ) {
    score += 30;
    reasons.push("Same school");
  }

  // +20 keyword match
  const hasKeyword = jobKeywords.some(
    (kw) => kw.length > 2 && titleLower.includes(kw.toLowerCase())
  );
  if (hasKeyword) {
    score += 20;
    reasons.push("Title matches job keywords");
  }

  // +15 junior
  const juniorTerms = ["intern", "analyst", "associate", "junior", "entry", "coordinator"];
  if (juniorTerms.some((t) => titleLower.includes(t))) {
    score += 15;
    reasons.push("Junior level (more likely to help)");
  }

  // +10 mutual connections
  if (card.mutualConnections && /mutual/i.test(card.mutualConnections)) {
    score += 10;
    reasons.push("Has mutual connections");
  }

  // -20 senior
  const seniorTerms = [
    "director",
    "vp",
    "vice president",
    "head of",
    "principal",
    "chief",
    "c-suite",
    "president",
    "svp",
    "evp",
  ];
  if (seniorTerms.some((t) => titleLower.includes(t))) {
    score -= 20;
    reasons.push("Senior (less likely to respond)");
  }

  return { score, reasons };
}

// Parse profile page for deep scan
export function parseProfilePage(): ProfileSignals {
  const headline =
    document.querySelector(".text-body-medium.break-words")?.textContent?.trim() ||
    document.querySelector("h2.mt1")?.textContent?.trim() ||
    document.querySelector("section.pv-top-card .text-body-medium")?.textContent?.trim() ||
    "";

  const aboutSection =
    document.querySelector("#about ~ .display-flex .inline-show-more-text") ||
    document.querySelector("#about")?.parentElement?.querySelector(".inline-show-more-text") ||
    document.querySelector("#about")?.closest("section")?.querySelector(".full-width") ||
    document.querySelector('[class*="about"] .inline-show-more-text');
  const about = aboutSection?.textContent?.trim() || "";

  // Current role
  const expSection =
    document.querySelector("#experience ~ .pvs-list__outer-container") ||
    document.querySelector("#experience")?.parentElement?.querySelector(".pvs-list__outer-container");
  const firstExp = expSection?.querySelector("li");
  const currentRole = firstExp?.textContent?.trim().slice(0, 200) || "";

  // Education
  const eduSection =
    document.querySelector("#education ~ .pvs-list__outer-container") ||
    document.querySelector("#education")?.parentElement?.querySelector(".pvs-list__outer-container");
  const eduFirst = eduSection?.querySelector("li");
  const education = eduFirst?.textContent?.trim().slice(0, 200) || "";

  const firstExperience = currentRole;

  // Recent activity
  const activitySection = document.querySelector(
    "#recent-activity-section-v2, [class*='recent-activity']"
  );
  const recentActivity =
    activitySection
      ?.querySelector("[class*='description'], [class*='update']")
      ?.textContent?.trim()
      .slice(0, 200) || "";

  // Extract emails from visible page text
  const bodyText = document.body.innerText || "";
  const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  const emails = [...new Set(bodyText.match(emailRegex) || [])].filter(
    (e) => !e.includes("linkedin.com") && !e.includes("example.com")
  );

  return { headline, about, currentRole, education, firstExperience, recentActivity, emails };
}
