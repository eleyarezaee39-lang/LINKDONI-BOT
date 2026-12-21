# LINKDONI-BOT

ربات مدیریت لینکدونی تلگرام با Cloudflare Workers و Telegram Bot API.

## امکانات

- مدیریت ربات فقط توسط شناسه‌های مدیر که در `ADMIN_IDS` تعریف می‌شوند.
- تنظیم کانال مقصد با دستور `/setchannel @ChannelUsername`.
- انتشار مستقیم پیام، عکس و محتوای ارسالی مدیران با حفظ قالب اصلی.
- تعریف کاربران مجاز با `/allow USER_ID` و لغو دسترسی با `/deny USER_ID`.
- ارسال پیشنهاد کاربران مجاز برای تأیید مدیر؛ انتشار فقط با دکمه تأیید انجام می‌شود.
- محافظت webhook با secret token.
- ذخیره تنظیمات کاربران و کانال در Cloudflare KV.

## پیش‌نیازها

- حساب Cloudflare
- توکن ربات از BotFather
- شناسه عددی تلگرام مدیر یا مدیران
- ربات باید در کانال مقصد مدیر باشد و اجازه ارسال پیام داشته باشد.

## تنظیم Cloudflare

1. در Cloudflare یک Worker با نام `linkdoni-bot` بساز یا این پروژه را با Wrangler منتشر کن.
2. یک KV Namespace با نام دلخواه بساز.
3. شناسه KV را در `wrangler.jsonc` جایگزین `REPLACE_WITH_KV_NAMESPACE_ID` کن.
4. این متغیرها را در Worker > Settings > Variables and Secrets تنظیم کن:
   - `BOT_TOKEN` به‌صورت Secret
   - `ADMIN_IDS` به‌صورت متن؛ چند شناسه با کاما جدا شوند، مثل `123456789,987654321`
   - `WEBHOOK_SECRET` به‌صورت Secret؛ یک رشته تصادفی 1 تا 256 کاراکتری
5. در بخش Bindings، KV Namespace را با نام دقیق `LINKDONI_KV` به Worker وصل کن.
6. Worker را Deploy کن.

## تنظیم webhook

بعد از انتشار Worker، آدرس Worker را جایگزین مقادیر زیر کن و این درخواست را اجرا کن:

```bash
curl -X POST "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://YOUR-WORKER.workers.dev","secret_token":"YOUR_WEBHOOK_SECRET"}'
```

توکن را در چت یا در فایل‌های مخزن قرار نده.

## دستورهای ربات

- `/start` شروع و نمایش پنل
- `/help` راهنما
- `/setchannel @ChannelUsername` تعیین کانال مقصد
- `/allow USER_ID` مجازکردن کاربر برای ارسال پیشنهاد
- `/deny USER_ID` لغو دسترسی کاربر
- `/users` نمایش کاربران مجاز

مدیران با ارسال پیام یا عکس، محتوا را مستقیماً منتشر می‌کنند. کاربران مجاز پیشنهاد می‌فرستند و مدیر باید آن را تأیید کند.

## نکته درباره دکمه‌ها

Telegram Bot API امکان انتخاب رنگ اختصاصی برای دکمه‌های inline را نمی‌دهد؛ ظاهر دکمه‌ها را برنامه تلگرام تعیین می‌کند.


## LINKDONI X ULTRA

- دستیار هوشمند مدیران از پنل فعال می‌شود و فقط برای شناسه‌های تعریف‌شده در `ADMIN_IDS` قابل استفاده است.
- برای خروج از حالت دستیار از دستور `/aistop` استفاده کن.
- دستیار فقط برای نگارش و پردازش متن است و به‌صورت خودکار هیچ پستی منتشر نمی‌کند.
- آمار انتشار، زمان‌بندی و خطاها در پنل ULTRA ثبت می‌شود.
- زمان‌بندی‌های ناقص امکان تلاش مجدد فقط برای مقصدهای ناموفق را دارند.
- برای دستیار هوشمند، binding هوش مصنوعی با نام دقیق `AI` در `wrangler.jsonc` تعریف شده است؛ حساب Cloudflare باید دسترسی Workers AI داشته باشد.
