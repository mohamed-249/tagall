# TagAllBot Multi

نسخة متعددة المستخدمين من TagAllBot، مع تشغيل **جلسة WhatsApp واحدة فقط في اللحظة نفسها**. التحكم في الربط يتم عبر Telegram، بينما أوامر المجموعات تُنفّذ من حساب WhatsApp المرتبط.

## طريقة الاستخدام
1. افتح بوت Telegram وأرسل `/start`.
2. أرسل `/connect` ثم رقم واتساب بصيغة دولية، أرقام فقط.
3. سيصل رمز الربط المكوّن من 8 خانات في محادثة Telegram الخاصة بك.
4. أدخل الرمز داخل WhatsApp من الأجهزة المرتبطة.
5. بعد نجاح الربط، استخدم أوامر واتساب `.help` و`.tagall`.
6. عند الانتهاء أرسل `/disconnect` حتى يستطيع مستخدم آخر الربط.

لا يمكن لمستخدم ثانٍ أخذ الجلسة النشطة. يجب على صاحب الجلسة الحالية إنهاؤها أولاً.

## أوامر Telegram
- `/start` أو `/help`
- `/connect`
- `/status`
- `/disconnect`

## أوامر WhatsApp
داخل المجموعة:
- `.help`
- `.ping`
- `.groupid`
- `.tagall`

من دردشة حساب واتساب مع نفسه:
- `.addadmin 201XXXXXXXXX`
- `.removeadmin 201XXXXXXXXX`
- `.listadmins`
- `.allowgroup GROUP_ID`
- `.denygroup GROUP_ID`

الأدمنز والمجموعات وفترات التهدئة محفوظة بشكل منفصل لكل مستخدم Telegram. المنشن متاح للأدمنز المسجلين وفي المجموعات المفعّلة فقط، مع حد أقصى وتهدئة زمنية.

## متغيرات Render
أضف في Environment:

| Key | Value |
|---|---|
| `DATABASE_URL` | رابط PostgreSQL |
| `PGSSL` | `false` أو `true` حسب مزود قاعدة البيانات |
| `TELEGRAM_BOT_TOKEN` | توكن بوت Telegram |
| `SESSION_ENCRYPTION_KEY` | مفتاح عشوائي 64 خانة hex |
| `PUPPETEER_EXECUTABLE_PATH` | `/usr/bin/chromium` |
| `TAGALL_COOLDOWN_SECONDS` | `900` |
| `MAX_MENTIONS_PER_MESSAGE` | `40` |

لإنشاء مفتاح تشفير في Termux:
`openssl rand -hex 32`

احتفظ بنسخة آمنة من `SESSION_ENCRYPTION_KEY`. فقدانه يعني عدم القدرة على استعادة جلسات WhatsApp المحفوظة. لا تضع التوكن أو المفتاح في GitHub ولا ترسلهما في المحادثات.

## Render المجاني
خدمة الويب يمكن تشغيلها على خطة Render المجانية، لكن الخدمة قد تدخل في الخمول وقد تتوقف. قاعدة البيانات المجانية لدى Render لها قيود وقد تكون مؤقتة حسب الخطة المتاحة. لا توجد ضمانة تشغيل دائم. جلسات WhatsApp تُحفظ مشفرة في PostgreSQL باستخدام RemoteAuth، وليس على قرص Render المحلي.

## ملاحظات
- هذه الحزمة تستخدم `whatsapp-web.js`، وهي واجهة غير رسمية وقد تتعطل مع تحديثات WhatsApp أو تؤدي إلى تقييد الحساب. استخدمها فقط مع موافقة أعضاء المجموعة وضمن قواعد WhatsApp.
- لا تشارك رمز الربط مع أي شخص.
- لا ترفع `.env` أو أي ملفات جلسات إلى GitHub.
- اختبر أولاً في مجموعة تجريبية وبموافقة المشاركين.
