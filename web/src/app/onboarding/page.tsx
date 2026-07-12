"use client";

import { useState, useEffect, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import { useRouter } from "next/navigation";

export default function OnboardingPage() {
  const [resumeText, setResumeText] = useState("");
  const [school, setSchool] = useState("");
  const [targetRole, setTargetRole] = useState("");
  const [tone, setTone] = useState("professional");
  const [loading, setLoading] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [isEdit, setIsEdit] = useState(false);
  const [error, setError] = useState("");
  const originalResumeRef = useRef("");
  const router = useRouter();

  // Load existing profile data on mount
  useEffect(() => {
    async function loadProfile() {
      try {
        const res = await fetch("/api/profile");
        if (!res.ok) return;
        const profile = await res.json();
        if (profile && profile.target_role) {
          setResumeText(profile.resume_text || "");
          setSchool(profile.school || "");
          setTargetRole(profile.target_role || "");
          setTone(profile.tone || "professional");
          originalResumeRef.current = profile.resume_text || "";
          setIsEdit(true);
        }
      } catch {
        // First-time user — leave fields empty
      } finally {
        setInitialLoading(false);
      }
    }
    loadProfile();
  }, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");

    try {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Not authenticated");

      // Only regenerate resume summary if resume text changed
      let summary: string | undefined;
      const resumeChanged = resumeText !== originalResumeRef.current;
      if (resumeChanged) {
        const summaryRes = await fetch("/api/ai/resume-summary", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ resume_text: resumeText }),
        });
        const data = await summaryRes.json();
        if (!summaryRes.ok) throw new Error("Failed to generate summary");
        summary = data.summary;
      }

      // Upsert profile
      const upsertData: Record<string, string> = {
        user_id: user.id,
        resume_text: resumeText,
        school,
        target_role: targetRole,
        tone,
      };
      if (summary !== undefined) {
        upsertData.resume_summary = summary;
      }
      const { error: dbError } = await supabase.from("profiles").upsert(upsertData);

      if (dbError) throw dbError;
      router.push("/dashboard");
      router.refresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }

  if (initialLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen p-4">
        <p className="text-gray-400">Loading...</p>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-center min-h-screen p-4">
      <form
        onSubmit={handleSave}
        className="w-full max-w-lg bg-white p-8 rounded-xl shadow"
      >
        <h2 className="text-2xl font-bold mb-2">
          {isEdit ? "Edit Your Profile" : "Set Up Your Profile"}
        </h2>
        <p className="text-gray-500 text-sm mb-6">
          This helps us personalize your outreach messages.
        </p>
        {error && <p className="text-red-600 text-sm mb-4">{error}</p>}

        <label className="block mb-4">
          <span className="text-sm font-medium">Resume (paste text)</span>
          <textarea
            value={resumeText}
            onChange={(e) => setResumeText(e.target.value)}
            rows={6}
            className="mt-1 block w-full rounded border border-gray-300 px-3 py-2 text-sm"
            placeholder="Paste your resume content here..."
            required
          />
        </label>

        <label className="block mb-4">
          <span className="text-sm font-medium">School</span>
          <input
            type="text"
            value={school}
            onChange={(e) => setSchool(e.target.value)}
            className="mt-1 block w-full rounded border border-gray-300 px-3 py-2"
            placeholder="e.g. MIT, Stanford, UC Berkeley"
          />
        </label>

        <label className="block mb-4">
          <span className="text-sm font-medium">Target Role</span>
          <input
            type="text"
            value={targetRole}
            onChange={(e) => setTargetRole(e.target.value)}
            className="mt-1 block w-full rounded border border-gray-300 px-3 py-2"
            placeholder="e.g. Software Engineer, Product Manager"
            required
          />
        </label>

        <label className="block mb-6">
          <span className="text-sm font-medium">Preferred Tone</span>
          <select
            value={tone}
            onChange={(e) => setTone(e.target.value)}
            className="mt-1 block w-full rounded border border-gray-300 px-3 py-2"
          >
            <option value="professional">Professional</option>
            <option value="casual">Casual</option>
          </select>
        </label>

        <button
          type="submit"
          disabled={loading}
          className="w-full py-2 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50"
        >
          {loading ? "Saving..." : isEdit ? "Update Profile" : "Save & Continue"}
        </button>
      </form>
    </div>
  );
}
