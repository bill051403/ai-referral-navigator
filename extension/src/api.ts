import { createClient } from "@supabase/supabase-js";
import { SUPABASE_URL, SUPABASE_ANON_KEY, WEB_URL } from "./config";

let supabaseClient: ReturnType<typeof createClient> | null = null;

function getSupabase() {
  if (!supabaseClient) {
    supabaseClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        storage: {
          async getItem(key: string) {
            const result = await chrome.storage.local.get(key);
            return result[key] || null;
          },
          async setItem(key: string, value: string) {
            await chrome.storage.local.set({ [key]: value });
          },
          async removeItem(key: string) {
            await chrome.storage.local.remove(key);
          },
        },
      },
    });
  }
  return supabaseClient;
}

export async function getSession() {
  const supabase = getSupabase();
  const { data } = await supabase.auth.getSession();
  return data.session;
}

export async function signIn(email: string, password: string) {
  const supabase = getSupabase();
  return supabase.auth.signInWithPassword({ email, password });
}

export async function signOut() {
  const supabase = getSupabase();
  return supabase.auth.signOut();
}

async function authedFetch(path: string, options: RequestInit = {}) {
  const session = await getSession();
  if (!session) throw new Error("Not authenticated");

  const doFetch = async (token: string) => {
    return fetch(`${WEB_URL}${path}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...options.headers,
      },
    });
  };

  let res = await doFetch(session.access_token);

  // On 401, try refreshing the session once
  if (res.status === 401) {
    const supabase = getSupabase();
    const { data: refreshData, error: refreshError } =
      await supabase.auth.refreshSession();
    if (refreshError || !refreshData.session) {
      throw new Error("Session expired. Please sign in again.");
    }
    res = await doFetch(refreshData.session.access_token);
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `Request failed (${res.status})`);
  }
  return res.json();
}

export async function getProfile() {
  return authedFetch("/api/profile");
}

export async function getContacts(filters?: { linkedin_url?: string; status?: string }) {
  const params = new URLSearchParams();
  if (filters?.linkedin_url) params.set("linkedin_url", filters.linkedin_url);
  if (filters?.status) params.set("status", filters.status);
  const qs = params.toString();
  return authedFetch(`/api/contacts${qs ? `?${qs}` : ""}`);
}

export async function createContact(data: Record<string, unknown>) {
  return authedFetch("/api/contacts", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function enrichContact(
  contactId: string,
  data: { signals?: Record<string, string>; email?: string }
) {
  return authedFetch(`/api/contacts/${contactId}/enrich`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function generateConnectNote(data: {
  contact_name: string;
  contact_title: string;
  contact_company: string;
  job_title: string;
  signals: string[];
  school?: string;
  mutual_connections?: string;
}) {
  return authedFetch("/api/ai/connect-note", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function searchCandidates(data: {
  company: string;
  title_keywords?: string[];
  school?: string;
  job_title?: string;
}) {
  return authedFetch("/api/search-candidates", {
    method: "POST",
    body: JSON.stringify(data),
  });
}
