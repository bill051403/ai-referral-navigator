"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

type Contact = {
  id: string;
  name: string;
  company: string | null;
  role: string | null;
  linkedin_url: string | null;
  email: string | null;
  email_source: string | null;
  company_domain: string | null;
  job_title: string | null;
  job_url: string | null;
  status: string;
  signals: Record<string, string> | null;
  last_interaction_at: string | null;
  next_followup_at: string | null;
};

type Thread = {
  id: string;
  channel_type: string;
  created_at: string;
};

type Message = {
  id: string;
  thread_id: string;
  direction: string;
  subject: string | null;
  content: string;
  created_at: string;
};

type Profile = {
  resume_summary: string;
  tone: string;
};

const STATUS_OPTIONS = [
  "draft", "connected", "waiting_reply", "replied",
  "referral_given", "interview_stage", "long_term", "dead",
];

export default function ContactDetailClient({
  contact,
  threads,
  messages,
  profile,
}: {
  contact: Contact;
  threads: Thread[];
  messages: Message[];
  profile: Profile;
}) {
  const [status, setStatus] = useState(contact.status);
  const [inboundText, setInboundText] = useState("");
  const [inboundSubject, setInboundSubject] = useState("");
  const [inboundChannel, setInboundChannel] = useState<"linkedin" | "email">("linkedin");
  const [replyVariants, setReplyVariants] = useState<{
    concise: string;
    warm: string;
    strategy: string;
  } | null>(null);
  const [emailInput, setEmailInput] = useState("");
  const [domainInput, setDomainInput] = useState(contact.company_domain || "");
  const [suggestedEmails, setSuggestedEmails] = useState<string[]>([]);
  const [loading, setLoading] = useState("");
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const router = useRouter();

  async function handleStatusChange(newStatus: string) {
    setStatus(newStatus);
    await fetch(`/api/contacts/${contact.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: newStatus }),
    });
    router.refresh();
  }

  async function handlePasteInbound() {
    if (!inboundText.trim()) return;
    setLoading("saving-inbound");

    // Ensure thread exists for this channel
    let thread = threads.find((t) => t.channel_type === inboundChannel);
    if (!thread) {
      const res = await fetch("/api/threads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contact_id: contact.id,
          channel_type: inboundChannel,
        }),
      });
      thread = await res.json();
    }

    // Save inbound message
    await fetch("/api/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        thread_id: thread!.id,
        direction: "inbound",
        content: inboundText,
        subject: inboundSubject || null,
      }),
    });

    // Update contact status
    await fetch(`/api/contacts/${contact.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: "replied",
        last_interaction_at: new Date().toISOString(),
      }),
    });

    setLoading("");
    router.refresh();
  }

  async function handleGenerateReply() {
    if (!inboundText.trim()) return;
    setLoading("generating-reply");

    const threadMessages = messages
      .filter((m) => {
        const t = threads.find((t) => t.id === m.thread_id);
        return t?.channel_type === inboundChannel;
      })
      .map((m) => ({ direction: m.direction, content: m.content }));

    const res = await fetch("/api/ai/reply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contact_name: contact.name,
        contact_title: contact.role || "",
        channel: inboundChannel,
        recent_messages: threadMessages.slice(-6),
        inbound_message: inboundText,
        resume_summary: profile.resume_summary,
        tone: profile.tone,
      }),
    });

    const data = await res.json();
    setReplyVariants(data);
    setLoading("");
  }

  async function handleSaveOutbound(variant: string) {
    setLoading("saving-outbound");
    let thread = threads.find((t) => t.channel_type === inboundChannel);
    if (!thread) {
      const res = await fetch("/api/threads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contact_id: contact.id,
          channel_type: inboundChannel,
        }),
      });
      thread = await res.json();
    }

    await fetch("/api/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        thread_id: thread!.id,
        direction: "outbound",
        content: variant,
      }),
    });

    // Update interaction time + set waiting_reply
    await fetch(`/api/contacts/${contact.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: "waiting_reply",
        last_interaction_at: new Date().toISOString(),
      }),
    });

    setReplyVariants(null);
    setInboundText("");
    setLoading("");
    router.refresh();
  }

  async function handleAddEmail() {
    if (!emailInput.trim()) return;
    await fetch(`/api/contacts/${contact.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: emailInput,
        email_source: "manual",
      }),
    });
    setEmailInput("");
    router.refresh();
  }

  function handleSuggestEmails() {
    if (!domainInput.trim() || !contact.name) return;
    const parts = contact.name.toLowerCase().split(/\s+/);
    const first = parts[0] || "";
    const last = parts[parts.length - 1] || "";
    const domain = domainInput.trim();
    const suggestions = [
      `${first}.${last}@${domain}`,
      `${first}${last}@${domain}`,
      `${first[0]}${last}@${domain}`,
      `${first}@${domain}`,
    ];
    setSuggestedEmails(suggestions);
  }

  async function handlePickEmail(email: string) {
    await fetch(`/api/contacts/${contact.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        email_source: "suggested",
        company_domain: domainInput,
      }),
    });
    setSuggestedEmails([]);
    router.refresh();
  }

  async function recomputeFollowup() {
    await fetch(`/api/contacts/${contact.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recompute_followup: true }),
    });
    router.refresh();
  }

  async function handleDelete() {
    setShowDeleteConfirm(false);
    const res = await fetch(`/api/contacts/${contact.id}`, { method: "DELETE" });
    if (res.ok) {
      router.push("/dashboard");
      router.refresh();
    }
  }

  // Group messages by thread/channel
  const linkedinThread = threads.find((t) => t.channel_type === "linkedin");
  const emailThread = threads.find((t) => t.channel_type === "email");

  return (
    <div className="max-w-4xl mx-auto p-6">
      <Link href="/dashboard" className="text-sm text-blue-600 hover:underline mb-4 block">
        &larr; Back to Dashboard
      </Link>

      {/* Contact header */}
      <div className="bg-white rounded-xl shadow p-6 mb-6">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-2xl font-bold">{contact.name}</h1>
            <p className="text-gray-500">
              {contact.role || "—"} at {contact.company || "—"}
            </p>
            {contact.job_title && (
              <p className="text-sm text-gray-400 mt-1">
                Target: {contact.job_title}
                {contact.job_url && (
                  <a
                    href={contact.job_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ml-2 text-blue-500 hover:underline"
                  >
                    View Job
                  </a>
                )}
              </p>
            )}
            {contact.linkedin_url && (
              <a
                href={contact.linkedin_url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm text-blue-500 hover:underline"
              >
                LinkedIn Profile
              </a>
            )}
          </div>
          <div className="flex flex-col items-end gap-2">
            <select
              value={status}
              onChange={(e) => handleStatusChange(e.target.value)}
              className="text-sm border rounded px-2 py-1"
            >
              {STATUS_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {s.replace(/_/g, " ")}
                </option>
              ))}
            </select>
            <button
              onClick={recomputeFollowup}
              className="text-xs text-gray-500 hover:text-gray-700"
            >
              Recompute Follow-up
            </button>
            <button
              onClick={() => setShowDeleteConfirm(true)}
              className="text-xs text-red-500 hover:text-red-700"
            >
              Delete Contact
            </button>
            {contact.next_followup_at && (
              <span className="text-xs text-gray-400">
                Next follow-up: {new Date(contact.next_followup_at).toLocaleDateString()}
              </span>
            )}
          </div>
        </div>

        {/* Signals */}
        {contact.signals && (
          <div className="mt-4 p-3 bg-blue-50 rounded text-sm">
            <strong>Signals:</strong>{" "}
            {Object.entries(contact.signals).map(([k, v]) => (
              <span key={k} className="inline-block bg-blue-100 text-blue-700 px-2 py-0.5 rounded mr-2 mb-1">
                {v}
              </span>
            ))}
          </div>
        )}

        {/* Email section */}
        <div className="mt-4 border-t pt-4">
          <h3 className="text-sm font-semibold mb-2">Email Channel</h3>
          {contact.email ? (
            <p className="text-sm">
              {contact.email}{" "}
              <span className="text-xs text-gray-400">({contact.email_source})</span>
            </p>
          ) : (
            <div className="space-y-2">
              <div className="flex gap-2">
                <input
                  type="email"
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="Add email manually"
                  className="flex-1 text-sm border rounded px-2 py-1"
                />
                <button
                  onClick={handleAddEmail}
                  className="text-sm bg-gray-100 px-3 py-1 rounded hover:bg-gray-200"
                >
                  Add
                </button>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={domainInput}
                  onChange={(e) => setDomainInput(e.target.value)}
                  placeholder="company.com"
                  className="flex-1 text-sm border rounded px-2 py-1"
                />
                <button
                  onClick={handleSuggestEmails}
                  className="text-sm bg-gray-100 px-3 py-1 rounded hover:bg-gray-200"
                >
                  Suggest Emails
                </button>
              </div>
              {suggestedEmails.length > 0 && (
                <div className="text-sm space-y-1">
                  <p className="text-gray-500 text-xs">Not verified — pick one:</p>
                  {suggestedEmails.map((e) => (
                    <button
                      key={e}
                      onClick={() => handlePickEmail(e)}
                      className="block text-blue-600 hover:underline"
                    >
                      {e}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Message threads */}
      <div className="bg-white rounded-xl shadow p-6 mb-6">
        <h2 className="text-lg font-semibold mb-4">Conversation</h2>

        {["linkedin", "email"].map((ch) => {
          const thread = threads.find((t) => t.channel_type === ch);
          const threadMsgs = thread
            ? messages.filter((m) => m.thread_id === thread.id)
            : [];
          if (threadMsgs.length === 0) return null;
          return (
            <div key={ch} className="mb-6">
              <h3 className="text-sm font-semibold text-gray-500 uppercase mb-2">
                {ch}
              </h3>
              <div className="space-y-2">
                {threadMsgs.map((m) => (
                  <div
                    key={m.id}
                    className={`p-3 rounded text-sm ${
                      m.direction === "outbound"
                        ? "bg-blue-50 ml-8"
                        : "bg-gray-50 mr-8"
                    }`}
                  >
                    {m.subject && (
                      <p className="text-xs text-gray-400 mb-1">
                        Subject: {m.subject}
                      </p>
                    )}
                    <p className="whitespace-pre-wrap">{m.content}</p>
                    <p className="text-xs text-gray-400 mt-1">
                      {m.direction === "outbound" ? "You" : contact.name} &middot;{" "}
                      {new Date(m.created_at).toLocaleString()}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          );
        })}

        {threads.length === 0 && messages.length === 0 && (
          <p className="text-gray-400 text-sm">No messages yet.</p>
        )}
      </div>

      {/* Compose / Paste inbound */}
      <div className="bg-white rounded-xl shadow p-6">
        <h2 className="text-lg font-semibold mb-4">Paste Inbound Message</h2>
        <div className="flex gap-4 mb-3">
          <select
            value={inboundChannel}
            onChange={(e) => setInboundChannel(e.target.value as "linkedin" | "email")}
            className="text-sm border rounded px-2 py-1"
          >
            <option value="linkedin">LinkedIn</option>
            <option value="email">Email</option>
          </select>
          {inboundChannel === "email" && (
            <input
              type="text"
              value={inboundSubject}
              onChange={(e) => setInboundSubject(e.target.value)}
              placeholder="Subject (optional)"
              className="flex-1 text-sm border rounded px-2 py-1"
            />
          )}
        </div>
        <textarea
          value={inboundText}
          onChange={(e) => setInboundText(e.target.value)}
          rows={4}
          placeholder="Paste their reply here..."
          className="w-full border rounded px-3 py-2 text-sm mb-3"
        />
        <div className="flex gap-2">
          <button
            onClick={handlePasteInbound}
            disabled={loading === "saving-inbound"}
            className="px-4 py-2 bg-gray-600 text-white rounded text-sm hover:bg-gray-700 disabled:opacity-50"
          >
            Save Inbound
          </button>
          <button
            onClick={handleGenerateReply}
            disabled={loading === "generating-reply" || !inboundText.trim()}
            className="px-4 py-2 bg-blue-600 text-white rounded text-sm hover:bg-blue-700 disabled:opacity-50"
          >
            {loading === "generating-reply" ? "Generating..." : "Generate Reply"}
          </button>
        </div>

        {/* Reply variants */}
        {replyVariants && (
          <div className="mt-4 space-y-3">
            <p className="text-sm font-medium text-gray-500">
              Strategy: {replyVariants.strategy}
            </p>
            {(["concise", "warm"] as const).map((variant) => (
              <div key={variant} className="border rounded p-3">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold uppercase text-gray-500">
                    {variant}
                  </span>
                  <div className="flex gap-2">
                    <button
                      onClick={() => navigator.clipboard.writeText(replyVariants[variant])}
                      className="text-xs text-gray-500 hover:text-gray-700"
                    >
                      Copy
                    </button>
                    <button
                      onClick={() => handleSaveOutbound(replyVariants[variant])}
                      disabled={loading === "saving-outbound"}
                      className="text-xs bg-blue-600 text-white px-2 py-0.5 rounded hover:bg-blue-700 disabled:opacity-50"
                    >
                      Save as Sent
                    </button>
                  </div>
                </div>
                <p className="text-sm whitespace-pre-wrap">{replyVariants[variant]}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Delete confirmation modal */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-xl shadow-lg max-w-sm w-full mx-4 p-6">
            <h3 className="text-lg font-semibold text-gray-900 mb-2">Confirm Delete</h3>
            <p className="text-sm text-gray-600 mb-6">
              Delete &ldquo;{contact.name}&rdquo;? All their messages will also be deleted.
            </p>
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setShowDeleteConfirm(false)}
                className="px-4 py-2 text-sm text-gray-600 bg-gray-100 rounded-lg hover:bg-gray-200"
              >
                Cancel
              </button>
              <button
                onClick={handleDelete}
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
