// Lightweight content script: parses LinkedIn DOM and responds to side panel messages

import type { PlasmoCSConfig } from "plasmo";
import {
  detectPageType,
  parseJobPage,
  parsePeopleCards,
  parseProfilePage,
  getCompanyPeopleUrl,
  extractCompanyId,
} from "../linkedin-parsers";

export const config: PlasmoCSConfig = {
  matches: ["https://www.linkedin.com/*"],
  run_at: "document_idle",
};

// Listen for messages from the side panel
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  switch (msg.type) {
    case "detect_page":
      sendResponse({ pageType: detectPageType() });
      break;

    case "parse_job":
      sendResponse({ jobInfo: parseJobPage() });
      break;

    case "get_company_people_url":
      sendResponse({ url: getCompanyPeopleUrl() });
      break;

    case "get_company_id":
      sendResponse({ companyId: extractCompanyId() });
      break;

    case "scan_people":
      sendResponse({ cards: parsePeopleCards() });
      break;

    case "parse_profile":
      sendResponse({ signals: parseProfilePage() });
      break;

    case "navigate":
      window.location.href = msg.url;
      sendResponse({ ok: true });
      break;

    case "get_current_url":
      sendResponse({ url: window.location.href });
      break;

    case "wait_for_people_results": {
      const timeout = (msg.timeout as number) || 8000;
      waitForPeopleResults(timeout).then((result) => sendResponse(result));
      return true; // async
    }

    case "check_captcha": {
      const hasCaptcha =
        !!document.querySelector(
          'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="funcaptcha"], #captcha-challenge'
        ) ||
        /verify you('re| are) (a )?human/i.test(
          document.body.innerText?.slice(0, 500) || ""
        );
      sendResponse({ captcha: hasCaptcha });
      break;
    }

    default:
      sendResponse({ error: "unknown message type" });
  }
  return true; // keep channel open for async response
});

// Poll DOM until People page results are visible or empty
function waitForPeopleResults(
  timeout: number
): Promise<{ ready: boolean; empty: boolean }> {
  return new Promise((resolve) => {
    const start = Date.now();
    let scrollCount = 0;
    const maxScrolls = 3;

    function check(): { ready: boolean; empty: boolean } | null {
      const bodyText = document.body.innerText || "";
      const isSearchPage = /\/search\/results\/people/i.test(window.location.href);
      const mainEl = document.querySelector("main") || document.body;

      // Empty state detection (English text — early exit)
      if (
        /\b0 associated members/i.test(bodyText) ||
        /\b0 alumni\b/i.test(bodyText) ||
        /did not return any results/i.test(bodyText) ||
        /No results found/i.test(bodyText) ||
        /No people found/i.test(bodyText) ||
        /couldn't find anyone/i.test(bodyText) ||
        /Try different keywords/i.test(bodyText) ||
        /0 results/i.test(bodyText)
      ) {
        console.log("[AI-Nav] waitForPeople: empty state detected (text)");
        return { ready: true, empty: true };
      }

      // Empty state detection (DOM-based — language-agnostic)
      const hasEmptyStateDOM = mainEl.querySelector(
        '.search-reusable-search-no-results, ' +
        '[class*="no-result"], ' +
        '[class*="empty-state"], ' +
        '.artdeco-empty-state'
      );
      if (hasEmptyStateDOM) {
        console.log("[AI-Nav] waitForPeople: empty state detected (DOM)");
        return { ready: true, empty: true };
      }

      // --- Search results page ---
      if (isSearchPage) {
        const searchCards = mainEl.querySelectorAll(
          'li.reusable-search__result-container a[href*="/in/"], ' +
          'div[data-view-name="search-entity-result-universal-template"] a[href*="/in/"], ' +
          '[class*="entity-result"] a[href*="/in/"]'
        );
        if (searchCards.length > 0) {
          console.log("[AI-Nav] waitForPeople: search cards found:", searchCards.length);
          return { ready: true, empty: false };
        }
        // Fallback: any profile link in main means page loaded
        const mainLinks = mainEl.querySelectorAll('a[href*="/in/"]');
        if (mainLinks.length >= 1) {
          console.log("[AI-Nav] waitForPeople: search page fallback, /in/ links:", mainLinks.length);
          return { ready: true, empty: false };
        }
        // Search page shows "About X results" when loaded
        if (/About \d[\d,]* results?/i.test(bodyText) || /\d[\d,]* results?/i.test(bodyText)) {
          if (scrollCount < maxScrolls) {
            scrollCount++;
            window.scrollTo(0, document.body.scrollHeight);
            return null;
          }
        }
        return null; // keep waiting
      }

      // --- Company People / Alumni page ---
      const membersMatch = bodyText.match(
        /(\d[\d,]*)\s+(?:associated\s+)?(?:members|alumni)/i
      );
      const hasMembers =
        membersMatch &&
        parseInt(membersMatch[1].replace(/,/g, "")) > 0;

      // Scroll to trigger lazy-loading of cards
      const hasCompanyPeopleStructure =
        !!mainEl.querySelector('[class*="org-people"], [class*="org-module"]');
      const needsScroll =
        (hasMembers || hasCompanyPeopleStructure || /People you may know/i.test(bodyText)) &&
        scrollCount < maxScrolls;
      if (needsScroll) {
        scrollCount++;
        window.scrollTo(0, document.body.scrollHeight);
        return null;
      }

      // Profile cards in known results containers
      // Use [class*=] for BEM class names (org-people-profile-card__profile-card-spacing etc.)
      const cards = mainEl.querySelectorAll(
        '[class*="org-people-profile-card"] a[href*="/in/"], ' +
        'li.reusable-search__result-container a[href*="/in/"], ' +
        '.scaffold-finite-scroll__content a[href*="/in/"], ' +
        '[class*="discover-entity"] a[href*="/in/"], ' +
        '[class*="pymk"] a[href*="/in/"], ' +
        '[class*="pvs-list"] a[href*="/in/"], ' +
        '.artdeco-entity-lockup a[href*="/in/"]'
      );
      if (cards.length > 0) {
        console.log("[AI-Nav] waitForPeople: company page cards found:", cards.length);
        return { ready: true, empty: false };
      }

      // Fallback: 3+ profile links in main area
      const mainLinks = mainEl.querySelectorAll('a[href*="/in/"]');
      if (mainLinks.length >= 3) {
        return { ready: true, empty: false };
      }

      return null;
    }

    // Immediate check
    const immediate = check();
    if (immediate) {
      resolve(immediate);
      return;
    }

    // Poll every 1000ms (allow time for lazy-loaded cards after scroll)
    const interval = setInterval(() => {
      const result = check();
      if (result || Date.now() - start > timeout) {
        clearInterval(interval);

        if (result) {
          resolve(result);
          return;
        }

        // Timeout: structural heuristic — 0 profile links means genuinely empty
        const mainEl = document.querySelector("main") || document.body;
        const profileLinksCount = mainEl.querySelectorAll('a[href*="/in/"]').length;
        console.log("[AI-Nav] waitForPeople: TIMED OUT after", timeout, "ms, URL:", window.location.href);
        console.log("[AI-Nav] waitForPeople: /in/ links on page:", profileLinksCount);

        if (profileLinksCount === 0) {
          console.log("[AI-Nav] waitForPeople: 0 profile links after timeout, treating as empty");
          resolve({ ready: true, empty: true });
        } else if (/\/search\/results\/people/i.test(window.location.href)) {
          console.log("[AI-Nav] waitForPeople: search page with", profileLinksCount, "links after timeout, treating as ready");
          resolve({ ready: true, empty: false });
        } else {
          resolve({ ready: false, empty: false });
        }
      }
    }, 1000);
  });
}

// Notify side panel when URL changes (LinkedIn is a SPA)
let lastUrl = location.href;
const observer = new MutationObserver(() => {
  if (location.href !== lastUrl) {
    lastUrl = location.href;
    chrome.runtime.sendMessage({
      type: "url_changed",
      pageType: detectPageType(),
      url: location.href,
    }).catch(() => {
      // Side panel might not be open — ignore
    });
  }
});
observer.observe(document.querySelector("head > title") || document.head, {
  childList: true,
  subtree: true,
});

window.addEventListener("pagehide", () => {
  observer.disconnect();
});
