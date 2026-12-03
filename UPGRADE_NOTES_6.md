# Upgrade 6 — one social-network logic for the whole platform (wave 62)

Problem: the AI Operator answered "אין כלי ליצירת פוסט בטיקטוק" and every agent / the autopilot were hard-wired to Facebook (+ Instagram),
although the TikTok / YouTube publishing module already existed. Nothing was deleted or changed in behaviour — everything below is additive.

## The new shared brain
`apps/web/lib/social/networks-core.ts` (pure, unit-tested) — the single source of truth used by the operator, the marketing agent, the
smart team, the autopilot and the posts board:
- networks: facebook / instagram / tiktok / youtube, what each one needs (TikTok + YouTube = video, Instagram = picture or video)
- `parseNetworks` / `parseNetworkArg` — understands "תעלה פוסט לטיקטוק", "בפייסבוק ובטיקטוק וליוטיוב", "בכל הרשתות", "post on all networks" (he / en / ar)
- `resolvePostTargets` — the rules:
  - a network that is **named** is always kept; if it is not connected the publisher reports `not_connected` on it and the other networks still go out
  - **"all networks"** = every connected network that can carry the post (no Facebook connected → it still goes to the others; nothing connected → a Facebook draft, never lost)
  - a **draft** keeps what was asked (the video can be added later); a **scheduled** post goes only where it can really publish, the rest are reported as skipped

## Where it is wired
- **סוכן ביצוע (Operator)**: `draft_post` now takes `platforms` (facebook / instagram / tiktok / youtube / all), `image_url`, `video_url`; the person's own words
  decide the networks if the model leaves them out; warnings (he / en / ar) for not-connected / needs-video / needs-picture; the model writes the post itself when only
  "post something on TikTok" is said.
- **Marketing agent**: optional `config.networks` ("tiktok,youtube" | "all"). No config = exactly as before.
- **Smart team** (`social.save_draft`): optional `platforms`; the networks named in the task reach the draft.
- **Autopilot**: new "TikTok / YouTube" choice (own column `social_autopilot.extra_networks`) — the videos it makes also go there, only when connected.
- **Posts board**: TikTok / YouTube checkboxes in the editor, labels everywhere, server validation (scheduling a TikTok / YouTube post needs a video; a draft does not).
- Publishing itself (`publishDuePosts` → `video-publish.ts`) is unchanged.

## To deploy
1. Run the migration `supabase/migrations/20261114000001_social_networks_everywhere.sql` (adds one column with a default; drops nothing).
   Before it runs, everything works — the autopilot's TikTok / YouTube choice simply stays empty.
2. Deploy the web app. Connect TikTok / YouTube under Integrations (already built) — in the admin "platform apps" card or with the business's own keys.
3. TikTok / YouTube stay private (SELF_ONLY / private) until the admin marks the app as audited — that is the platforms' rule, already handled.
