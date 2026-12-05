# Wave 70 - studio finish for the server-rendered video (TikTok / YouTube)

Drawn ON TOP of every frame the existing renderer paints - nothing existing is replaced:
* a pop-in icon badge per scene that matches the scene's topic (landing page, discount, chart, chat, clock, ... 16 icons, Hebrew / Arabic / English keywords) with a ring burst
* flash + shock ring on the first frames (the hook), light sweep on every cut, floating light particles, cinematic vignette
* confetti burst when the call-to-action arrives
* sharper encode (crf 18), a different camera angle per scene in the picture prompts, and extra direction for the AI director (concrete topic-related subjects, punchy captions)

Files: new studio-fx.ts (+ test); changed server-studio-core.ts (draws the finish after renderFrame), server-studio.ts (prompts); .env.example (STUDIO_FX).
Env (optional): STUDIO_FX=off drops the finish. Everything else unchanged. If the finish ever throws it switches itself off and the video continues without it.
No new dependency, no migration. Upload over the previous packages, same paths (this .env.example is the complete file).
