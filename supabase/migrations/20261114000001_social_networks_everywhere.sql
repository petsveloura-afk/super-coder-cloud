-- Wave 62 — one social-network logic for the whole platform (TikTok + YouTube next to Facebook + Instagram).
-- ADDITIVE ONLY: one new nullable-safe column with a default; nothing is dropped, renamed or narrowed, every existing row stays valid.
--
-- social_autopilot.platforms stays exactly as it was (facebook / instagram). The video networks the autopilot also posts its
-- videos to live in their own column, so the existing constraint and every existing setting are untouched.

alter table public.social_autopilot
  add column if not exists extra_networks text[] not null default array[]::text[];

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.social_autopilot'::regclass
       and conname = 'social_autopilot_extra_networks_check'
  ) then
    alter table public.social_autopilot
      add constraint social_autopilot_extra_networks_check
      check (extra_networks <@ array['tiktok', 'youtube']::text[] and cardinality(extra_networks) <= 2);
  end if;
end $$;

comment on column public.social_autopilot.extra_networks is
  'TikTok / YouTube the autopilot also publishes its videos to (only when the network is connected). Facebook / Instagram stay in platforms.';
