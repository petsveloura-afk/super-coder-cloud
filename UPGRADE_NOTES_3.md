# שדרוג Super Coder Cloud — סבב 3 (שלבים 1–2 מתוך 4, מצטבר)

ZIP מצטבר: כל קובץ של שלב 1 ושל שלב 2. העתק מעל הפרויקט באותם נתיבים. שני קבצי מיגרציה חדשים (הרץ לפי הסדר).

## שלב 1 — מיגרציה וליבה
- 20261113000001_video_platforms.sql — מרחיבה אילוצים (לא מצמצמת) ל-tiktok / youtube; טבלת platform_apps (central / per_user / off, סוד מוצפן, RLS ללא גישת לקוח).
- video-platforms-core.ts — מודל חיבור, תקציב מכסת YouTube, בוני OAuth, מפרשי תגובות, כללי פרסום.

## שלב 2 — חיבורים, פרסום וסנכרון תגובות
חדשים:
- 20261113000002_platform_apps_audited.sql — עמודות audited ו-last_check (תוספת).
- lib/social/video-api-core.ts — בוני בקשות YouTube / TikTok, סיווג שגיאות (reauth / quota / permission / transient).
- lib/social/video-accounts.ts — אישורים ואסימונים: מפתחות מרכזיים (מנהל) או עצמיים (עסק), רענון אסימון אוטומטי, חשבון שהתנתק מסומן לחיבור מחדש.
- lib/social/video-api.ts — כל הרשת מול YouTube / TikTok (העלאה בסטרימינג עם SSRF-guard קיים, תגובות, מענה, הסתרת ספאם).
- lib/social/video-publish.ts — פרסום פוסט מתוזמן ל-YouTube / TikTok. אפליקציה לא מאושרת = פרטי בלבד, והסטטוס נשמר בתוצאה.
- lib/social/video-comments.ts — תגובות YouTube / TikTok לאותו לוח תגובות של פייסבוק / אינסטגרם: אותם social_settings, טריגר האוטומציה social.comment, ספאם מוסתר, טיוטת סוכן, מענה אוטומטי (לא לתלונות ולא מתחת לתגובות-משנה). סנכרון ראשון מסתכל 3 ימים אחורה בלבד.
- lib/social/video-oauth.ts + app/api/oauth/{youtube,tiktok}/{start,callback}/route.ts — "חבר" בלחיצה (מרכזי) או במפתחות העסק. state בעוגיה ובהשוואה זמן-קבוע, האסימונים לא מגיעים לדפדפן.
- app/api/cron/video/route.ts — סנכרון תגובות (עסק אחד לכל 8 דקות; במצב מרכזי יש תקציב יומי משותף למכסת YouTube).
- integrations/video-actions.ts — שמירת מפתחות אפליקציה עצמיים (מוצפנים) וניתוק.
- tests: video-platforms-core, video-api-core, video-wiring.
תוספות לקבצים קיימים (אפס שורות הוסרו, נבדק בהשוואה לקובץ המקורי):
- lib/social/publish.ts — 9 שורות: הפלטפורמות youtube / tiktok מועברות למודול החדש; כל הנתיב של מטא ולוגיקת הסטטוס / ניסיונות חוזרים נשארו כפי שהיו.
- lib/ops/self-clock-core.ts — משימת "video" בשעון העצמי. .github/workflows/jobs.yml — שלב חדש.
- lib/i18n/dictionaries/{he,en,ar}.json — integrations.video (8 מפתחות זהים).

## אימות (הורץ בפועל)
- 35 בדיקות (22 + 7 + 6) עוברות על Node 22 עם מעטפת vitest מינימלית. בדיקת תחביר (הסרת טיפוסים) עברה על כל קבצי השרת החדשים והערוכים.
## לא נבדק — חשוב
- tsc, ESLint, 2,023 הבדיקות הקיימות (כולל railway-self-clock ו-api-routes-auth-guard שנוגעות בקבצים שנוספו להם), Postgres אמיתי ו-next build: אין כאן רשת / pnpm / node_modules. הרץ אצלך pnpm test && pnpm exec tsc --noEmit לפני העלאה, ותקן אותי אם יש שגיאת טיפוסים.
- שום קריאה אמיתית ל-Google / TikTok. עלויות היחידות של YouTube ופענוח TikTok לא אומתו מול אפליקציה מאושרת.
- תגובות TikTok: קיימות רק ב-Business API הנפרד. עד שהעסק מזין business_id מאושר החשבון מדולג עם סיבה ברורה, והסנכרון תלוי ב-video_id של פוסטים שפורסמו (שעדיין לא נשמר אוטומטית אחרי פרסום) — כלומר בפועל תגובות TikTok עוד לא יזרמו. זו הפרה ידועה, לא באג נסתר.
- הוספת "tiktok" / "youtube" ל-social_posts.platforms: קוד קיים שמניח רק facebook / instagram (למשל מסכי הסושיאל) לא נסרק כולו; ייבדק בשלב 3 יחד עם הממשק.
## הבא
שלב 3: כרטיס ניהול (מצב לכל פלטפורמה, שמירת סוד כתיבה-בלבד, בדיקת אישורים) וממשק העסק (כרטיס ערוצי וידאו, מתגים בסטודיו, קיבוץ עמוד האינטגרציות). שלב 4: סוכנים.
