-- AI Referral Navigator - Supabase Schema
-- Run this in Supabase SQL Editor

-- 1) Profiles table
create table public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  resume_text text,
  resume_summary text,
  school text,
  target_role text,
  tone text default 'professional' check (tone in ('professional', 'casual')),
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- 2) Contacts table
create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  company text,
  role text,
  linkedin_url text,
  email text,
  email_source text check (email_source in ('visible', 'manual', 'suggested')),
  company_domain text,
  job_title text,
  job_url text,
  status text default 'draft' check (status in (
    'draft', 'connected', 'waiting_reply', 'replied',
    'referral_given', 'interview_stage', 'long_term', 'dead'
  )),
  signals jsonb,
  last_interaction_at timestamptz,
  next_followup_at timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- 3) Threads table
create table public.threads (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references public.contacts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  channel_type text not null check (channel_type in ('linkedin', 'email')),
  created_at timestamptz default now()
);

-- 4) Messages table
create table public.messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.threads(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  direction text not null check (direction in ('inbound', 'outbound')),
  subject text,
  content text not null,
  created_at timestamptz default now()
);

-- Indexes
create index idx_contacts_user_id on public.contacts(user_id);
create index idx_contacts_status on public.contacts(status);
create index idx_contacts_next_followup on public.contacts(next_followup_at);
create index idx_threads_contact_id on public.threads(contact_id);
create index idx_messages_thread_id on public.messages(thread_id);
create index idx_threads_user_id on public.threads(user_id);
create index idx_messages_user_id on public.messages(user_id);

-- Unique constraint: prevent duplicate contacts for same LinkedIn profile per user
create unique index idx_contacts_unique_linkedin
  on public.contacts(user_id, linkedin_url)
  where linkedin_url is not null;

-- Updated_at trigger for contacts
create or replace function public.handle_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

create trigger contacts_updated_at
  before update on public.contacts
  for each row execute function public.handle_updated_at();

create trigger profiles_updated_at
  before update on public.profiles
  for each row execute function public.handle_updated_at();

-- RLS Policies
alter table public.profiles enable row level security;
alter table public.contacts enable row level security;
alter table public.threads enable row level security;
alter table public.messages enable row level security;

-- Profiles: users can only access their own
create policy "Users can view own profile"
  on public.profiles for select using (auth.uid() = user_id);
create policy "Users can insert own profile"
  on public.profiles for insert with check (auth.uid() = user_id);
create policy "Users can update own profile"
  on public.profiles for update using (auth.uid() = user_id);

-- Contacts: users can only access their own
create policy "Users can view own contacts"
  on public.contacts for select using (auth.uid() = user_id);
create policy "Users can insert own contacts"
  on public.contacts for insert with check (auth.uid() = user_id);
create policy "Users can update own contacts"
  on public.contacts for update using (auth.uid() = user_id);
create policy "Users can delete own contacts"
  on public.contacts for delete using (auth.uid() = user_id);

-- Threads: users can only access their own
create policy "Users can view own threads"
  on public.threads for select using (auth.uid() = user_id);
create policy "Users can insert own threads"
  on public.threads for insert with check (auth.uid() = user_id);
create policy "Users can update own threads"
  on public.threads for update using (auth.uid() = user_id);
create policy "Users can delete own threads"
  on public.threads for delete using (auth.uid() = user_id);

-- Messages: users can only access their own
create policy "Users can view own messages"
  on public.messages for select using (auth.uid() = user_id);
create policy "Users can insert own messages"
  on public.messages for insert with check (auth.uid() = user_id);
create policy "Users can update own messages"
  on public.messages for update using (auth.uid() = user_id);
create policy "Users can delete own messages"
  on public.messages for delete using (auth.uid() = user_id);
