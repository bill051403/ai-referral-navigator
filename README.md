# AI Referral Navigator

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

AI-powered LinkedIn referral assistant. Chrome extension sidebar + Web dashboard.

Find the best referral targets, generate personalized outreach, and manage your networking pipeline.

## Architecture

```
/
├── web/           # Next.js (App Router) — auth, dashboard, API, AI generation
├── extension/     # Plasmo Chrome extension — LinkedIn sidebar assistant
└── supabase/      # SQL schema + RLS policies
```

- **Web**: Next.js 16, TypeScript, Tailwind CSS, Supabase (Auth + Postgres), OpenAI API
- **Extension**: Plasmo, React, TypeScript, Supabase Auth (via chrome.storage)

## Prerequisites

- Node.js >= 18
- pnpm (`npm install -g pnpm`)
- A [Supabase](https://supabase.com) project
- An [OpenAI](https://platform.openai.com) API key
- Chrome browser (for extension)

## Setup

### 1. Clone and install

```bash
git clone https://github.com/bill051403/ai-referral-navigator.git
cd ai-referral-navigator
pnpm install
```

### 2. Supabase setup

1. Create a project at [supabase.com](https://supabase.com)
2. Go to **SQL Editor** and paste the contents of `supabase/schema.sql`
3. Run the SQL to create tables, indexes, RLS policies, and triggers
4. Go to **Authentication > Settings** and ensure email/password sign-up is enabled
5. Note your **Project URL** and **anon key** from Settings > API

### 3. Web environment variables

```bash
cp web/.env.local.example web/.env.local
```

Edit `web/.env.local`:

```
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
OPENAI_API_KEY=sk-your-openai-key
```

### 4. Extension environment variables

```bash
cp extension/.env.example extension/.env
```

Edit `extension/.env`:

```
PLASMO_PUBLIC_WEB_URL=http://localhost:3000
PLASMO_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
PLASMO_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
```

### 5. Run web app

```bash
pnpm dev:web
```

Opens at http://localhost:3000

### 6. Run extension (dev mode)

```bash
pnpm dev:ext
```

Then load in Chrome:
1. Go to `chrome://extensions`
2. Enable "Developer mode"
3. Click "Load unpacked"
4. Select `extension/build/chrome-mv3-dev`

## Usage

### Extension — Job Page Mode

1. Navigate to a LinkedIn job posting (`linkedin.com/jobs/view/...`)
2. Click the extension popup
3. Click **"Find Referral Targets"**
4. The extension detects the company and job title, navigates to the Company People page

### Extension — People Page Mode

1. On a LinkedIn Company People page (`linkedin.com/company/.../people/...`)
2. Click **"Scan Visible People"**
3. The extension reads currently visible profile cards (no auto-scroll)
4. Shows Top 3-5 ranked candidates with scores and reasons
5. Per candidate: **Generate Note**, **Track**, **Open Profile**

### Extension — Profile Page Mode (Deep Scan)

1. Navigate to a LinkedIn profile (`linkedin.com/in/...`)
2. Manually scroll to load content you want extracted
3. Click **"Extract Signals (Profile)"**
4. Extracts: headline, about, education, current role, visible emails
5. Limited to 30 deep scans per day

### Web Dashboard

1. Sign up / log in at `localhost:3000`
2. Complete onboarding (paste resume, set school, target role, tone)
3. Dashboard shows all tracked contacts with status filters
4. Contact detail page: view threads, paste inbound messages, generate replies
5. Email channel: manually add emails or generate suggestions from company domain

## Safety

- All scans are user-triggered (button clicks only)
- No auto-scrolling, no auto-pagination
- No auto-sending of messages or emails
- No background crawling
- Deep scan limited to 30/day
- Only reads currently visible DOM content

## Tech Stack

| Component  | Technology |
|-----------|-----------|
| Web       | Next.js 16, TypeScript, Tailwind |
| Database  | Supabase (Postgres + Auth + RLS) |
| AI        | OpenAI GPT-4o-mini |
| Extension | Plasmo, React, TypeScript |
| Deploy    | Vercel (web), Chrome local (extension) |
