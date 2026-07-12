import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";

export async function getAuthUser(request: NextRequest) {
  // Check for Bearer token first (from Chrome extension side panel)
  const authHeader = request.headers.get("Authorization");
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7);
    // Create client WITH the user's token so auth.uid() works for RLS
    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { global: { headers: { Authorization: `Bearer ${token}` } } }
    );
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser(token);

    if (error || !user) {
      return { user: null, supabase, error: "Unauthorized" };
    }
    return { user, supabase, error: null };
  }

  // Fallback: cookie-based auth (from web dashboard)
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll() {},
      },
    }
  );

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    return { user: null, supabase, error: "Unauthorized" };
  }

  return { user, supabase, error: null };
}

export function unauthorized() {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

export function badRequest(msg: string) {
  return NextResponse.json({ error: msg }, { status: 400 });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function parseJsonBody(
  request: NextRequest
): Promise<{ body: any; error: null } | { body: null; error: NextResponse }> {
  try {
    const body = await request.json();
    return { body, error: null };
  } catch {
    return { body: null, error: badRequest("Invalid JSON body") };
  }
}
