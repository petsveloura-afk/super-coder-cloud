-- Upgrade round 3 — TikTok + YouTube as full social platforms.
-- ADDITIVE ONLY: existing constraints are widened (never narrowed), one new table is added, and
-- record_social_comment keeps its signature and behaviour (it only accepts two more platforms).
-- Nothing is dropped from the data: every existing row still satisfies every widened constraint.

-- ------------------------------------------------- channel kinds (where the tokens of a connected channel live)
do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.channel_accounts'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) ilike '%kind%' and pg_get_constraintdef(oid) ilike '%whatsapp%' loop
    execute format('alter table public.channel_accounts drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.channel_accounts add constraint channel_accounts_kind_check
  check (kind in ('whatsapp', 'telegram', 'sms', 'whatsapp_qr', 'email', 'telegram_user', 'messenger', 'instagram', 'tiktok', 'youtube'));

-- ------------------------------------------------- social posts: up to 4 platforms per post
do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.social_posts'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) ilike '%platforms%' and pg_get_constraintdef(oid) ilike '%facebook%' loop
    execute format('alter table public.social_posts drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.social_posts add constraint social_posts_platforms_check
  check (platforms <@ array['facebook', 'instagram', 'tiktok', 'youtube']::text[] and cardinality(platforms) between 1 and 4);

-- ------------------------------------------------- social comments: TikTok + YouTube comments land in the same board
do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.social_comments'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) ilike '%platform%' and pg_get_constraintdef(oid) ilike '%facebook%' loop
    execute format('alter table public.social_comments drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.social_comments add constraint social_comments_platform_check
  check (platform in ('facebook', 'instagram', 'tiktok', 'youtube'));

create or replace function public.record_social_comment(
  p_org uuid, p_platform text, p_comment_id text, p_post_id text, p_parent_id text,
  p_author_id text, p_author_name text, p_body text, p_sentiment text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  cid uuid;
begin
  if p_platform not in ('facebook', 'instagram', 'tiktok', 'youtube') then raise exception 'invalid_platform' using errcode = '22023'; end if;
  insert into public.social_comments (organization_id, platform, comment_id, post_id, parent_id, author_id, author_name, body, sentiment)
  values (p_org, p_platform, left(p_comment_id, 120), left(p_post_id, 120), left(p_parent_id, 120), left(p_author_id, 120), left(p_author_name, 160),
          left(coalesce(p_body, ''), 8000), case when p_sentiment in ('positive', 'neutral', 'negative', 'question', 'lead', 'spam') then p_sentiment end)
  on conflict (organization_id, platform, comment_id) do nothing
  returning id into cid;
  if cid is null then return jsonb_build_object('ok', true, 'duplicate', true); end if;
  perform public.emit_event(p_org, 'social.comment', 'social_comment', cid,
    jsonb_build_object('platform', p_platform, 'comment_id', p_comment_id, 'post_id', p_post_id, 'author', p_author_name,
                       'text', left(coalesce(p_body, ''), 1000), 'intent', p_sentiment));
  return jsonb_build_object('ok', true, 'id', cid);
end;
$fn$;
revoke all on function public.record_social_comment(uuid, text, text, text, text, text, text, text, text) from public, anon, authenticated;

-- ------------------------------------------------- admin-managed platform app credentials (central one-click model)
-- One row per video platform. mode:
--   central  = the platform admin's own app / API project serves every business (one-click connect)
--   per_user = every business brings its own credentials (the existing model; used when the platform
--              requires it, e.g. YouTube API quota is per Google Cloud project)
--   off      = the platform is not offered
-- Secrets are stored ONLY as an AES-256-GCM ciphertext (secret_enc, same format as channel_accounts.secret_enc).
-- No client policy exists on purpose: RLS is on and only the service role (server code) can read or write.
create table if not exists public.platform_apps (
  platform text primary key check (platform in ('tiktok', 'youtube')),
  mode text not null default 'per_user' check (mode in ('central', 'per_user', 'off')),
  client_id text check (client_id is null or char_length(client_id) <= 300),
  secret_enc text check (secret_enc is null or char_length(secret_enc) <= 8000),
  verified_at timestamptz,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.platform_apps enable row level security;
revoke all on public.platform_apps from anon, authenticated;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant select, insert, update, delete on public.platform_apps to service_role';
    execute 'grant execute on function public.record_social_comment(uuid, text, text, text, text, text, text, text, text) to service_role';
  end if;
end $$;

notify pgrst, 'reload schema';
