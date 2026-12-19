# שדרוג 17 — הודעות לקוח לא הולכות לאיבוד כשמסד הנתונים נתקע + הרצות מתוזמנות שלא נתקעות (תוספות בלבד)

## מה נמצא
1. `loadAccountByToken` בלע שגיאת מסד נתונים והחזיר `null` → נתיבי `whatsapp_qr` ו־`telegram_user` ענו **404** ("אין חשבון"). הגשר מפרש 404 כדחייה סופית, לא שומר את ההודעה ולא מנסה שוב — ההודעה נעלמה, לא הופיעה בתיבת ההודעות והסוכן לא ענה.
2. שגיאת Zhipu `Unknown Model` (HTTP 400) סווגה כ"אחר" ללא מנוחה, ולכן נוסתה מחדש בכל הודעה ובזבזה זמן לפני שהנתב עבר לספק הבא.
3. ב־GitHub Actions: `Keep alive` נכשל ו־`Automation jobs` בוטל אחרי ~8 דקות כי קריאות `curl` בלי `-m` נתקעו כשהאפליקציה לא ענתה.

## מה תוקן
- `apps/web/lib/channels/accounts.ts`: נוספה `loadAccountByTokenChecked` (הפונקציה הקיימת לא שונתה). היא מבחינה בין "אין חשבון" לבין "המסד נכשל".
- `apps/web/app/api/channels/whatsapp_qr/[token]/route.ts` ו־`telegram_user/[token]/route.ts`: כשל במסד מחזיר **503**; הגשר שומר את ההודעה ומנסה שוב (outbox קיים). 404 נשאר רק לטוקן שבאמת לא קיים.
- `apps/web/lib/ai/router-core.ts`: `unknown model` מסווג "מודל לא זמין" (מנוחה של 12 שעות). שאר הסיווגים לא השתנו.
- `.github/workflows/jobs.yml` ו־`keepalive.yml`: `curl -m` לכל צעד, ו־`timeout-minutes` של Automation jobs הועלה ל־12.
- `apps/web/lib/ops/self-clock.ts`: בכל עלייה של האפליקציה היא מתזמנת מחדש את ה־pg_cron במסד, ו־`meta-inbound-sync` חזר בכל פעם לברירת המחדל של **30 שניות**. עכשיו הוא נקבע ל־5 דקות (השעון הפנימי של האפליקציה כבר מריץ אותו כל דקה).
- בדיקה חדשה: `apps/web/tests/unit/channel-token-503.test.ts`.

## נבדק
64 בדיקות הגשר, בדיקות הנתב, `team-health`, `whatsapp-reply-reliability`, `wa-qr-agent-answers` והבדיקה החדשה עוברות. אין שגיאות טיפוסים בקבצים שנגעתי בהם. לא הורצה סוויטת האפליקציה המלאה, ולא נבדק מול וואטסאפ או Supabase חיים.

## מחוץ לקוד (Railway / ספקים)
- ודאו שרץ גשר אחד בלבד על כל מספר (בדקו `WA_BRIDGE_URL` ב־astonishing-victory; עצרו את העותק השני, בלי למחוק את ה־Volume של החי).
- הוסיפו מפתח AI נוסף (Groq / Cerebras / OpenRouter) והגדירו `AI_ZHIPU_MODELS=glm-4.5-flash`.
- אמתו את הדומיין `mail.supercoder.agency` ב־Resend (רשומות DNS) — כרגע המיילים נדחים ב־403.
