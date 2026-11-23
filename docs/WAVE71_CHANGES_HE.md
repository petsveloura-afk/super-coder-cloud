# גל 71 — חיזוק אבטחה ועומק סוכנים (תוספות בלבד)

כל השינויים הם תוספות. לא נמחק, לא הוסר ולא נשכתב דבר קיים. אין מיגרציות חדשות ואין שינוי בלוגיקה עסקית.

## קבצים חדשים
| קובץ | תפקיד |
|---|---|
| `apps/web/lib/team/doctrine-plus.ts` | עומק מקצועי נוסף לכל 13 תפקידי הסוכנים + כללי בטיחות משותפים לצוות |
| `apps/web/lib/ai/security-notice-core.ts` | הערת "אמון בקלט" קצרה ואידמפוטנטית לכל קריאת AI |
| `apps/web/tests/unit/doctrine-plus.test.ts` | בדיקות לעומק הסוכנים (כיסוי כל התפקידים, תוספת בלבד, גודל) |
| `apps/web/tests/unit/input-trust-notice.test.ts` | בדיקות להערת האמון והחיבור ל-`runAISystem` |
| `apps/web/tests/unit/rls-coverage-guard.test.ts` | שומר קבוע: כל טבלה חדשה במיגרציה חייבת RLS |
| `apps/web/tests/unit/security-headers-hardening.test.ts` | נועל את הדרות האבטחה והחריגים (PayPal, הטמעות) |

## קבצים שעודכנו (שינוי נקודתי)
- `apps/web/lib/team/doctrine.ts` — `expertisePrompt` מצרפת אחרי המומחיות הקיימת את `doctrine-plus`. כל התוכן הקיים נשמר ראשון.
- `apps/web/lib/ai/run-system.ts` — `system: withInputTrust(input.system)`. פרומפטים שכבר מכילים `SECURITY RULES` לא משתנים.
- `apps/web/next.config.ts` — `Permissions-Policy` מוסיפה חסימה של `usb, serial, hid, bluetooth, midi, accelerometer, gyroscope, magnetometer, display-capture`. נבדק שאף רכיב לא משתמש בהם (הקלטת הסטודיו היא מ-canvas בלבד). הוראת התשלום של PayPal בדפי החיוב נשמרה.

## ממצאי ביקורת (ללא שינוי קוד)
- **RLS:** 145 מתוך 145 טבלאות מכוסות (26 טבלאות הליבה דרך הלולאה ב-`20261015000006_rls.sql`, כל השאר במפורש).
- **אבטחה:** אין סודות בקוד, אין `eval`, אין `dangerouslySetInnerHTML`; ה-webhooks של Twilio מאמתים חתימה, ה-hooks הנכנסים מאמתים טוקן + גודל + קצב.
- **כפילויות שמות (16):** רובן שמות דומים בתחומים שונים. שתיים שכדאי לבדוק ידנית בעתיד: `saveAgentAction` (`agents` / `ai-agents`) ו-`createTaskAction` (`tasks` / `ai-team`).
- **אזהרות lint (8):** ארבע מהן ניווט `window.location` בקומפוננטות האינטגרציה. לא שונו בכוונה — ייתכן שהן מכוונות לניתוב OAuth / API שדורש טעינה מלאה.

## לא נבדק בסביבה זו
בדיקות RLS מול Postgres אמיתי (`pnpm test:db`), בדיקות E2E ו-`pnpm build` — דורשות Supabase מקומי / אפליקציה רצה. מומלץ להריץ אותן ב-CI לפני פריסה.
