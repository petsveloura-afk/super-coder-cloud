# Wave 69 - Studio video rendered on the server (TikTok / YouTube)

Posts with no video of their own (agent drafts, scheduled TikTok/YouTube posts) used to get a plain stock clip (no captions, no sound).
Now the Motion Studio video is rendered on the server with the SAME drawing code as the editor:
director script -> a picture per scene from the FREE image chain (no credits) -> animated word-by-word captions (Hebrew/Arabic RTL),
camera moves, transitions, progress bar, brand tag, call-to-action card -> synthesized music + sound effects -> 30 fps H.264/AAC MP4.

* New: server-audio.ts, server-studio-core.ts, server-studio.ts (+ test)
* Hooked into: auto-video.ts (at publish time) and brain.ts fillPendingMedia (background render, never blocks the cron)
* Fallback: if the studio fails / is off, the stock clip is used exactly as before.
* New dependency: @napi-rs/canvas (prebuilt, no install scripts). Upload pnpm-lock.yaml + pnpm-workspace.yaml too.
* Env (optional): STUDIO_SERVER_VIDEO=off  disables it;  STUDIO_VIDEO_HD=1  renders 1080p instead of 720p.
* TikTok drafts (inbox) cannot carry a caption - that is a TikTok API limit.
