create table if not exists public.video_submissions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name text not null check (char_length(name) between 1 and 100),
  email text not null check (char_length(email) between 3 and 254),
  phone text not null check (char_length(phone) between 7 and 32),
  video_path text not null unique,
  video_url text not null
);

alter table public.video_submissions enable row level security;
revoke all on public.video_submissions from anon, authenticated;
