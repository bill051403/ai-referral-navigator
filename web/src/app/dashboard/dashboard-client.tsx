"use client";

import { useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { useRouter } from "next/navigation";

type Contact = {
  id: string;
  name: string;
  company: string | null;
  role: string | null;
  status: string;
  last_interaction_at: string | null;
  next_followup_at: string | null;
  badge: string | null;
  job_title: string | null;
  job_url: string | null;
};

const STATUS_OPTIONS = [
  "draft",
  "connected",
  "waiting_reply",
  "replied",
  "referral_given",
  "interview_stage",
  "long_term",
  "dead",
];

const STATUS_PRIORITY = [
  "interview_stage",
  "referral_given",
  "replied",
  "waiting_reply",
  "connected",
  "draft",
  "long_term",
  "dead",
];

const FILTERS = [
  { label: "Active", filter: (c: Contact) => !["dead", "referral_given"].includes(c.status) },
  { label: "Follow-up Needed", filter: (c: Contact) => c.badge === "Follow-up Needed" },
  { label: "Referral Given", filter: (c: Contact) => c.status === "referral_given" },
  { label: "Dead", filter: (c: Contact) => c.status === "dead" },
  { label: "All", filter: () => true },
];

// --- Grouping helpers ---

function getJobGroupKey(c: Contact): string {
  const title = (c.job_title || "").trim().toLowerCase();
  const company = (c.company || "").trim().toLowerCase();
  if (!title && !company) return "__ungrouped__";
  return `${company}::${title}`;
}

function getGroupDisplayName(key: string, contacts: Contact[]): { title: string; company: string } {
  if (key === "__ungrouped__") return { title: "Ungrouped Contacts", company: "" };
  const sample = contacts[0];
  return {
    title: sample?.job_title || sample?.role || "No specific role",
    company: sample?.company || "",
  };
}

function bestStatus(contacts: Contact[]): string {
  for (const s of STATUS_PRIORITY) {
    if (contacts.some((c) => c.status === s)) return s;
  }
  return contacts[0]?.status || "draft";
}

function groupContactsByJob(contacts: Contact[]): [string, Contact[]][] {
  const groups = new Map<string, Contact[]>();
  for (const c of contacts) {
    const key = getJobGroupKey(c);
    const arr = groups.get(key) || [];
    arr.push(c);
    groups.set(key, arr);
  }

  // Sort: groups with follow-ups first, then by most recent update, ungrouped last
  return [...groups.entries()].sort(([keyA, a], [keyB, b]) => {
    if (keyA === "__ungrouped__") return 1;
    if (keyB === "__ungrouped__") return -1;
    const aFollowUp = a.some((c) => c.badge === "Follow-up Needed") ? 1 : 0;
    const bFollowUp = b.some((c) => c.badge === "Follow-up Needed") ? 1 : 0;
    if (aFollowUp !== bFollowUp) return bFollowUp - aFollowUp;
    const aStatus = STATUS_PRIORITY.indexOf(bestStatus(a));
    const bStatus = STATUS_PRIORITY.indexOf(bestStatus(b));
    return aStatus - bStatus;
  });
}

function formatStatus(s: string): string {
  return s.replace(/_/g, " ");
}

// --- Component ---

export default function DashboardClient({
  contacts: initialContacts,
  userEmail,
}: {
  contacts: Contact[];
  userEmail: string;
}) {
  const [contacts, setContacts] = useState(initialContacts);
  const [activeFilter, setActiveFilter] = useState(0);
  const [expandedJobs, setExpandedJobs] = useState<Set<string>>(() => {
    // Auto-expand first group on load
    const filtered = initialContacts.filter(FILTERS[0].filter);
    const groups = groupContactsByJob(filtered);
    return new Set(groups.length > 0 ? [groups[0][0]] : []);
  });
  const [deleteConfirm, setDeleteConfirm] = useState<{
    message: string;
    onConfirm: () => void;
  } | null>(null);
  const router = useRouter();

  const filtered = contacts.filter(FILTERS[activeFilter].filter);
  const groups = groupContactsByJob(filtered);

  function toggleJob(key: string) {
    setExpandedJobs((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function handleStatusChange(contactId: string, newStatus: string) {
    const res = await fetch(`/api/contacts/${contactId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: newStatus }),
    });
    if (res.ok) {
      setContacts((prev) =>
        prev.map((c) => (c.id === contactId ? { ...c, status: newStatus } : c))
      );
    }
  }

  function handleDeleteContact(contactId: string, contactName: string) {
    setDeleteConfirm({
      message: `Delete "${contactName}"? All their messages will also be deleted.`,
      onConfirm: async () => {
        setDeleteConfirm(null);
        setContacts((prev) => prev.filter((c) => c.id !== contactId));
        const res = await fetch(`/api/contacts/${contactId}`, { method: "DELETE" });
        if (!res.ok) router.refresh();
      },
    });
  }

  function handleDeleteGroup(groupContacts: Contact[], groupTitle: string) {
    const count = groupContacts.length;
    setDeleteConfirm({
      message: `Delete all ${count} contact${count !== 1 ? "s" : ""} under "${groupTitle}"? All messages will also be deleted.`,
      onConfirm: async () => {
        setDeleteConfirm(null);
        const idsToDelete = new Set(groupContacts.map((c) => c.id));
        setContacts((prev) => prev.filter((c) => !idsToDelete.has(c.id)));
        const results = await Promise.allSettled(
          groupContacts.map((c) =>
            fetch(`/api/contacts/${c.id}`, { method: "DELETE" })
          )
        );
        if (results.some((r) => r.status === "rejected" || (r.status === "fulfilled" && !r.value.ok))) {
          router.refresh();
        }
      },
    });
  }

  async function handleLogout() {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/");
    router.refresh();
  }

  async function recomputeAll() {
    await fetch("/api/contacts/recompute-followups", { method: "POST" });
    router.refresh();
  }

  return (
    <div className="max-w-6xl mx-auto p-6">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">Dashboard</h1>
        <div className="flex items-center gap-4">
          <Link
            href="/onboarding"
            className="text-sm text-gray-500 hover:text-gray-700"
          >
            Edit Profile
          </Link>
          <span className="text-sm text-gray-400">{userEmail}</span>
          <button
            onClick={handleLogout}
            className="text-sm text-red-500 hover:text-red-700"
          >
            Logout
          </button>
        </div>
      </div>

      {/* Filter tabs */}
      <div className="flex gap-2 mb-4">
        {FILTERS.map((f, i) => (
          <button
            key={f.label}
            onClick={() => setActiveFilter(i)}
            className={`px-3 py-1 rounded text-sm ${
              activeFilter === i
                ? "bg-blue-600 text-white"
                : "bg-white text-gray-600 border"
            }`}
          >
            {f.label}
            {f.label === "Follow-up Needed" && (
              <span className="ml-1 text-xs">
                ({contacts.filter((c) => c.badge === "Follow-up Needed").length})
              </span>
            )}
          </button>
        ))}
        <button
          onClick={recomputeAll}
          className="ml-auto px-3 py-1 rounded text-sm bg-gray-100 text-gray-600 hover:bg-gray-200"
        >
          Recompute Follow-ups
        </button>
      </div>

      {/* Job groups */}
      <div className="space-y-3">
        {groups.length === 0 && (
          <div className="bg-white rounded-xl shadow p-8 text-center text-gray-400">
            No contacts in this view.
          </div>
        )}

        {groups.map(([key, groupContacts]) => {
          const isOpen = expandedJobs.has(key);
          const { title, company } = getGroupDisplayName(key, groupContacts);
          const best = bestStatus(groupContacts);
          const followUpCount = groupContacts.filter((c) => c.badge === "Follow-up Needed").length;
          const jobUrl = groupContacts.find((c) => c.job_url)?.job_url;

          return (
            <div key={key} className="bg-white rounded-xl shadow overflow-hidden">
              {/* Job header */}
              <div
                onClick={() => toggleJob(key)}
                className="flex items-center justify-between px-5 py-4 cursor-pointer hover:bg-gray-50 select-none"
              >
                <div className="flex items-center gap-3">
                  <span className="text-gray-400 text-sm w-4">
                    {isOpen ? "\u25BE" : "\u25B8"}
                  </span>
                  <div>
                    <span className="font-semibold text-gray-900">{title}</span>
                    {company && key !== "__ungrouped__" && (
                      <span className="text-gray-500 ml-1">@ {company}</span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-4 text-sm">
                  <span className="text-gray-500">
                    {groupContacts.length} contact{groupContacts.length !== 1 ? "s" : ""}
                  </span>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">
                    {formatStatus(best)}
                  </span>
                  {followUpCount > 0 && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-yellow-100 text-yellow-800">
                      {followUpCount} follow-up{followUpCount !== 1 ? "s" : ""}
                    </span>
                  )}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteGroup(groupContacts, title);
                    }}
                    className="text-gray-400 hover:text-red-500 text-xs"
                    title="Delete all contacts in this group"
                  >
                    Delete Group
                  </button>
                  {jobUrl && (
                    <a
                      href={jobUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="text-blue-600 hover:underline text-xs"
                    >
                      View Job
                    </a>
                  )}
                </div>
              </div>

              {/* Expanded contact rows */}
              {isOpen && (
                <div className="border-t">
                  {/* Column headers */}
                  <div className="grid grid-cols-[1fr_1fr_140px_100px_100px_40px] gap-2 px-5 py-2 text-xs text-gray-400 bg-gray-50">
                    <span>Name</span>
                    <span>Role</span>
                    <span>Status</span>
                    <span>Last Contact</span>
                    <span>Follow-up</span>
                    <span></span>
                  </div>
                  {/* Contact rows */}
                  {groupContacts.map((c) => (
                    <div
                      key={c.id}
                      className="grid grid-cols-[1fr_1fr_140px_100px_100px_40px] gap-2 px-5 py-3 text-sm border-t border-gray-100 hover:bg-gray-50"
                    >
                      <Link
                        href={`/dashboard/contacts/${c.id}`}
                        className="text-blue-600 hover:underline font-medium truncate"
                      >
                        {c.name}
                      </Link>
                      <span className="text-gray-600 truncate">
                        {c.role || "—"}
                      </span>
                      <select
                        value={c.status}
                        onChange={(e) => handleStatusChange(c.id, e.target.value)}
                        className="text-xs border rounded px-2 py-1"
                      >
                        {STATUS_OPTIONS.map((s) => (
                          <option key={s} value={s}>
                            {formatStatus(s)}
                          </option>
                        ))}
                      </select>
                      <span className="text-gray-500 text-xs">
                        {c.last_interaction_at
                          ? new Date(c.last_interaction_at).toLocaleDateString()
                          : "—"}
                      </span>
                      <span>
                        {c.badge && (
                          <span className="text-xs bg-yellow-100 text-yellow-800 px-2 py-0.5 rounded-full">
                            {c.badge}
                          </span>
                        )}
                      </span>
                      <button
                        onClick={() => handleDeleteContact(c.id, c.name)}
                        className="text-gray-400 hover:text-red-500 text-xs"
                        title="Delete contact"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Delete confirmation modal */}
      {deleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-xl shadow-lg max-w-sm w-full mx-4 p-6">
            <h3 className="text-lg font-semibold text-gray-900 mb-2">Confirm Delete</h3>
            <p className="text-sm text-gray-600 mb-6">{deleteConfirm.message}</p>
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setDeleteConfirm(null)}
                className="px-4 py-2 text-sm text-gray-600 bg-gray-100 rounded-lg hover:bg-gray-200"
              >
                Cancel
              </button>
              <button
                onClick={deleteConfirm.onConfirm}
                className="px-4 py-2 text-sm text-white bg-red-500 rounded-lg hover:bg-red-600"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
