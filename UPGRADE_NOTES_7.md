# Upgrade 7 — smart publishing + automatic professional video (wave 63)

Additive only: nothing removed, no existing behaviour changed except that two things that used to end in an error now just work.

## 1. A network that is not connected no longer breaks the post
`lib/social/publish.ts` (same per-network code, now in one `attempt` function):
- a network that is **not connected** is marked `skipped` (not failed) and does not count against the post → Facebook missing + TikTok ok = **published**
- if **none** of the chosen networks is connected, the post is **rerouted** to the connected networks that can carry it as it is (picture / video); `results._rerouted` lists them
- nothing connected anywhere → still ends "failed" with the clear "not connected" hint
- the posts board no longer shows skipped networks as errors; scheduling tells the person in plain words where the post will go
  (`social.scheduledSmart` / `scheduledNoneConnected` / `scheduledVideoAuto`)

## 2. TikTok / YouTube always get a professional video
- **In the editor** (new panel when TikTok / YouTube is ticked): "Create a professional video with music" —
  `components/social/auto-video.tsx`. The post's own sentences become scenes (hook → key points → call to action); each scene gets a picture made
  from ITS sentence (so every shot matches the topic), camera motion, captions, cross-fades on the beat, and a soundtrack that fits the mood of the post
  (offer / calm / premium / playful / friendly). Rendered and recorded in the browser (MP4 where supported), uploaded and attached.
  Pure logic: `lib/social/storyboard-core.ts`; WebAudio synth: `lib/social/music-engine.ts`.
- **Without clicking anything**: scheduling a TikTok / YouTube post with no video no longer errors. The post is marked `media_pending = video`, the
  background filler makes a topic-matched clip (vertical for TikTok, wide for YouTube), and if it is still missing at the moment of publishing
  `lib/social/auto-video.ts` makes it right then (art director describes the scene → Pexels / Pixabay clip → attached to the post).
  Agents / operator / team drafts for these networks get the same treatment.
- Needs `PEXELS_API_KEY` or `PIXABAY_API_KEY` for the background clip (the same keys the image chain already uses).

## About the music
The soundtrack is synthesized by the platform (royalty-free, exactly as long as the video). TikTok's own sound library cannot be attached by any
outside app: the Content Posting API has no sound selection and the sounds are licensed inside TikTok only — so for a trending sound the owner adds it
in the TikTok app. The panel says so.

## Deploy
No migration. Deploy the web app.
