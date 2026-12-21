# محتوى تطبيق «تعالوا أخبركم»

هذا المستودع يحفظ قائمة حلقات القناة التي يقرؤها التطبيق من:

```
https://raw.githubusercontent.com/javamohammed/taalawokhbirkom-content/main/content/content.json
```

## كيف يعمل

- كل 6 ساعات يشغّل GitHub Actions السكربت `scripts/update-content.mjs`.
- السكربت يقرأ خلاصة القناة العامة في يوتيوب (آخر 15 فيديو) دون مفتاح API، ويضيف الحلقات الجديدة إلى `content/content.json` ويحتفظ بالقديمة.
- يعرف إن كانت الحلقة عمودية (Short) أو أفقية، ويخمّن محورها من كلمات العنوان والوصف (`content/topics.json`)، ويستخرج الأحاديث والآيات من الوصف.
- إذا تغيّر شيء يحفظ الملف تلقائياً، فيراه التطبيق في المرة التالية التي يُفتح فيها.

## التعديل اليدوي

عدّل `content/overrides.json` من موقع GitHub مباشرة. المفتاح هو رقم الفيديو (الجزء بعد `v=` في الرابط):

```json
"nAsW6-1vNC4": {
  "topic": "adab",
  "title": "عنوان مختلف",
  "hidden": true,
  "sources": ["«الحديث» (متفق عليه)"],
  "activity": "نشاط منزلي للوالدين",
  "quiz": [{ "question": "سؤال؟", "choices": ["صحيح", "خطأ"], "answerIndex": 0 }]
}
```

المحاور المتاحة: `adab` آداب، `akhlaq` أخلاق، `quran` قرآن، `creation` خلق الله، `letters` حروف وأرقام، `health` صحة وسلامة.

بعد الحفظ يعمل السكربت تلقائياً. ويمكن تشغيله يدوياً من تبويب Actions ثم Update content ثم Run workflow.

## التشغيل محلياً

```bash
node --test 'test/*.test.mjs'
node scripts/update-content.mjs
```
