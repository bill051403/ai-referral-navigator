const DEEP_SCAN_KEY = "deep_scan_count";
const DEEP_SCAN_DATE_KEY = "deep_scan_date";
const DAILY_LIMIT = 30;

export async function canDeepScan(): Promise<boolean> {
  const result = await chrome.storage.local.get([DEEP_SCAN_KEY, DEEP_SCAN_DATE_KEY]);
  const today = new Date().toISOString().split("T")[0];

  if (result[DEEP_SCAN_DATE_KEY] !== today) {
    return true; // New day, reset
  }

  return (result[DEEP_SCAN_KEY] || 0) < DAILY_LIMIT;
}

export async function recordDeepScan(): Promise<number> {
  const today = new Date().toISOString().split("T")[0];
  const result = await chrome.storage.local.get([DEEP_SCAN_KEY, DEEP_SCAN_DATE_KEY]);

  let count = 0;
  if (result[DEEP_SCAN_DATE_KEY] === today) {
    count = result[DEEP_SCAN_KEY] || 0;
  }

  count++;
  await chrome.storage.local.set({
    [DEEP_SCAN_KEY]: count,
    [DEEP_SCAN_DATE_KEY]: today,
  });

  return DAILY_LIMIT - count;
}

export async function getRemaining(): Promise<number> {
  const today = new Date().toISOString().split("T")[0];
  const result = await chrome.storage.local.get([DEEP_SCAN_KEY, DEEP_SCAN_DATE_KEY]);

  if (result[DEEP_SCAN_DATE_KEY] !== today) return DAILY_LIMIT;
  return DAILY_LIMIT - (result[DEEP_SCAN_KEY] || 0);
}
