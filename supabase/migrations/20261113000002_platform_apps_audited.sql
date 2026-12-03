-- Upgrade round 3, stage 2 — one more column on the new platform_apps table (additive).
-- audited: the admin says the app / Google Cloud project passed the platform's audit, so posts may be public.
-- Unaudited apps are limited by the platforms to private posts (YouTube) / SELF_ONLY (TikTok).
alter table public.platform_apps add column if not exists audited boolean not null default false;
-- shown in the admin card: the last time the stored credentials were checked and the result
alter table public.platform_apps add column if not exists last_check text check (last_check is null or char_length(last_check) <= 300);
notify pgrst, 'reload schema';
