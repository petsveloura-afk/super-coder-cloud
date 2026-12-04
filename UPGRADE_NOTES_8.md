# Upgrade 8 — TikTok upload fix + free marketing-grade video studio + shared agent knowledge (wave 64)

Additive only. Nothing removed; the wave 63 video maker is kept as one of three ways to make a video.

## 1. Why TikTok did not upload (fixed)
The publisher sent TikTok only the video's address ("Direct Post by URL"). TikTok accepts that only from a domain verified in its developer
portal — a storage address never is, so every TikTok post was refused (and the post looked like it needed Facebook to "succeed").
`lib/social/video-api.ts` now sends the **file itself** (`FILE_UPLOAD`, in chunks per TikTok's rules — `tiktokChunkPlan`) first; the URL way stays as
the fallback. A TikTok-only (or YouTube-only) post is a normal post: a network that fails never needs Facebook.
Also: TikTok / YouTube now show a connected / not-connected badge like Facebook / Instagram, the editor says which ticked network is not connected,
and "no video" errors are explained in plain words (`needs_video`).

## 2. Free video studio — marketing grade, no credits
`components/social/free-video-studio.tsx` (the first tab of the editor's video maker for TikTok / YouTube):
- **Director** (`video-plan-core.ts` + `free-video-actions.ts`): the free routed AI reads the post and writes the whole video — hook, scenes, captions,
  key words, a picture description per scene, motion and transition per scene, mood, palette. Strict brief: 100 % about the post's own topic.
  No AI answer → a plan from the post's own sentences, so it never fails.
- **Pictures**: a picture per scene from the platform's FREE chain (free AI tiers → real photos → a designed card), each from ITS sentence plus one shared
  "visual world" so all shots look like one film. No credits are reserved anywhere in this path.
- **Renderer** (`video-render.ts`): camera moves, colour grade, scrims, vignette, floating light, kinetic captions that pop word by word (key words in the
  accent colour with an underline sweep, right-to-left aware), story progress bar, brand tag, call-to-action card, fade / slide / zoom / wipe / flash
  transitions cut on the beat, soft fade-out. HD (1080 × 1920) option.
- **Sound**: generated music that fits the mood + sound effects (hit on the opening, whoosh at every cut, riser before the call to action, pop on the key word).
- **Allowance**: a few free videos every month per business (`FREE_VIDEO_PER_MONTH`, default 5; `unlimited` lifts it); the **platform admin is never limited**.
  When the allowance is used up the editor offers the credits way. Counted in `social_free_video_runs` (the app works before the migration; the allowance is simply not enforced until it exists).
- **Choice**: three tabs — *Free pro studio* · *Quick with AI pictures (credits)* · *AI video (credits)*.

## 3. Smarter, more consistent agents
- One playbook (`NETWORK_PLAYBOOK` / `networkGuide` in `networks-core.ts`): how to write for Facebook / Instagram / TikTok / YouTube. The AI operator and the
  marketing agent (when networks are chosen) use it; the operator looks up the connected networks once per plan instead of once per post.

## Deploy
1. Run `supabase/migrations/20261115000001_free_video_studio.sql` (one new table, nothing existing touched).
2. Deploy the web app. For free pictures at least one free provider should be configured (Cloudflare / Hugging Face / Together / Pexels / Pixabay — Openverse and the brand card work with no key).
3. TikTok needs the `video.publish` scope on the connected account; until the app is audited TikTok keeps posts private (SELF_ONLY).
