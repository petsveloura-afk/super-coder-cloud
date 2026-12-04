# Wave 67 - TikTok frame_rate_check_failed
Server converts the video to constant 30fps H.264 MP4 (ffmpeg-static) before sending to TikTok.
Upload ALL files incl. pnpm-lock.yaml + pnpm-workspace.yaml, then redeploy (npm install runs on deploy). No migration.
If ffmpeg is unavailable the original video is sent as before.
