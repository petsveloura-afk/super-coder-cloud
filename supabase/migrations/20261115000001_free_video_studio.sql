-- Wave 64 — free video studio: a monthly allowance of free professional videos per business (admin: unlimited).
-- ADDITIVE ONLY: one new table, nothing existing is touched. Written by the server (service role); the app works before this runs
-- (it simply cannot count, so the allowance is not enforced until the table exists).

create table if not exists public.social_free_video_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid,
  created_at timestamptz not null default now()
);

create index if not exists social_free_video_runs_org_month_idx
  on public.social_free_video_runs (organization_id, created_at desc);

alter table public.social_free_video_runs enable row level security;

comment on table public.social_free_video_runs is
  'One row per free studio video started. Counted per calendar month (UTC) against FREE_VIDEO_PER_MONTH (default 5); platform admins are not limited.';
