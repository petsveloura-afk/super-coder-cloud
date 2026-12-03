# Fix: TikTok connects on TikTok's side but the platform does not show it as connected

Cause: the profile request asked for the `username` field, which needs the extra scope `user.info.profile`.
The app only has `user.info.basic`, so TikTok rejected the request and the connection was not saved.

Change: apps/web/lib/social/video-api-core.ts - the request now asks for `open_id,display_name` only.
No migration. Copy the file over the project at the same path and redeploy (Railway builds on push).
After deploying: remove the old app entry in TikTok (Settings > Security and permissions > Apps) and connect again.
