import { ADMIN_APP_HTML, verifyTelegramInitData } from "./admin-app.js";
const API = "https://api.telegram.org";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function adminIds(env) {
  return (env.ADMIN_IDS || "").split(",").map((x) => x.trim()).filter(Boolean);
}

function isAdmin(id, env) {
  return adminIds(env).includes(String(id));
}

async function schedulePrivateMessageCleanup(env, chatId, messageId, delayMs = 60 * 1000) {
  if (!env.DB || !chatId || !messageId) return;
  await ensureD1Fallback(env);
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS linkdoni_message_cleanup (" +
    "chat_id TEXT NOT NULL, message_id INTEGER NOT NULL, delete_at INTEGER NOT NULL, " +
    "attempts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(chat_id, message_id))"
  );
  await env.DB.prepare(
    "INSERT INTO linkdoni_message_cleanup (chat_id, message_id, delete_at, attempts) " +
    "VALUES (?, ?, ?, 0) ON CONFLICT(chat_id, message_id) DO UPDATE SET delete_at=excluded.delete_at, attempts=0"
  ).bind(String(chatId), Number(messageId), Date.now() + delayMs).run();
}

async function cleanupExpiredPrivateMessages(env) {
  if (!env.DB) return;
  await ensureD1Fallback(env);
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS linkdoni_message_cleanup (" +
    "chat_id TEXT NOT NULL, message_id INTEGER NOT NULL, delete_at INTEGER NOT NULL, " +
    "attempts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(chat_id, message_id))"
  );
  const due = await env.DB.prepare(
    "SELECT chat_id, message_id, attempts FROM linkdoni_message_cleanup " +
    "WHERE delete_at <= ? ORDER BY delete_at LIMIT 100"
  ).bind(Date.now()).all();
  for (const item of due.results || []) {
    try {
      await tg(env, "deleteMessage", { chat_id: item.chat_id, message_id: Number(item.message_id) });
      await env.DB.prepare(
        "DELETE FROM linkdoni_message_cleanup WHERE chat_id = ? AND message_id = ?"
      ).bind(String(item.chat_id), Number(item.message_id)).run();
    } catch (error) {
      const attempts = Number(item.attempts || 0) + 1;
      if (attempts >= 5) {
        await env.DB.prepare(
          "DELETE FROM linkdoni_message_cleanup WHERE chat_id = ? AND message_id = ?"
        ).bind(String(item.chat_id), Number(item.message_id)).run();
      } else {
        await env.DB.prepare(
          "UPDATE linkdoni_message_cleanup SET attempts = ?, delete_at = ? WHERE chat_id = ? AND message_id = ?"
        ).bind(attempts, Date.now() + 60 * 1000, String(item.chat_id), Number(item.message_id)).run();
      }
      console.warn("Private message cleanup attempt failed", item.chat_id, item.message_id, error);
    }
  }
}

async function tg(env, method, payload) {
  if (!env.BOT_TOKEN) throw new Error("BOT_TOKEN is not configured");
  if (payload?.reply_markup?.inline_keyboard) {
    payload = { ...payload, reply_markup: adminStyledKeyboard(payload.reply_markup) };
  }
  const response = await fetch(`${API}/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  let data;
  try { data = await response.json(); }
  catch { throw new Error("Telegram returned an unreadable response (HTTP " + response.status + ")"); }
  if (!response.ok || !data.ok) {
    const description = String(data.description || "");
    // Telegram returns 400 when an edit leaves a message and its markup unchanged.
    // This is an idempotent no-op, not a webhook failure; treat it as success.
    if (
      Number(data.error_code || response.status) === 400 &&
      /^Bad Request: message is not modified$/i.test(description) &&
      ["editMessageText", "editMessageCaption", "editMessageReplyMarkup"].includes(method)
    ) {
      return data.result ?? true;
    }
    const error = new Error(description || "Telegram API error (HTTP " + response.status + ")");
    error.errorCode = Number(data.error_code || response.status);
    error.retryAfter = Number(data.parameters?.retry_after || 0);
    if (error.errorCode === 429) {
      try {
        await recordUltraEvent(env, {
          type: "telegram_rate_limit",
          method,
          retryAfter: error.retryAfter,
          text: "تلگرام محدودیت سرعت اعمال کرد؛ retry_after=" + (error.retryAfter || "نامشخص") + " ثانیه"
        });
      } catch {}
    }
    throw error;
  }
  if (method === "sendMessage" && data.result?.chat?.type === "private" && !payload?.reply_markup) {
    try {
      await schedulePrivateMessageCleanup(env, data.result.chat.id, data.result.message_id);
    } catch (cleanupError) {
      console.error("Could not schedule temporary bot message cleanup", cleanupError);
    }
  }
  return data.result;
}

async function sendText(env, chatId, text, extra = {}) {
  return tg(env, "sendMessage", {
    chat_id: chatId,
    text,
    ...extra,
  });
}

async function setAdminMenuButton(env, chatId) {
  if (!env.WEBAPP_URL || !String(env.WEBAPP_URL).startsWith("https://")) return;
  try {
    await tg(env, "setChatMenuButton", {
      chat_id: chatId,
      menu_button: {
        type: "web_app",
        text: "LINKDONI X",
        web_app: { url: env.WEBAPP_URL },
      },
    });
  } catch (error) {
    // Menu setup must never block the existing bot commands or admin panel.
    console.error("Could not configure Telegram admin menu button", error);
  }
}

const d1FallbackReady = new WeakMap();

async function ensureD1Fallback(env) {
  if (!env.DB) throw new Error("D1 binding DB is not configured; KV quota fallback is unavailable.");
  let ready = d1FallbackReady.get(env.DB);
  if (!ready) {
    ready = env.DB.exec(
      "CREATE TABLE IF NOT EXISTS linkdoni_kv_fallback (" +
      "key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER, updated_at INTEGER NOT NULL)"
    ).then(() => env.DB.exec(
      "CREATE INDEX IF NOT EXISTS idx_linkdoni_kv_fallback_expiry ON linkdoni_kv_fallback(expires_at)"
    ));
    d1FallbackReady.set(env.DB, ready);
  }
  try {
    await ready;
  } catch (error) {
    d1FallbackReady.delete(env.DB);
    throw error;
  }
}

function isKvCapacityError(error) {
  return /limit exceeded|quota exceeded|write limit|too many writes|daily.*limit/i
    .test(String(error?.message || error || ""));
}

async function d1FallbackGet(env, key) {
  await ensureD1Fallback(env);
  const row = await env.DB.prepare(
    "SELECT value, expires_at FROM linkdoni_kv_fallback WHERE key = ?"
  ).bind(String(key)).first();
  if (!row) return null;
  if (row.expires_at !== null && Number(row.expires_at) <= Date.now()) {
    await env.DB.prepare("DELETE FROM linkdoni_kv_fallback WHERE key = ?")
      .bind(String(key)).run();
    return null;
  }
  return row.value;
}

async function storageGet(env, key, options) {
  let d1Error;
  try {
    // D1 is checked first so a newer fallback value cannot be shadowed by an older KV value.
    const fallback = await d1FallbackGet(env, key);
    if (fallback !== null) return fallback;
  } catch (error) {
    d1Error = error;
  }
  try {
    const value = await env.LINKDONI_KV.get(key, options);
    if (value !== null && value !== undefined) return value;
  } catch (kvError) {
    if (d1Error) throw new Error("D1 fallback read failed and KV read failed: " +
      String(d1Error.message || d1Error) + " | " + String(kvError.message || kvError));
    throw kvError;
  }
  if (d1Error) {
    console.error("D1 fallback read unavailable; continuing with KV result", d1Error);
  }
  return null;
}

async function storagePut(env, key, value, options = {}) {
  try {
    await env.LINKDONI_KV.put(key, value, options);
    if (env.DB) {
      try {
        await ensureD1Fallback(env);
        const stale = await env.DB.prepare("SELECT key FROM linkdoni_kv_fallback WHERE key = ?")
          .bind(String(key)).first();
        if (stale) {
          await env.DB.prepare("DELETE FROM linkdoni_kv_fallback WHERE key = ?")
            .bind(String(key)).run();
        }
      } catch (cleanupError) {
        console.error("D1 fallback stale-key cleanup failed", cleanupError);
      }
    }
    return;
  } catch (error) {
    if (!isKvCapacityError(error)) throw error;
    console.warn("KV write capacity reached; switching this key to D1:", key);
    await ensureD1Fallback(env);
    const ttl = Number(options?.expirationTtl || 0);
    const expiresAt = ttl > 0 ? Date.now() + ttl * 1000 : null;
    await env.DB.prepare(
      "INSERT INTO linkdoni_kv_fallback (key, value, expires_at, updated_at) " +
      "VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET " +
      "value=excluded.value, expires_at=excluded.expires_at, updated_at=excluded.updated_at"
    ).bind(String(key), String(value), expiresAt, Date.now()).run();
  }
}

async function storageDelete(env, key) {
  let kvError;
  try {
    await env.LINKDONI_KV.delete(key);
  } catch (error) {
    kvError = error;
    if (!isKvCapacityError(error)) throw error;
  }
  if (env.DB) {
    try {
      await ensureD1Fallback(env);
      await env.DB.prepare("DELETE FROM linkdoni_kv_fallback WHERE key = ?")
        .bind(String(key)).run();
    } catch (d1Error) {
      if (kvError) throw new Error("KV delete capacity reached and D1 fallback delete failed: " +
        String(d1Error.message || d1Error));
      console.error("D1 fallback cleanup failed after KV delete", d1Error);
    }
  } else if (kvError) {
    throw kvError;
  }
}

async function storageList(env, options = {}) {
  const prefix = String(options.prefix || "");
  const merged = new Map();
  let kvError;
  let kvPage;
  try {
    kvPage = await env.LINKDONI_KV.list(options);
    for (const item of kvPage.keys || []) merged.set(item.name, item);
  } catch (error) {
    kvError = error;
  }
  // D1 fallback keys are added on the first page; later KV pages keep their own cursor.
  if (env.DB && !options.cursor && !kvError) {
    try {
      await ensureD1Fallback(env);
      const rows = await env.DB.prepare(
        "SELECT key FROM linkdoni_kv_fallback " +
        "WHERE substr(key, 1, ?) = ? AND (expires_at IS NULL OR expires_at > ?) " +
        "ORDER BY key LIMIT 1000"
      ).bind(prefix.length, prefix, Date.now()).all();
      for (const row of rows.results || []) merged.set(row.key, { name: row.key });
    } catch (d1Error) {
      if (kvError) throw new Error("KV list and D1 fallback list both failed: " +
        String(kvError.message || kvError) + " | " + String(d1Error.message || d1Error));
      console.error("D1 fallback list unavailable; continuing with KV keys", d1Error);
    }
  }
  if (kvError) {
    if (!env.DB) throw kvError;
    await ensureD1Fallback(env);
    const rows = await env.DB.prepare(
      "SELECT key FROM linkdoni_kv_fallback " +
      "WHERE substr(key, 1, ?) = ? AND (expires_at IS NULL OR expires_at > ?) " +
      "ORDER BY key LIMIT 1000"
    ).bind(prefix.length, prefix, Date.now()).all();
    for (const row of rows.results || []) merged.set(row.key, { name: row.key });
  }
  const keys = [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
  return {
    keys,
    list_complete: kvPage ? Boolean(kvPage.list_complete) : true,
    cursor: kvPage?.cursor
  };
}

function storage(env) {
  return {
    get: (key, options) => storageGet(env, key, options),
    put: (key, value, options) => storagePut(env, key, value, options),
    delete: (key) => storageDelete(env, key),
    list: (options) => storageList(env, options)
  };
}

async function getChannel(env, index = 1) {
  return storage(env).get(index === 1 ? "target_channel" : `target_channel:${index}`);
}

async function setChannel(env, index, channel) {
  return storage(env).put(index === 1 ? "target_channel" : `target_channel:${index}`, channel);
}

async function getChannels(env) {
  const channels = [];
  for (let i = 1; i <= 5; i++) {
    const channel = await getChannel(env, i);
    if (channel) channels.push({ index: i, channel });
  }
  return channels;
}

function adminStyledKeyboard(keyboard) {
  if (!keyboard || !Array.isArray(keyboard.inline_keyboard)) return keyboard;
  const rows = keyboard.inline_keyboard.map((row) => row.map((button) => {
    const data = button.callback_data || "";
    let style = button.style || "primary";
    if (/cancel|reject|deny|delete/.test(data)) style = "danger";
    else if (/all|confirm|publish|approve|setstyle:success|batch_finish/.test(data)) style = "success";
    else if (/setstyle:danger/.test(data)) style = "danger";
    else if (/setstyle:primary/.test(data)) style = "primary";
    return { ...button, style };
  }));

  // Combine consecutive single-button rows to reduce the panel's vertical height.
  const compact = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const isCalendarGrid = row.length >= 5 || row.some((b) => /^schedule_day:/.test(b.callback_data || ""));
    if (row.length === 1 && !isCalendarGrid && i + 1 < rows.length &&
        rows[i + 1].length === 1 &&
        !rows[i + 1].some((b) => /^schedule_day:/.test(b.callback_data || ""))) {
      compact.push([row[0], rows[++i][0]]);
    } else {
      compact.push(row);
    }
  }
  return { ...keyboard, inline_keyboard: compact };
}

function publishKeyboard(chatId, messageId, channels) {
  const rows = channels.map(({ index }) => [{
    text: `📌 ثبت در لینکدونی ${index}`,
    callback_data: `publish:${index}:${chatId}:${messageId}`,
  }]);
  if (channels.some((x) => x.index === 1) && channels.some((x) => x.index === 2)) {
    rows.push([{
      text: "🚀 ثبت در هر دو لینکدونی",
      callback_data: `publish:both:${chatId}:${messageId}`,
    }]);
  }
  rows.push([{ text: "🕒 زمان‌بندی انتشار", callback_data: `schedule:${chatId}:${messageId}` }]);
  rows.push([{ text: "❌ لغو انتشار", callback_data: `reject:${chatId}:${messageId}` }]);
  return adminStyledKeyboard({ inline_keyboard: rows });
}

async function isAllowed(env, id) {
  return (await storage(env).get(`allowed:${id}`)) === "1";
}

async function setAllowed(env, id, allowed) {
  if (allowed) await storage(env).put(`allowed:${id}`, "1");
  else await storage(env).delete(`allowed:${id}`);
}

async function readStoredArray(env, key) {
  try {
    const raw = await storage(env).get(key);
    if (!raw) return [];
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value : [];
  } catch (error) {
    console.error("Could not read stored ULTRA array", key, error);
    return [];
  }
}

function buildAdminAnalytics(events, now = Date.now()) {
  const recent = (Array.isArray(events) ? events : []).filter((event) => {
    const at = Number(event?.at || 0);
    return at > 0 && at <= now && now - at <= 7 * 24 * 60 * 60 * 1000;
  });
  return {
    eventsLast7Days: recent.length,
    panelPublishesLast7Days: recent.filter((event) => event?.type === "admin_site_publish").length
  };
}

async function runAIWithFallback(env, options) {
  if (!env.AI || typeof env.AI.run !== "function") {
    throw new Error("Workers AI binding AI is not configured");
  }
  const models = [
    "@cf/openai/gpt-oss-120b",
    "@cf/meta/llama-3.3-70b-instruct-fp8-fast"
  ];
  let lastError;
  for (const model of models) {
    try {
      const result = await env.AI.run(model, options);
      const response = String(result?.response || result?.result || "").trim();
      if (!response) throw new Error("AI model returned an empty response");
      return { response, model };
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error("Primary and fallback Workers AI models failed: " +
    String(lastError?.message || lastError || "Unknown AI error").slice(0, 240));
}

async function notifyAdmins(env, text, extra = {}) {
  for (const id of adminIds(env)) {
    try { await sendText(env, id, text, extra); } catch (e) { console.error("Admin notification failed", e); }
  }
}

async function reportGuardianIncident(env, category, error, details = {}) {
  const now = Date.now();
  const safeError = String(error?.message || error || "Unknown error")
    .replace(/(?:\d{6,}:[A-Za-z0-9_-]{20,})/g, "[REDACTED_TOKEN]")
    .slice(0, 700);
  const cooldownKey = "guardian:cooldown:" + String(category).replace(/[^a-z0-9_-]/gi, "_").slice(0, 48);
  let shouldNotify = true;
  try {
    const previous = Number(await storage(env).get(cooldownKey) || 0);
    if (previous && now - previous < 15 * 60 * 1000) shouldNotify = false;
    if (shouldNotify) {
      await storage(env).put(cooldownKey, String(now), { expirationTtl: 60 * 60 * 24 });
    }
    const incident = {
      at: now,
      category: String(category).slice(0, 60),
      error: safeError,
      details: Object.fromEntries(Object.entries(details).slice(0, 8).map(([key, value]) => [
        String(key).slice(0, 40), String(value).slice(0, 120)
      ]))
    };
    const historyKey = "guardian:incidents";
    const history = JSON.parse((await storage(env).get(historyKey)) || "[]");
    history.push(incident);
    await storage(env).put(historyKey, JSON.stringify(history.slice(-100)));
  } catch (storageError) {
    console.error("ULTRA GUARDIAN incident storage failed", storageError);
  }

  if (!shouldNotify) return;
  let diagnosis = "تحلیل هوشمند در دسترس نبود؛ گزارش فنی برای بررسی مدیر ارسال شده است.";
  if (env.AI && typeof env.AI.run === "function") {
    try {
      const { response, model } = await runAIWithFallback(env, {
        messages: [
          {
            role: "system",
            content: "تو تحلیل‌گر خطای فنی ربات تلگرام روی Cloudflare Workers هستی. فقط بر اساس داده داده‌شده علت احتمالی و یک اقدام امن و محدود پیشنهاد بده. هرگز ادعا نکن خطا را رفع کرده‌ای. هرگز پیشنهاد تغییر خودکار کد، حذف داده، تغییر توکن یا دسترسی امنیتی نده. پاسخ فارسی و حداکثر 3 بولت کوتاه باشد."
          },
          {
            role: "user",
            content: "دسته خطا: " + category + "\nپیام خطا: " + safeError +
              "\nجزئیات غیرحساس: " + JSON.stringify(details).slice(0, 700)
          }
        ],
        max_tokens: 260,
        temperature: 0.2
      });
      diagnosis = "[" + model + "] " + response.slice(0, 900);
    } catch (aiError) {
      console.error("ULTRA GUARDIAN AI diagnosis failed", aiError);
    }
  }

  const time = new Date(now).toLocaleString("fa-IR", { timeZone: "Asia/Tehran" });
  const message = "🛡️ ULTRA GUARDIAN | هشدار خطای ربات\n\n" +
    "📍 بخش: " + category + "\n" +
    "🕒 زمان: " + time + "\n" +
    "⚠️ خطا: " + safeError + "\n\n" +
    "🧠 تحلیل هوشمند:\n" + diagnosis + "\n\n" +
    "ℹ️ این سیستم فقط اقدامات بازیابی امن و از پیش تعریف‌شده را انجام می‌دهد؛ تغییر کد یا تنظیمات حساس خودکار انجام نمی‌شود.";
  await notifyAdmins(env, message);
}

async function recordUltraEvent(env, event) {
  try {
    const key = "ultra_events";
    const events = JSON.parse((await storage(env).get(key)) || "[]");
    events.push({ at: Date.now(), ...event });
    await storage(env).put(key, JSON.stringify(events.slice(-100)));
  } catch (error) {
    console.error("ULTRA event log failed", error);
  }
}

async function runUltraHealthCheck(env) {
  const startedAt = Date.now();
  const checks = [];

  async function check(key, label, task) {
    const at = Date.now();
    try {
      const detail = await task();
      checks.push({ key, label, status: detail?.status || "ok",
        detail: String(detail?.text || detail || "بررسی موفق بود.").slice(0, 240),
        durationMs: Date.now() - at });
    } catch (error) {
      checks.push({ key, label, status: "error",
        detail: String(error?.message || error || "خطای نامشخص").slice(0, 240),
        durationMs: Date.now() - at });
    }
  }

  await check("kv", "ذخیره‌سازی KV", async () => {
    if (!env.LINKDONI_KV) throw new Error("اتصال LINKDONI_KV تنظیم نشده است.");
    const key = "ultra:probe:" + Date.now() + ":" + Math.floor(Math.random() * 1000000);
    await storage(env).put(key, "ok", { expirationTtl: 60 });
    const value = await storage(env).get(key);
    await storage(env).delete(key);
    if (value !== "ok") throw new Error("آزمایش خواندن و نوشتن KV ناموفق بود.");
    return "خواندن، نوشتن و حذف آزمایشی موفق بود.";
  });

  await check("telegram", "اتصال Telegram Bot API", async () => {
    const me = await tg(env, "getMe", {});
    return "ربات متصل است: @" + String(me?.username || "بدون نام کاربری");
  });

  await check("webhook", "وب‌هوک تلگرام", async () => {
    const info = await tg(env, "getWebhookInfo", {});
    const pending = Number(info?.pending_update_count || 0);
    const lastError = String(info?.last_error_message || "");
    const configured = Boolean(info?.url);
    return {
      status: lastError || !configured ? "warning" : "ok",
      text: (configured ? "وب‌هوک ثبت شده" : "وب‌هوک ثبت نشده") +
        " | آپدیت‌های در انتظار: " + pending +
        (lastError ? " | آخرین خطا: " + lastError.slice(0, 100) : "")
    };
  });

  await check("ai", "هوش مصنوعی ULTRA", async () => {
    if (!env.AI || typeof env.AI.run !== "function") {
      throw new Error("اتصال Workers AI با نام AI تنظیم نشده است.");
    }
    const { response, model } = await runAIWithFallback(env, {
      messages: [{ role: "user", content: "Reply with exactly: OK" }],
      max_tokens: 8,
      temperature: 0
    });
    const answer = response;
    if (!answer) throw new Error("مدل هوش مصنوعی پاسخ خالی برگرداند.");
    return "پاسخ آزمایشی مدل: " + answer.slice(0, 80);
  });

  await check("cron", "اجرای زمان‌بند Cron", async () => {
    const raw = await storage(env).get("ultra_cron_heartbeat");
    const heartbeat = Number(raw || 0);
    if (!heartbeat) return { status: "warning", text: "هنوز زمان اجرای Cron ثبت نشده است." };
    const age = Math.max(0, Date.now() - heartbeat);
    return {
      status: age <= 120000 ? "ok" : "warning",
      text: "آخرین اجرا " + Math.round(age / 1000) + " ثانیه قبل؛ " +
        new Date(heartbeat).toLocaleString("fa-IR", { timeZone: "Asia/Tehran" })
    };
  });

  await check("channels", "مقصدهای انتشار", async () => {
    const channels = await getChannels(env);
    return {
      status: channels.length ? "ok" : "warning",
      text: channels.length + " مقصد از ۵ مقصد تنظیم شده است."
    };
  });

  await check("schedules", "صف زمان‌بندی انتشار", async () => {
    const keys = await listAllKeys(env, "schedule:");
    const counts = { pending: 0, processing: 0, done: 0, partial: 0, failed: 0, cancelled: 0 };
    for (const item of keys) {
      const raw = await storage(env).get(item.name);
      if (!raw) continue;
      try {
        const job = JSON.parse(raw);
        if (Object.prototype.hasOwnProperty.call(counts, job.status)) counts[job.status]++;
      } catch {}
    }
    return "در انتظار " + counts.pending + " | پردازش " + counts.processing +
      " | موفق " + counts.done + " | ناقص " + counts.partial +
      " | ناموفق " + counts.failed + " | لغوشده " + counts.cancelled;
  });

  const failed = checks.filter(item => item.status === "error").length;
  const warnings = checks.filter(item => item.status === "warning").length;
  const report = {
    checkedAt: Date.now(),
    durationMs: Date.now() - startedAt,
    overall: failed ? "error" : warnings ? "warning" : "ok",
    checks
  };

  try {
    await storage(env).put("ultra:last_health", JSON.stringify(report), {
      expirationTtl: 7 * 24 * 60 * 60
    });
    await recordUltraEvent(env, {
      type: "ultra_health_check",
      text: "بررسی سلامت ULTRA: " +
        (failed ? failed + " خطا" : warnings ? warnings + " هشدار" : "همه بررسی‌ها موفق")
    });
  } catch (error) {
    console.error("ULTRA health report storage failed", error);
  }
  return report;
}

function retryDelayMs(error, fallbackMs) {
  const retryAfter = Number(error?.retryAfter || 0);
  if (retryAfter > 0) return Math.min(24 * 60 * 60 * 1000, retryAfter * 1000 + 1000);
  return fallbackMs;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function listAllKeys(env, prefix) {
  const keys = [];
  let cursor;
  do {
    const page = await storage(env).list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
    keys.push(...page.keys);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return keys;
}

async function markBatchItemScheduled(env, adminId, draft, jobId) {
  if (!draft.batchId || !Number.isInteger(draft.batchIndex)) return;
  const batchKey = "batch_collection:" + adminId;
  const batchRaw = await storage(env).get(batchKey);
  if (!batchRaw) return;
  const batch = JSON.parse(batchRaw);
  const item = batch.items?.[draft.batchIndex];
  if (!item) return;
  item.scheduled = true;
  item.scheduling = false;
  item.scheduleJobId = jobId;
  await storage(env).put(batchKey, JSON.stringify(batch));
}

function mainMenuKeyboard() {
  return adminStyledKeyboard({
    inline_keyboard: [[
      { text: "🚀 صفحه اصلی", callback_data: "home_start" },
      { text: "📚 راهنما", callback_data: "home_help" }
    ]]
  });
}

function adminBottomKeyboard(webAppUrl = "") {
  const firstRow = webAppUrl
    ? [{ text: "🌐 سایت مدیریت", web_app: { url: webAppUrl }, style: "primary" }]
    : [];
  return {
    keyboard: [
      ...firstRow.length ? [firstRow] : [],
      [{ text: "🚀 استارت" }, { text: "📚 راهنما" }]
    ],
    resize_keyboard: true,
    is_persistent: true,
    one_time_keyboard: false,
    input_field_placeholder: "از منوی مدیریت استفاده کن"
  };
}

function panelKeyboard(group = "root", webAppUrl = "") {
  const groups = {
    publish: [
      [{ text: "✍️ انتشار پست جدید", callback_data: "publish_mode" }],
      [{ text: "🗂 لینکدونی‌ها", callback_data: "channels" }],
      [{ text: "🕒 زمان‌بندی انتشار", callback_data: "schedules" }],
      [{ text: "🗂 زمان‌بندی چند پست", callback_data: "batch_start" }]
    ],
    manage: [
      [{ text: "🎨 رنگ دکمه‌ها", callback_data: "linkstyle" }],
      [{ text: "👥 کاربران مجاز", callback_data: "users" }],
      [{ text: "📚 راهنمای کامل ربات", callback_data: "help" }]
    ],
    monitor: [
      [{ text: "📊 وضعیت ربات", callback_data: "status" }],
      [{ text: "🚀 مرکز ULTRA | گزارش و مدیریت", callback_data: "ultra_dashboard" }]
    ],
    ai: [[{ text: "🤖 دستیار هوشمند مدیران", callback_data: "admin_ai" }]]
  };
  if (group !== "root" && groups[group]) {
    return adminStyledKeyboard({ inline_keyboard: [
      ...groups[group],
      [{ text: "⬅️ بازگشت به دسته‌بندی‌های پنل", callback_data: "panel_group:root" }]
    ] });
  }
  const rootRows = [
    [{ text: "📤 انتشار پست ▾", callback_data: "panel_group:publish" }],
    [{ text: "⚙️ تنظیمات و کاربران ▾", callback_data: "panel_group:manage" }],
    [{ text: "📊 وضعیت و ULTRA ▾", callback_data: "panel_group:monitor" }],
    [{ text: "🤖 هوش مصنوعی ▾", callback_data: "panel_group:ai" }]
  ];
  return adminStyledKeyboard({ inline_keyboard: rootRows });
}


function adminHelpText() {
  return [
    "📚 راهنمای کامل مدیریت LINKDONI X",
    "",
    "🚀 ۱) انتشار پست",
    "• پست متنی، عکس یا ویدئو را در گفت‌وگوی خصوصی ربات ارسال کن.",
    "• دستیار SEO پنج هشتگ مرتبط به متن اضافه می‌کند؛ متن را بازبینی کن.",
    "• مقصدهای انتشار را از گزینه‌های نمایش‌داده‌شده انتخاب و مراحل تأیید را کامل کن.",
    "• لینک‌های قابل تشخیص داخل متن به دکمه‌های لینک تبدیل می‌شوند.",
    "• انتشار تنها پس از اقدام و تأیید مدیر انجام می‌شود.",
    "",
    "🗓 ۲) زمان‌بندی",
    "• از پنل «انتشار و زمان‌بندی» بخش زمان‌بندی را باز کن.",
    "• مقصد، تاریخ شمسی، ساعت و دقیقه را به‌ترتیب انتخاب کن و تأیید نهایی بده.",
    "• وضعیت کارها را از بخش زمان‌بندی و داشبورد ULTRA پیگیری کن.",
    "• اگر تلگرام محدودیت موقت 429 بدهد، ربات برای مقصدهای ناموفق تلاش مجدد زمان‌بندی می‌کند؛ مقصدهای موفق نباید دوباره منتشر شوند.",
    "",
    "🔗 ۳) مدیریت مقصدها",
    "• مقصدهای لینکدونی را از پنل مدیریت کن یا از دستور /setchannel طبق راهنمای همان بخش استفاده کن.",
    "• پیش از انتشار، دسترسی ربات به کانال/گروه مقصد و مجوز ارسال پیام را بررسی کن.",
    "• برای انتشار در کانال، ربات باید مجوز لازم را داشته باشد.",
    "",
    "🤖 ۴) دستیار هوشمند مدیران",
    "• فقط مدیران و فقط در گفت‌وگوی خصوصی قابل استفاده است.",
    "• دسته‌های کشویی شامل نوشتن و ویرایش، رشد و سئو، تولید محتوا و کمپین، تحلیل و کنترل کیفیت هستند.",
    "• ابزارهایی مانند کپشن‌ساز، قلاب، CTA، هشتگ، ترجمه، تقویم محتوا و ممیزی سئو در دسترس‌اند.",
    "• دستیار مشاور است و خودش پست منتشر نمی‌کند یا تنظیمات و زمان‌بندی ربات را تغییر نمی‌دهد.",
    "",
    "👥 ۵) مدیریت کاربران",
    "• /allow شناسه — دادن دسترسی ارسال پیشنهاد به کاربر.",
    "• /deny شناسه — لغو دسترسی کاربر.",
    "• /users — نمایش کاربران مجاز.",
    "• پیشنهادهای کاربران نیازمند بررسی و تأیید مدیر هستند؛ دسترسی کاربر به معنی انتشار خودکار نیست.",
    "",
    "🛡 ۶) محافظت و ضداسپم",
    "• پیشنهاد کاربران عادی فقط در گفت‌وگوی خصوصی پذیرفته می‌شود.",
    "• برای پیشنهادها محدودیت فاصله زمانی، سقف روزانه و کنترل محتوای تکراری اعمال می‌شود.",
    "• محدودیت‌های تلگرام رعایت می‌شوند و در صورت خطای موقت، مقصدهای ناموفق برای تلاش مجدد نگه داشته می‌شوند.",
    "• هیچ سامانه‌ای نمی‌تواند گزارش کاربران یا تعلیق از سوی تلگرام را به‌طور قطعی ناممکن کند.",
    "",
    "📊 ۷) وضعیت و ULTRA",
    "• از پنل «وضعیت و ULTRA» برای مشاهده وضعیت و رخدادهای ثبت‌شده استفاده کن.",
    "• خطاهای ارسال، به‌ویژه محدودیت نرخ تلگرام، برای عیب‌یابی ثبت می‌شوند.",
    "",
    "🎨 ۸) ظاهر دکمه‌ها",
    "• از بخش تنظیمات، رنگ دکمه‌های لینک را از گزینه‌های موجود انتخاب کن.",
    "",
    "⌨️ ۹) دستورهای سریع",
    "/start — شروع و نمایش منوی اصلی",
    "/panel — پنل مدیریت",
    "/status — وضعیت ربات",
    "/channels — مقصدهای ثبت‌شده",
    "/myid — شناسه عددی حساب",
    "/help — همین راهنما",
    "",
    "🔐 نکات امنیتی",
    "• توکن ربات، کد ورود و اطلاعات محرمانه را برای هیچ‌کس ارسال نکن.",
    "• دسترسی ربات به مقصدها و فهرست مدیران را دوره‌ای بررسی کن.",
    "• پس از هر تغییر تنظیمات، نتیجه را با یک پیام آزمایشی کم‌خطر بررسی کن.",
    "",
    "⚠️ توجه",
    "موفقیت انتشار به دسترسی ربات، وضعیت تلگرام و تنظیمات مقصد وابسته است. ثبت تغییر در GitHub به‌تنهایی به معنی Deploy شدن نسخه جدید روی Cloudflare نیست."
  ].join("\n");
}
function userHelpText() {
  return [
    "📚 راهنمای کاربران LINKDONI X",
    "",
    "🚀 ارسال پیشنهاد پست",
    "۱) در گفت‌وگوی خصوصی ربات، متن یا محتوای موردنظر را بفرست.",
    "۲) پیشنهاد برای بررسی به مدیران ارسال می‌شود.",
    "۳) مدیر می‌تواند آن را تأیید یا رد کند.",
    "۴) انتشار فقط پس از تأیید مدیر انجام می‌شود؛ ارسال پیشنهاد تضمین انتشار نیست.",
    "",
    "🛡 قوانین ضداسپم",
    "• پیشنهادها را پشت‌سرهم یا به‌شکل تکراری ارسال نکن.",
    "• برای ارسال پیشنهاد فاصله زمانی و سقف روزانه در نظر گرفته شده است.",
    "• ارسال پیشنهاد از گروه یا کانال پذیرفته نمی‌شود؛ از پیوی ربات استفاده کن.",
    "",
    "🔒 حریم خصوصی و دسترسی",
    "• برای استفاده از امکان پیشنهاد محتوا باید از مدیر ربات دسترسی بگیری.",
    "• رمز، کد ورود یا اطلاعات حساس را در پیام‌ها ارسال نکن.",
    "",
    "⌨️ دستورهای کاربردی",
    "/start — شروع ربات",
    "/myid — دریافت شناسه عددی برای اعلام به مدیر",
    "/help — نمایش این راهنما",
    "",
    "برای درخواست دسترسی یا پیگیری پیشنهاد، با مدیر ربات تماس بگیر."
  ].join("\n");
}
// Normalize Arabic/Persian character variants for matching only; never rewrite the user's visible post.
function normalizePersianForMatch(value) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[ۀة]/g, "ه")
    .replace(/[ؤ]/g, "و")
    .replace(/[إأٱ]/g, "ا")
    .replace(/[ًٌٍَُِّْـ]/g, "")
    .replace(/[\u200B\u200C\u200D\uFEFF]/g, "‌")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function removeVisibleUrls(value) {
  return (value || "")
    .replace(/https?:\/\/[^\s<>"']+|www\.[^\s<>"']+/gi, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .trim();
}

function remapEntitiesAfterUrlRemoval(value, entities = []) {
  const source = String(value || "");
  const removed = new Uint8Array(source.length);
  const urlPattern = /https?:\/\/[^\s<>"']+|www\.[^\s<>"']+/gi;
  let match;
  while ((match = urlPattern.exec(source))) {
    for (let i = match.index; i < match.index + match[0].length; i++) removed[i] = 1;
  }

  const chars = [];
  const positions = new Array(source.length);
  for (let i = 0; i < source.length; i++) {
    if (removed[i]) continue;
    const ch = source[i];
    if ((ch === " " || ch === "\t") && chars.length &&
        (chars[chars.length - 1].ch === " " || chars[chars.length - 1].ch === "\t")) {
      positions[i] = chars.length - 1;
      continue;
    }
    if ((ch === " " || ch === "\t") && chars.length &&
        chars[chars.length - 1].ch === "\n") continue;
    positions[i] = chars.length;
    chars.push({ ch, sourceIndex: i });
  }

  while (chars.length && /\s/.test(chars[0].ch)) chars.shift();
  while (chars.length && /\s/.test(chars[chars.length - 1].ch)) chars.pop();

  const sourceToOutput = new Array(source.length);
  for (let out = 0; out < chars.length; out++) sourceToOutput[chars[out].sourceIndex] = out;
  // Map removed/collapsed positions to the nearest surviving character boundary.
  let next = chars.length;
  for (let i = source.length - 1; i >= 0; i--) {
    if (sourceToOutput[i] === undefined) sourceToOutput[i] = next;
    else next = sourceToOutput[i];
  }
  let previous = 0;
  for (let i = 0; i < source.length; i++) {
    if (sourceToOutput[i] === undefined) sourceToOutput[i] = previous;
    else previous = sourceToOutput[i];
  }

  return (entities || []).flatMap((entity) => {
    const start = Number(entity.offset || 0);
    const end = start + Number(entity.length || 0);
    if (start < 0 || end > source.length || end <= start) return [];
    const mappedStart = sourceToOutput[start];
    const mappedEnd = sourceToOutput[end - 1] + 1;
    if (mappedEnd <= mappedStart) return [];
    return [{ ...entity, offset: mappedStart, length: mappedEnd - mappedStart }];
  });
}

function automaticHashtags(value, limit = 5) {
  const text = normalizePersianForMatch(String(value || "").replace(/https?:\/\/[^\s<>"']+|www\.[^\s<>"']+/gi, " "));
  const existing = new Set((text.match(/#[\p{L}\p{N}_]+/gu) || []).map((tag) => tag.toLowerCase()));
  const stopWords = new Set([
    "برای", "این", "اون", "آن", "های", "هایی", "هست", "است", "بود", "شد", "شود",
    "کنید", "کنم", "کردن", "کرد", "دارد", "دارم", "با", "از", "به", "در", "را",
    "که", "و", "یا", "اما", "اگر", "تا", "روی", "یک", "هم", "همه", "خیلی",
    "the", "and", "for", "with", "from", "this", "that", "are", "you", "your"
  ]);
  const words = text.match(/[\p{L}\p{N}‌_]{3,}/gu) || [];
  const counts = new Map();
  for (const word of words) {
    const normalized = word.toLowerCase();
    if (word.length < 3 || /^\d+$/.test(word) || stopWords.has(normalized) || existing.has("#" + normalized)) continue;
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, limit)
    .map(([word]) => "#" + word.replace(/[^\p{L}\p{N}_‌]/gu, ""));
}

function addAutomaticHashtags(value, maxLength) {
  const original = String(value || "").trim();
  if (!original) return original;
  const tags = automaticHashtags(original).filter((tag) => !original.toLowerCase().includes(tag.toLowerCase()));
  if (!tags.length) return original.slice(0, maxLength);
  const suffix = tags.join(" ");
  const available = maxLength - suffix.length - 2;
  const body = original.length > available ? original.slice(0, Math.max(0, available - 1)).trimEnd() + "…" : original;
  return (body + "\n\n" + suffix).slice(0, maxLength);
}

function stripInlineMenuGuide(value, entities = []) {
  const original = String(value || "");
  const heading = /^\\uFEFF?[ \\t]*📌[ \\t]*راهنمای گزینه‌ها[ \\t]*\\r?\\n/u.exec(original);
  if (!heading) return { text: original, entities: entities || [] };
  const separator = original.indexOf("\\n\\n", heading[0].length);
  if (separator < 0) return { text: original, entities: entities || [] };
  const removed = separator + 2;
  const text = original.slice(removed);
  const adjusted = (entities || []).flatMap((entity) => {
    const start = Number(entity.offset || 0);
    const end = start + Number(entity.length || 0);
    if (end <= removed) return [];
    const nextStart = Math.max(0, start - removed);
    const nextEnd = end - removed;
    return nextEnd > nextStart ? [{ ...entity, offset: nextStart, length: nextEnd - nextStart }] : [];
  });
  return { text, entities: adjusted };
}

async function copyMessageWithLinkButtons(env, payload, sourceMessage, linkKeyboard) {
  const copied = await tg(env, "copyMessage", {
    ...payload,
    ...(linkKeyboard ? { reply_markup: linkKeyboard } : {}),
  });

  if (sourceMessage?.text) {
    const cleaned = stripInlineMenuGuide(sourceMessage.text, sourceMessage.entities || []);
    const original = linkKeyboard ? removeVisibleUrls(cleaned.text) : cleaned.text;
    const entities = linkKeyboard
      ? remapEntitiesAfterUrlRemoval(cleaned.text, cleaned.entities)
      : cleaned.entities;
    await tg(env, "editMessageText", {
      chat_id: payload.chat_id,
      message_id: copied.message_id,
      text: original || " ",
      entities,
      disable_web_page_preview: true,
      ...(linkKeyboard ? { reply_markup: linkKeyboard } : {}),
    });
  } else if (sourceMessage?.caption) {
    const cleaned = stripInlineMenuGuide(sourceMessage.caption, sourceMessage.caption_entities || []);
    const original = linkKeyboard ? removeVisibleUrls(cleaned.text) : cleaned.text;
    const entities = linkKeyboard
      ? remapEntitiesAfterUrlRemoval(cleaned.text, cleaned.entities)
      : cleaned.entities;
    await tg(env, "editMessageCaption", {
      chat_id: payload.chat_id,
      message_id: copied.message_id,
      caption: original || " ",
      caption_entities: entities,
      ...(linkKeyboard ? { reply_markup: linkKeyboard } : {}),
    });
  }
  return copied;
}

function groupLinkKeyboard(message, buttonStyle = "primary", telegramButtonText = "💠𝐉𝐎𝐈𝐍💠عضویت💠") {
  const sources = [
    [message?.text || "", message?.entities || []],
    [message?.caption || "", message?.caption_entities || []],
  ];
  const links = [];

  for (const [content, entities] of sources) {
    for (const entity of entities) {
      if (entity.type === "text_link" && entity.url) {
        links.push(entity.url);
      } else if (entity.type === "url") {
        links.push(content.slice(entity.offset, entity.offset + entity.length));
      }
    }

    const matches = content.match(/https?:\/\/[^\s<>"']+|www\.[^\s<>"']+/gi) || [];
    links.push(...matches);
  }

  const uniqueLinks = [...new Set(links.map((value) => {
    const cleaned = value.replace(/[.,!?;:،؛)\]}]+$/g, "");
    return /^www\./i.test(cleaned) ? "https://" + cleaned : cleaned;
  }).filter((value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }))].slice(0, 10);

  if (!uniqueLinks.length) return undefined;

  return {
    inline_keyboard: uniqueLinks.map((url) => [{
      text: /^https?:\/\/(?:t\.me|telegram\.me)\//i.test(url)
        ? telegramButtonText
        : "ورود به لینک",
      style: buttonStyle,
      url,
    }]),
  };
}

async function answerCallback(env, callbackId, text) {
  return tg(env, "answerCallbackQuery", { callback_query_id: callbackId, text });
}

async function safeAnswerCallback(env, callbackId, text) {
  try {
    await answerCallback(env, callbackId, text);
  } catch (error) {
    // Callback queries may already have been acknowledged or may have expired.
    // Never let a duplicate/expired acknowledgement prevent the actual action.
    console.warn("Callback acknowledgement skipped:", error?.message || error);
  }
}

async function editPanelMessage(env, query, text, keyboard = panelKeyboard()) {
  if (!query.message) throw new Error("Panel message is unavailable");
  return tg(env, "editMessageText", {
    chat_id: query.message.chat.id,
    message_id: query.message.message_id,
    text,
    reply_markup: adminStyledKeyboard(keyboard),
    disable_web_page_preview: true,
  });
}

async function showAdminPanel(env, chatId, text, keyboard = panelKeyboard("root", env.WEBAPP_URL)) {
  const key = "admin_panel_message:" + chatId;
  const previousId = Number(await storage(env).get(key) || 0);
  // Remove any legacy persistent reply keyboard, then reuse one message for the whole admin panel.
  const temporary = await sendText(env, chatId, "‎", { reply_markup: { remove_keyboard: true } });
  if (previousId) {
    try {
      await tg(env, "editMessageText", {
        chat_id: chatId,
        message_id: previousId,
        text,
        reply_markup: adminStyledKeyboard(keyboard),
        disable_web_page_preview: true
      });
      if (temporary?.message_id) {
        try { await tg(env, "deleteMessage", { chat_id: chatId, message_id: temporary.message_id }); } catch {}
      }
      return previousId;
    } catch (error) {
      console.warn("Stored admin panel could not be edited; replacing it:", error?.message || error);
    }
  }
  if (!temporary?.message_id) throw new Error("Could not create the admin panel message");
  await tg(env, "editMessageText", {
    chat_id: chatId,
    message_id: temporary.message_id,
    text,
    reply_markup: adminStyledKeyboard(keyboard),
    disable_web_page_preview: true
  });
  await storage(env).put(key, String(temporary.message_id));
  return temporary.message_id;
}


// PERSIAN_SCHEDULE_CALENDAR_V1
const IRAN_TIMEZONE = "Asia/Tehran";
const IRAN_OFFSET_MS = 210 * 60 * 1000;

function jalaliDateParts(date) {
  const parts = new Intl.DateTimeFormat("en-u-ca-persian", {
    timeZone: IRAN_TIMEZONE, year: "numeric", month: "numeric", day: "numeric"
  }).formatToParts(date);
  const result = {};
  for (const part of parts) {
    if (part.type === "year" || part.type === "month" || part.type === "day") result[part.type] = Number(part.value);
  }
  return result;
}

function gregorianDayForJalali(year, month, day) {
  // Jalali months 1–9 fall in Gregorian year year+621; months 10–12 fall in year+622.
  // The previous estimate placed Dey–Esfand in January–March of the wrong year,
  // so the ±50-day search could never find their first day.
  const gregorianYear = year + (month <= 9 ? 621 : 622);
  const gregorianMonth = month <= 9 ? month + 2 : month - 10;
  const guess = Date.UTC(gregorianYear, gregorianMonth, 15, 12);
  for (let offset = -50; offset <= 50; offset++) {
    const candidate = new Date(guess + offset * 86400000);
    const p = jalaliDateParts(candidate);
    if (p.year === year && p.month === month && p.day === day) {
      return Date.UTC(candidate.getUTCFullYear(), candidate.getUTCMonth(), candidate.getUTCDate());
    }
  }
  throw new Error("Persian date conversion failed");
}

function jalaliMonthStart(anchor) {
  const a = new Date(anchor + "T12:00:00Z");
  const p = jalaliDateParts(a);
  for (let offset = -20; offset <= 20; offset++) {
    const d = new Date(a.getTime() + offset * 86400000);
    const q = jalaliDateParts(d);
    if (q.year === p.year && q.month === p.month && q.day === 1) return d;
  }
  throw new Error("Persian month start not found");
}

function gregorianIso(date) {
  return date.toISOString().slice(0, 10);
}

function shiftPersianMonth(anchor, amount) {
  const start = jalaliMonthStart(anchor);
  const mid = new Date(start.getTime() + (amount > 0 ? 35 : -5) * 86400000);
  return gregorianIso(mid);
}

function persianCalendarKeyboard(anchor) {
  const start = jalaliMonthStart(anchor);
  const p = jalaliDateParts(start);
  const next = jalaliMonthStart(shiftPersianMonth(anchor, 1));
  const days = Math.round((next.getTime() - start.getTime()) / 86400000);
  const monthTitle = new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
    timeZone: IRAN_TIMEZONE, year: "numeric", month: "long"
  }).format(start);
  const rows = [[
    { text: "ش", callback_data: "schedule_noop" },
    { text: "ی", callback_data: "schedule_noop" },
    { text: "د", callback_data: "schedule_noop" },
    { text: "س", callback_data: "schedule_noop" },
    { text: "چ", callback_data: "schedule_noop" },
    { text: "پ", callback_data: "schedule_noop" },
    { text: "ج", callback_data: "schedule_noop" }
  ]];
  let week = Array((start.getUTCDay() + 1) % 7).fill({ text: " ", callback_data: "schedule_noop" });
  for (let day = 1; day <= days; day++) {
    const gregorianDay = new Date(start.getTime() + (day - 1) * 86400000);
    const dateKey = gregorianIso(gregorianDay);
    week.push({
      text: new Intl.NumberFormat("fa-IR").format(day),
      callback_data: "schedule_day:" + dateKey
    });
    if (week.length === 7) { rows.push(week); week = []; }
  }
  if (week.length) rows.push(week);
  rows.push([
    { text: "⬅️ هفته قبل", callback_data: "schedule_week:" + gregorianIso(new Date(start.getTime() - 7 * 86400000)) },
    { text: "هفته بعد ➡️", callback_data: "schedule_week:" + gregorianIso(new Date(start.getTime() + 7 * 86400000)) }
  ]);
  rows.push([
    { text: "⬅️ ماه قبل", callback_data: "schedule_month:" + shiftPersianMonth(anchor, -1) },
    { text: monthTitle, callback_data: "schedule_months:" + p.year },
    { text: "ماه بعد ➡️", callback_data: "schedule_month:" + shiftPersianMonth(anchor, 1) }
  ]);
  rows.push([{ text: "📆 انتخاب سال", callback_data: "schedule_years:" + p.year }]);
  rows.push([{ text: "↩️ بازگشت به انتخاب مقصد", callback_data: "schedule_back_destination" }]);
  rows.push([{ text: "❌ انصراف", callback_data: "schedule_cancel" }]);
  return adminStyledKeyboard({ inline_keyboard: rows });
}

function persianWeekKeyboard(anchor) {
  const date = new Date(anchor + "T12:00:00Z");
  const weekStart = new Date(date.getTime() - ((date.getUTCDay() + 1) % 7) * 86400000);
  const rows = [[
    { text: "ش", callback_data: "schedule_noop" },
    { text: "ی", callback_data: "schedule_noop" },
    { text: "د", callback_data: "schedule_noop" },
    { text: "س", callback_data: "schedule_noop" },
    { text: "چ", callback_data: "schedule_noop" },
    { text: "پ", callback_data: "schedule_noop" },
    { text: "ج", callback_data: "schedule_noop" }
  ]];
  rows.push(Array.from({ length: 7 }, (_, i) => {
    const day = new Date(weekStart.getTime() + i * 86400000);
    return {
      text: new Intl.NumberFormat("fa-IR").format(jalaliDateParts(day).day),
      callback_data: "schedule_day:" + gregorianIso(day)
    };
  }));
  const p = jalaliDateParts(date);
  rows.push([
    { text: "⬅️ هفته قبل", callback_data: "schedule_week:" + gregorianIso(new Date(weekStart.getTime() - 7 * 86400000)) },
    { text: "هفته بعد ➡️", callback_data: "schedule_week:" + gregorianIso(new Date(weekStart.getTime() + 7 * 86400000)) }
  ]);
  rows.push([
    { text: "📅 نمایش ماه کامل", callback_data: "schedule_month:" + gregorianIso(weekStart) },
    { text: "📆 انتخاب سال", callback_data: "schedule_years:" + p.year }
  ]);
  rows.push([{ text: "↩️ بازگشت به انتخاب مقصد", callback_data: "schedule_back_destination" }]);
  rows.push([{ text: "❌ انصراف", callback_data: "schedule_cancel" }]);
  return adminStyledKeyboard({ inline_keyboard: rows });
}

function scheduleDestinationKeyboard(channels) {
  const rows = [];
  for (let i = 0; i < channels.length; i += 2) {
    rows.push(channels.slice(i, i + 2).map(({ index }) => ({
      text: "📌 " + index,
      callback_data: "schedule_dest:" + index,
      style: "primary"
    })));
  }
  rows.push([{ text: "🚀 همه لینکدونی‌ها", callback_data: "schedule_dest:all", style: "success" }]);
  rows.push([{ text: "❌ انصراف", callback_data: "schedule_cancel", style: "danger" }]);
  rows.push([{ text: "↩️ بازگشت به پنل", callback_data: "panel" }]);
  return adminStyledKeyboard({ inline_keyboard: rows });
}

function scheduleYearKeyboard(year) {
  const start = Math.floor(year / 12) * 12;
  const rows = [];
  for (let i = 0; i < 12; i += 3) {
    rows.push([0, 1, 2].map((n) => {
      const y = start + i + n;
      return { text: new Intl.NumberFormat("fa-IR").format(y), callback_data: "schedule_year:" + y };
    }));
  }
  rows.push([
    { text: "⬅️ سال‌های قبل", callback_data: "schedule_years:" + (start - 1) },
    { text: "سال‌های بعد ➡️", callback_data: "schedule_years:" + (start + 12) }
  ]);
  rows.push([{ text: "↩️ بازگشت به تقویم", callback_data: "schedule_back_calendar" }]);
  rows.push([{ text: "❌ انصراف", callback_data: "schedule_cancel" }]);
  return adminStyledKeyboard({ inline_keyboard: rows });
}

function scheduleMonthKeyboard(year) {
  const names = ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];
  const rows = [];
  for (let i = 0; i < 12; i += 3) {
    rows.push(names.slice(i, i + 3).map((name, j) => ({
      text: name,
      callback_data: "schedule_month_pick:" + year + ":" + (i + j + 1)
    })));
  }
  rows.push([{ text: "📆 تغییر سال", callback_data: "schedule_years:" + year }]);
  rows.push([{ text: "↩️ بازگشت به تقویم", callback_data: "schedule_back_calendar" }]);
  rows.push([{ text: "❌ انصراف", callback_data: "schedule_cancel" }]);
  return adminStyledKeyboard({ inline_keyboard: rows });
}
function scheduleHourKeyboard() {
  const rows = [];
  for (let h = 0; h < 24; h += 4) {
    const row = [];
    for (let i = 0; i < 4; i++) {
      const hour = String(h + i).padStart(2, "0");
      row.push({ text: hour + ":۰۰", callback_data: "schedule_hour:" + hour });
    }
    rows.push(row);
  }
  rows.push([{ text: "↩️ بازگشت به تقویم", callback_data: "schedule_back_calendar" }]);
  rows.push([{ text: "❌ انصراف", callback_data: "schedule_cancel" }]);
  return adminStyledKeyboard({ inline_keyboard: rows });
}

function scheduleMinuteKeyboard(hour) {
  const rows = [];
  for (let m = 0; m < 60; m += 6) {
    rows.push(Array.from({ length: 6 }, (_, i) => {
      const minute = String(m + i).padStart(2, "0");
      return { text: minute, callback_data: "schedule_minute:" + minute };
    }));
  }
  rows.push([{ text: "↩️ انتخاب ساعت دیگر", callback_data: "schedule_back_hours" }]);
  rows.push([{ text: "❌ انصراف", callback_data: "schedule_cancel" }]);
  return adminStyledKeyboard({ inline_keyboard: rows });
}

function scheduledEpoch(day, hour, minute) {
  const date = new Date(day + "T12:00:00Z");
  const p = jalaliDateParts(date);
  const gregorianMidnight = gregorianDayForJalali(p.year, p.month, p.day);
  return gregorianMidnight + Number(hour) * 3600000 + Number(minute) * 60000 - IRAN_OFFSET_MS;
}

async function editScheduleMessage(env, query, text, keyboard) {
  const message = query?.message || {};
  const isMediaMessage = Boolean(
    message.photo || message.video || message.document ||
    message.animation || message.audio || message.voice
  );
  if (isMediaMessage) {
    // Telegram rejects editMessageText for photo/video messages.
    // Their inline keyboard and scheduling prompt must be updated via editMessageCaption.
    return tg(env, "editMessageCaption", {
      chat_id: message.chat.id,
      message_id: message.message_id,
      caption: text,
      reply_markup: adminStyledKeyboard(keyboard)
    });
  }
  return tg(env, "editMessageText", {
    chat_id: message.chat.id,
    message_id: message.message_id,
    text,
    reply_markup: adminStyledKeyboard(keyboard),
    disable_web_page_preview: true
  });
}

async function sendScheduleCalendar(env, adminId, anchor) {
  await sendText(env, adminId,
    "🗓 تاریخ انتشار را از تقویم شمسی انتخاب کن. همه زمان‌ها به وقت ایران هستند.",
    { reply_markup: persianCalendarKeyboard(anchor) });
}

const ADMIN_AI_MODES = {
  chat: "گفت‌وگوی آزاد و پاسخ‌گویی دقیق",
  edit: "ویرایش حرفه‌ای متن با حفظ منظور اصلی",
  rewrite: "بازنویسی خلاقانه و روان متن",
  caption: "ساخت کپشن جذاب و مناسب شبکه‌های اجتماعی",
  title: "پیشنهاد چند عنوان کوتاه و گیرا",
  hashtag: "ساخت هشتگ‌های مرتبط و هدفمند",
  translate: "ترجمه دقیق و طبیعی؛ اگر زبان مقصد مشخص نیست سؤال کن",
  summarize: "خلاصه‌سازی منظم و بدون حذف نکات مهم",
  ideas: "ایده‌پردازی خلاقانه برای محتوا و تبلیغات",
  ad: "نوشتن متن تبلیغاتی حرفه‌ای با دعوت به اقدام",
  grammar: "اصلاح املا، دستور زبان و نشانه‌گذاری",
  tone: "بازنویسی با لحن درخواستی کاربر",
  analyze: "تحلیل حرفه‌ای پست از نظر قلاب شروع، وضوح پیام، مخاطب هدف، جذابیت، دعوت به اقدام و قابلیت جست‌وجو؛ همراه با پیشنهادهای اجرایی",
  strategy: "طراحی استراتژی محتوایی عملی و تقویم انتشار متناسب با هدف، مخاطب و منابع مدیر",
  quality: "ارزیابی انتقادی متن، شناسایی ایرادها و ارائه نسخه اصلاح‌شده و آماده انتشار",
  hook: "ساخت چند قلاب قدرتمند برای شروع پست با توجه به موضوع و مخاطب؛ بدون اغراق یا وعده دروغ",
  audience: "شناخت مخاطب هدف، نیازها، دغدغه‌ها، انگیزه‌ها و پیشنهاد زاویه مناسب محتوا",
  cta: "طراحی دعوت به اقدام روشن و متناسب با هدف پست، با چند گزینه کوتاه و طبیعی",
  calendar: "ساخت تقویم محتوایی اجرایی با موضوع، قالب، هدف و زمان پیشنهادی؛ بدون ادعای انتشار خودکار",
  seo: "ممیزی سئوی متن و قابلیت جست‌وجو؛ بررسی کلیدواژه، عنوان، هشتگ، خوانایی و پیشنهاد اصلاح",
  repurpose: "تبدیل یک محتوای اصلی به چند قالب متفاوت مانند پست کوتاه، کپشن، استوری و پیام تبلیغاتی",
  brand: "تعریف لحن و هویت نوشتاری برند و ارائه راهنمای ثابت برای یکدست‌سازی محتوا",
  campaign: "طراحی کمپین محتوایی مرحله‌ای با هدف، پیام اصلی، ایده پست‌ها و شاخص‌های سنجش"
};

function adminAIKeyboard(group = "root") {
  const groups = {
    writing: [["✍️ ویرایش متن", "edit"], ["♻️ بازنویسی", "rewrite"], ["🔤 اصلاح نگارشی", "grammar"], ["🎭 تغییر لحن", "tone"], ["🌍 ترجمه", "translate"], ["📌 خلاصه‌سازی", "summarize"]],
    growth: [["🪝 قلاب شروع پست", "hook"], ["🎯 شناخت مخاطب", "audience"], ["📣 دعوت به اقدام (CTA)", "cta"], ["#️⃣ هشتگ‌ساز", "hashtag"], ["🔎 ممیزی سئو", "seo"], ["📈 استراتژی محتوا", "strategy"]],
    creation: [["📝 کپشن‌ساز", "caption"], ["🎯 عنوان‌ساز", "title"], ["💡 ایده‌پرداز", "ideas"], ["📣 متن تبلیغاتی", "ad"], ["🗓 تقویم محتوا", "calendar"], ["♻️ تبدیل محتوا", "repurpose"], ["🏷 هویت نوشتاری برند", "brand"], ["🚀 طراحی کمپین", "campaign"]],
    review: [["🔎 تحلیل حرفه‌ای پست", "analyze"], ["🛡 کنترل کیفیت متن", "quality"]]
  };
  if (group !== "root" && groups[group]) {
    const rows = groups[group].map(([label, mode]) => [{ text: label, callback_data: "admin_ai_mode:" + mode }]);
    rows.push([{ text: "⬅️ بازگشت به دسته‌بندی‌ها", callback_data: "admin_ai_group:root" }]);
    return adminStyledKeyboard({ inline_keyboard: rows });
  }
  return adminStyledKeyboard({ inline_keyboard: [
    [{ text: "💬 گفت‌وگوی آزاد", callback_data: "admin_ai_mode:chat" }],
    [{ text: "✍️ نوشتن و ویرایش ▾", callback_data: "admin_ai_group:writing" }],
    [{ text: "📈 رشد، سئو و جذب مخاطب ▾", callback_data: "admin_ai_group:growth" }],
    [{ text: "💡 تولید محتوا و کمپین ▾", callback_data: "admin_ai_group:creation" }],
    [{ text: "🧪 تحلیل و کنترل کیفیت ▾", callback_data: "admin_ai_group:review" }],
    [{ text: "📚 راهنمای دستیار", callback_data: "admin_ai_help" }],
    [{ text: "🧠 پاک‌کردن حافظه", callback_data: "admin_ai_memory_clear", style: "danger" }],
    [{ text: "⏹ خاموش کردن دستیار", callback_data: "admin_ai_stop", style: "danger" }],
    [{ text: "↩️ پنل اصلی ربات", callback_data: "admin_ai_admin_panel" }]
  ] });
}

async function sendAdminAIPanel(env, adminId, chatId = adminId, query = null, group = "root") {
  const text = "🤖 دستیار هوشمند مدیران\\n\\nیک دسته را باز کن و ابزار دلخواهت را انتخاب کن. سپس درخواست یا متن را بفرست.\\n\\n🔒 فقط مدیران | 🧠 حافظه گفتگو | مدل Llama 3.3 70B";
  if (query?.message) {
    return tg(env, "editMessageText", {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      text,
      reply_markup: adminAIKeyboard(group),
      disable_web_page_preview: true
    });
  }
  return sendText(env, chatId, text, { reply_markup: adminAIKeyboard(group) });
}

async function askAdminAI(env, prompt, mode = "chat", history = [], memory = []) {
  const identityQuestion = normalizePersianForMatch(String(prompt || "")).replace(/[؟?!.,،]/g, " ").trim();
  if (/^(اسم(ت)?( چیه| چیست| چیه؟)?|نام(ت)?( چیه| چیست)?|تو کی( هستی)?|خودت رو معرفی کن|خودت را معرفی کن|معرفی خودت)$/.test(identityQuestion)) {
    return "من آیرون نکسوس (IRON NEXUS) هستم؛ هوش مصنوعی اختصاصی LINKDONI X و دستیار هوشمند مدیران.";
  }
  if (!env.AI || typeof env.AI.run !== "function") throw new Error("Workers AI binding AI is not configured");
  const task = ADMIN_AI_MODES[mode] || ADMIN_AI_MODES.chat;
  const system = "نام تو آیرون نکسوس (IRON NEXUS) است. اگر کاربر درباره نام یا هویتت پرسید، خودت را آیرون نکسوس (IRON NEXUS)، هوش مصنوعی اختصاصی LINKDONI X و دستیار هوشمند مدیران معرفی کن. این هویت را ثابت نگه دار و نام دیگری برای خودت انتخاب نکن. تو دستیار هوشمند و حرفه‌ای فارسی‌زبان مدیران ربات لینکدونی هستی. وظیفه فعلی تو: " + task + ". پاسخ‌ها را باکیفیت، دقیق، کاربردی و متناسب با درخواست تولید کن. پاسخ‌ها را شمرده، مرحله‌به‌مرحله و خوش‌خوان بنویس: هر ایده را در یک بند کوتاه بیاور، بین بخش‌ها خط خالی بگذار، برای چند نکته از فهرست شماره‌دار یا بولت استفاده کن، مراحل را به ترتیب منطقی توضیح بده و از جمله‌های خیلی بلند، فشرده‌نویسی و چسباندن چند موضوع به هم خودداری کن. ابتدا نتیجه یا نکته اصلی را کوتاه بگو و سپس جزئیات را به‌ترتیب ارائه بده. در پاسخ‌های ساده زیاده‌گویی نکن و در متن‌های آماده انتشار، قالب درخواستی کاربر را حفظ کن. قبل از پاسخ، هدف و محدودیت‌های درخواست را تشخیص بده و نتیجه را منظم و قابل اجرا ارائه کن؛ فرایند استدلال پنهان را افشا نکن. در کارهای نوشتاری، خروجی آماده استفاده بده و توضیحات اضافی را کم کن. اگر اطلاعات ضروری کم است فقط یک سؤال روشن بپرس. در تحلیل محتوا، قوت‌ها، ضعف‌ها و اصلاحات اولویت‌دار را مشخص کن. در استراتژی، برنامه واقع‌بینانه و قابل اندازه‌گیری بده و فرضیات را از واقعیت جدا کن. در کنترل کیفیت، ایرادها را توضیح بده و نسخه اصلاح‌شده ارائه کن. در کپشن و تبلیغ، از کلیشه و هشتگ بی‌ربط دوری کن. زبان و لحن کاربر را رعایت کن. حافظه گفتگو فقط زمینه کمکی است و درخواست فعلی اولویت دارد. اطلاعات حساس مانند رمز، توکن و کد ورود را در حافظه بازگو یا درخواست نکن. هرگز ادعا نکن کاری را در ربات انجام داده‌ای؛ تو اجازه انتشار پست، زمان‌بندی، تغییر تنظیمات، دسترسی به حساب‌ها یا اجرای عملیات مدیریتی را نداری. اگر درخواست خارج از توان توست صادقانه بگو.";
  const memoryContext = memory.length ? "زمینه‌ای از گفتگوهای قبلی همین مدیر (ممکن است قدیمی باشد):\n" + memory.slice(-24).map((item) => (item.role === "assistant" ? "دستیار: " : "مدیر: ") + String(item.content || "").slice(0, 900)).join("\\n") : "هنوز زمینه ذخیره‌شده‌ای از گفتگوهای قبلی وجود ندارد.";
  const messages = [
    { role: "system", content: system + "\\n\\n" + memoryContext },
    ...history.slice(-8),
    { role: "user", content: prompt }
  ];
  const { response, model } = await runAIWithFallback(env, {
    messages,
    max_tokens: 1400,
    temperature: 0.65,
    top_p: 0.9
  });
  return response;
}

async function generateSEOHashtags(env, content) {
  const prompt = [
    "برای متن زیر دقیقاً ۵ هشتگ فارسی یا انگلیسیِ مرتبط و کاربردی برای پیدا شدن محتوا در جست‌وجوی تلگرام تولید کن.",
    "موضوع اصلی و عبارت‌های مهم متن را تشخیص بده؛ هشتگ عمومی، تکراری یا نامرتبط نساز.",
    "فقط ۵ هشتگ یکتا در یک خط خروجی بده؛ بدون شماره، توضیح یا متن اضافه.",
    "متن پست:",
    String(content).slice(0, 7000)
  ].join("\n");
  const { response } = await runAIWithFallback(env, {
    messages: [
      { role: "system", content: "تو متخصص سئوی محتوای فارسی و انتخاب هشتگ برای جست‌وجوی تلگرام هستی. فقط هشتگ‌های دقیق و مرتبط تولید کن." },
      { role: "user", content: prompt }
    ],
    max_tokens: 160,
    temperature: 0.35,
    top_p: 0.85
  });
  // Accept Persian and Arabic-script hashtag variants, normalize ی/ي and ک/ك,
  // and strip trailing punctuation without dropping valid Persian letters.
  const rawTags = response.match(/#[\p{L}\p{M}\p{N}_‌]+/gu) || [];
  const tags = [...new Set(rawTags.map((tag) => {
    const normalized = normalizePersianForMatch(tag).replace(/^#/, "").replace(/[^\p{L}\p{M}\p{N}_‌]/gu, "");
    return normalized ? "#" + normalized : "";
  }).filter(Boolean))].slice(0, 5);
  if (tags.length !== 5) throw new Error("AI did not return exactly five valid unique hashtags");
  return tags;
}

function appendSEOHashtags(content, tags, maxLength) {
  const suffix = tags.join(" ");
  const available = maxLength - suffix.length - 1;
  if (available < 20) throw new Error("Post is too long to append hashtags");
  const body = String(content || "").trim();
  const clipped = body.length > available ? body.slice(0, available - 1).trimEnd() + "…" : body;
  return clipped ? clipped + "\n" + suffix : suffix;
}

function appendSEOHashtagsWithEntities(content, entities, tags, maxLength) {
  const source = String(content || "");
  const leading = source.length - source.trimStart().length;
  const body = source.trim();
  const suffix = tags.join(" ");
  const available = maxLength - suffix.length - 1;
  if (available < 20) throw new Error("Post is too long to append hashtags");
  const clipped = body.length > available
    ? body.slice(0, available - 1).trimEnd() + "…"
    : body;
  const keptLength = clipped.length;
  const safeEntities = (entities || []).flatMap((entity) => {
    const start = Number(entity.offset || 0) - leading;
    const end = start + Number(entity.length || 0);
    if (start < 0 || end > keptLength || end <= start) return [];
    return [{ ...entity, offset: start }];
  });
  return {
    text: clipped ? clipped + "\n" + suffix : suffix,
    entities: safeEntities
  };
}

async function handleCallback(env, query) {
  const id = query.from.id;
  const data = query.data || "";

  // Enforce admin-only interaction before processing any callback, including legacy user menus.
  if (!isAdmin(id, env)) {
    await answerCallback(env, query.id, "⛔ این ربات فقط برای مدیران قابل استفاده است.");
    return;
  }

  if (data === "publish_mode") {
    if (!isAdmin(id, env) || query.message?.chat?.type !== "private") {
      await answerCallback(env, query.id, "انتشار پست فقط برای مدیران در گفت‌وگوی خصوصی است.");
      return;
    }
    await storage(env).put("admin_publish_mode:" + id, "1", { expirationTtl: 60 * 60 * 2 });
    await answerCallback(env, query.id, "حالت انتشار پست فعال شد.");
    await sendText(env, id,
      "✍️ حالت انتشار پست فعال شد.\n\nحالا متن، عکس یا ویدئوی پست را همین‌جا ارسال کن. ربات پیش‌نمایش و هشتگ‌ها را آماده می‌کند و سپس می‌توانی انتشار فوری یا زمان‌بندی را انتخاب کنی.",
      { reply_markup: adminStyledKeyboard({ inline_keyboard: [[{ text: "❌ خروج از حالت انتشار", callback_data: "publish_mode_cancel", style: "danger" }]] }) }
    );
    return;
  }

  if (data === "publish_mode_cancel") {
    if (!isAdmin(id, env) || query.message?.chat?.type !== "private") {
      await answerCallback(env, query.id, "این گزینه فقط برای مدیران در گفت‌وگوی خصوصی است.");
      return;
    }
    await storage(env).delete("admin_publish_mode:" + id);
    await answerCallback(env, query.id, "از حالت انتشار خارج شدی.");
    await tg(env, "editMessageText", {
      chat_id: id,
      message_id: query.message.message_id,
      text: "❌ حالت انتشار پست بسته شد. برای شروع دوباره از پنل «انتشار پست» را انتخاب کن.",
      reply_markup: adminStyledKeyboard({ inline_keyboard: [[{ text: "⚙️ بازگشت به پنل", callback_data: "panel_group:root" }]] })
    });
    return;
  }

  const panelGroupMatch = data.match(/^panel_group:(root|publish|manage|monitor|ai)$/);
  if (panelGroupMatch) {
    if (!isAdmin(id, env) || query.message?.chat?.type !== "private") {
      await answerCallback(env, query.id, "این بخش فقط برای مدیران در گفت‌وگوی خصوصی است.");
      return;
    }
    await answerCallback(env, query.id, "دسته‌بندی پنل");
    await storage(env).put("admin_panel_message:" + id, String(query.message.message_id));
    if (panelGroupMatch[1] === "root") {
      await showAdminPanel(env, id, "⚙️ پنل مدیریت لینکدونی\\n\\nیک بخش را انتخاب کن.", panelKeyboard("root", env.WEBAPP_URL));
    } else {
      await editPanelMessage(env, query, "⚙️ پنل مدیریت لینکدونی\\n\\nابزار موردنظر را انتخاب کن.", panelKeyboard(panelGroupMatch[1], env.WEBAPP_URL));
    }
    return;
  }

  if (data === "admin_ai") {
    if (!isAdmin(id, env) || query.message?.chat?.type !== "private") {
      await answerCallback(env, query.id, "این قابلیت فقط برای مدیران در گفت‌وگوی خصوصی است.");
      return;
    }
    await storage(env).put("admin_ai_mode:" + id, "1");
    await storage(env).put("admin_ai_task:" + id, "chat");
    await storage(env).delete("admin_ai_history:" + id);
    await answerCallback(env, query.id, "پنل هوشمند فعال شد.");
    await sendAdminAIPanel(env, id, id, query);
    return;
  }

  const aiGroupMatch = data.match(/^admin_ai_group:(root|writing|growth|creation|review)$/);
  if (aiGroupMatch) {
    if (!isAdmin(id, env) || query.message?.chat?.type !== "private") {
      await answerCallback(env, query.id, "این بخش فقط برای مدیران است.");
      return;
    }
    await answerCallback(env, query.id, "دسته‌بندی ابزارها");
    await tg(env, "editMessageText", {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      text: "🤖 دستیار هوشمند مدیران\\n\\n" + ({
        root: "از این بخش‌ها استفاده کن:\\n✍️ نوشتن و ویرایش: اصلاح و آماده‌سازی متن‌ها.\\n📈 رشد و سئو: بهتر دیده‌شدن محتوا و جذب مخاطب.\\n💡 تولید محتوا: ساخت ایده، کپشن، تبلیغ و کمپین.\\n🧪 تحلیل و کنترل کیفیت: پیدا کردن ایرادها و بهتر کردن پست‌ها.",
        writing: "✍️ نوشتن و ویرایش\\nبرای اصلاح، بازنویسی، ترجمه یا کوتاه‌کردن متن‌هاست. ابزار دلخواهت را انتخاب کن؛ سپس متن را بفرست.",
        growth: "📈 رشد، سئو و جذب مخاطب\\nبرای جذاب‌تر شدن شروع پست، شناخت مخاطب، دعوت به اقدام، هشتگ‌سازی و بهبود قابلیت جست‌وجوی محتواست.",
        creation: "💡 تولید محتوا و کمپین\\nبرای ساخت کپشن، عنوان، ایده، متن تبلیغاتی، تقویم محتوا و برنامه کمپین استفاده می‌شود.",
        review: "🧪 تحلیل و کنترل کیفیت\\nبرای بررسی نقاط قوت و ضعف پست، پیدا کردن ایرادها و دریافت پیشنهادهای اصلاحی است."
      })[aiGroupMatch[1]],
      reply_markup: adminAIKeyboard(aiGroupMatch[1]),
      disable_web_page_preview: true
    });
    return;
  }

  if (data === "admin_ai_help") {
    if (!isAdmin(id, env) || query.message?.chat?.type !== "private") {
      await answerCallback(env, query.id, "این راهنما فقط برای مدیران در گفت‌وگوی خصوصی است.");
      return;
    }
    await answerCallback(env, query.id, "راهنمای دستیار هوشمند");
    await tg(env, "editMessageText", {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      text: "📚 راهنمای دستیار هوشمند لینکدونی\\n\\n🚀 شروع کار\\n۱) از دسته‌های کشویی، موضوع موردنظر را باز کن.\\n۲) ابزار مناسب را انتخاب کن.\\n۳) متن یا درخواستت را در پیوی بفرست؛ دستیار بر اساس همان ابزار پاسخ می‌دهد.\\n۴) اگر نتیجه دقیق نبود، اصلاحاتت را واضح بگو یا جزئیات بیشتری بده.\\n\\n✍️ نوشتن و ویرایش\\nویرایش، بازنویسی، اصلاح نگارش، تغییر لحن، ترجمه و خلاصه‌سازی.\\n\\n📈 رشد، سئو و جذب مخاطب\\nساخت قلاب شروع، شناخت مخاطب، CTA، هشتگ‌سازی، ممیزی سئو و طراحی استراتژی محتوا.\\n\\n💡 تولید محتوا و کمپین\\nساخت کپشن و عنوان، ایده‌پردازی، متن تبلیغاتی، تقویم محتوا، تبدیل محتوا به قالب‌های دیگر، هویت نوشتاری برند و طراحی کمپین.\\n\\n🧪 تحلیل و کنترل کیفیت\\nتحلیل پست از نظر جذابیت و وضوح پیام و بررسی ایرادها؛ همراه با پیشنهاد نسخه بهتر.\\n\\n🎯 چطور درخواست بهتر بدهی؟\\nموضوع + مخاطب + هدف + لحن + محدودیت‌ها را بنویس. مثال: «برای معرفی کانال آموزشی، یک کپشن کوتاه و صمیمی با قلاب قوی و دعوت به عضویت بنویس؛ اغراق نکن.» برای چند خروجی، تعدادشان را مشخص کن.\\n\\n🧠 حافظه و حریم خصوصی\\nگفتگو می‌تواند برای ادامه بهتر کار در حافظه دستیار نگهداری شود. از فرستادن رمز، توکن، کد ورود یا اطلاعات محرمانه خودداری کن. با دکمه پاک‌کردن حافظه می‌توانی حافظه بلندمدت را حذف کنی.\\n\\n🔒 محدودیت دستیار\\nاین هوش مصنوعی فقط مشاور مدیران است؛ به‌تنهایی پست منتشر نمی‌کند، زمان‌بندی نمی‌سازد، مقصدها یا تنظیمات ربات را تغییر نمی‌دهد و به حساب‌های دیگر دسترسی ندارد. خروجی را پیش از استفاده بررسی کن؛ پیشنهادهای سئو و رشد تضمین بازدید یا نتیجه نیستند.",
      reply_markup: adminStyledKeyboard({ inline_keyboard: [[{ text: "⬅️ بازگشت به دستیار", callback_data: "admin_ai_home" }]] }),
      disable_web_page_preview: true
    });
    return;
  }

  if (data === "admin_ai_memory_clear") {
    if (!isAdmin(id, env) || query.message?.chat?.type !== "private") {
      await answerCallback(env, query.id, "این قابلیت فقط برای مدیران در گفت‌وگوی خصوصی است.");
      return;
    }
    await storage(env).delete("admin_ai_memory:" + id);
    await answerCallback(env, query.id, "حافظه گفتگوهای قبلی پاک شد.");
    await tg(env, "editMessageText", {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      text: "🧠 حافظه بلندمدت دستیار پاک شد. تاریخچه کوتاه گفتگوی فعلی جداگانه نگهداری می‌شود.",
      reply_markup: adminStyledKeyboard({ inline_keyboard: [[{ text: "⬅️ بازگشت به دستیار", callback_data: "admin_ai_home" }]] })
    });
    return;
  }

  if (data === "admin_ai_stop") {
    if (!isAdmin(id, env) || query.message?.chat?.type !== "private") {
      await answerCallback(env, query.id, "این قابلیت فقط برای مدیران در گفت‌وگوی خصوصی است.");
      return;
    }
    await storage(env).delete("admin_ai_mode:" + id);
    await storage(env).delete("admin_ai_task:" + id);
    await storage(env).delete("admin_ai_history:" + id);
    await answerCallback(env, query.id, "دستیار خاموش شد.");
    await tg(env, "editMessageText", {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      text: "⏹ دستیار هوشمند غیرفعال شد.",
      reply_markup: adminStyledKeyboard({ inline_keyboard: [[{ text: "🤖 فعال‌سازی دوباره دستیار", callback_data: "admin_ai", style: "primary" }], [{ text: "↩️ بازگشت به پنل اصلی ربات", callback_data: "admin_ai_admin_panel" }]] })
    });
    return;
  }

  if (data === "admin_ai_admin_panel") {
    if (!isAdmin(id, env) || query.message?.chat?.type !== "private") {
      await answerCallback(env, query.id, "این قابلیت فقط برای مدیران است.");
      return;
    }
    await answerCallback(env, query.id, "بازگشت به پنل اصلی");
    await storage(env).delete("admin_ai_mode:" + id);
    await storage(env).delete("admin_ai_task:" + id);
    await storage(env).delete("admin_ai_history:" + id);
    await sendText(env, id, "⚙️ پنل مدیریت لینکدونی", { reply_markup: panelKeyboard("root", env.WEBAPP_URL) });
    return;
  }

  if (data === "admin_ai_home") {
    if (!isAdmin(id, env) || query.message?.chat?.type !== "private") {
      await answerCallback(env, query.id, "این قابلیت فقط برای مدیران است.");
      return;
    }
    await storage(env).put("admin_ai_mode:" + id, "1");
    await storage(env).put("admin_ai_task:" + id, "chat");
    await storage(env).delete("admin_ai_history:" + id);
    await answerCallback(env, query.id, "پنل هوش مصنوعی");
    await sendAdminAIPanel(env, id, id, query);
    return;
  }

  const aiModeMatch = data.match(/^admin_ai_mode:([a-z]+)$/);
  if (aiModeMatch) {
    if (!isAdmin(id, env) || query.message?.chat?.type !== "private" || !ADMIN_AI_MODES[aiModeMatch[1]]) {
      await answerCallback(env, query.id, "دسترسی یا ابزار معتبر نیست.");
      return;
    }
    await storage(env).put("admin_ai_mode:" + id, "1");
    await storage(env).put("admin_ai_task:" + id, aiModeMatch[1]);
    await storage(env).delete("admin_ai_history:" + id);
    await answerCallback(env, query.id, "ابزار انتخاب شد؛ درخواستت را بفرست.");
    await tg(env, "editMessageText", {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      text: "✅ ابزار «" + aiModeMatch[1] + "» فعال شد.\\n\\n📌 کاربرد این ابزار: " + (ADMIN_AI_MODES[aiModeMatch[1]] || "پاسخ‌گویی به درخواستت") + ".\\n\\n✉️ حالا متن یا درخواستت را در همین گفت‌وگو بفرست تا بر همین اساس کمکت کنم. برای تغییر ابزار از دکمه زیر استفاده کن.",
      reply_markup: adminStyledKeyboard({ inline_keyboard: [[{ text: "🤖 تغییر ابزار / بازگشت به دسته‌بندی‌ها", callback_data: "admin_ai_home" }], [{ text: "⏹ خاموش کردن دستیار", callback_data: "admin_ai_stop", style: "danger" }]] }),
      disable_web_page_preview: true
    });
    return;
  }

  if (data === "home_start") {
    if (isAdmin(id, env)) {
      await answerCallback(env, query.id, "صفحه اصلی مدیر");
      await storage(env).put("admin_panel_message:" + id, String(query.message.message_id));
      await showAdminPanel(env, id, "⚙️ پنل مدیریت لینکدونی\\n\\nیک بخش را انتخاب کن.", panelKeyboard("root", env.WEBAPP_URL));
    } else if (await isAllowed(env, id)) {
      await answerCallback(env, query.id, "صفحه اصلی");
      await sendText(env, id, "سلام! 🌟 پیام یا محتوای پیشنهادی‌ات را بفرست تا برای بررسی مدیران ارسال شود.", { reply_markup: mainMenuKeyboard() });
    } else {
      await answerCallback(env, query.id, "خوش آمدی");
      await sendText(env, id, "سلام! در حال حاضر اجازه استفاده از این ربات را نداری.", { reply_markup: mainMenuKeyboard() });
    }
    return;
  }
  if (data === "home_help") {
    await answerCallback(env, query.id, "راهنما");
    await sendText(env, id, isAdmin(id, env) ? adminHelpText() : userHelpText(), { reply_markup: mainMenuKeyboard() });
    return;
  }

  if (!isAdmin(id, env)) {
    await answerCallback(env, query.id, "⛔ دسترسی مدیریت نداری.");
    return;
  }

  if (data === "ultra_health") {
    const channels = await getChannels(env);
    const pending = (await listAllKeys(env, "schedule:")).length;
    const cronRaw = await storage(env).get("ultra_cron_heartbeat");
    let cronLabel = "هنوز ثبت نشده";
    if (cronRaw) {
      const age = Math.max(0, Date.now() - Number(cronRaw));
      cronLabel = age < 120000 ? "فعال در دو دقیقه اخیر" : "آخرین اجرا: " + new Date(Number(cronRaw)).toLocaleString("fa-IR", { timeZone: "Asia/Tehran" });
    }
    const checks = [
      "🗄 ذخیره‌سازی KV: " + (env.LINKDONI_KV ? "متصل" : "ناموجود"),
      "🤖 سرویس AI: " + (env.AI && typeof env.AI.run === "function" ? "متصل" : "تنظیم نشده"),
      "📡 مقصدهای فعال: " + channels.length + " از ۵",
      "🕒 رکوردهای زمان‌بندی: " + pending,
      "⏱ وضعیت Cron: " + cronLabel
    ];
    await answerCallback(env, query.id, "بررسی سلامت انجام شد.");
    await editPanelMessage(env, query, "🛡 سلامت سیستم | ULTRA\n\n" + checks.join("\n") + "\n\nتوجه: این بررسی اتصال تنظیمات و آخرین اجرای Cron را نشان می‌دهد؛ تست ارسال واقعی به کانال انجام نمی‌دهد.", {
      inline_keyboard: [[{ text: "🔄 بررسی دوباره", callback_data: "ultra_health" }], [{ text: "↩️ مرکز ULTRA", callback_data: "ultra_dashboard" }]]
    });
    return;
  }

  if (data === "ultra_activity") {
    let events = [];
    try { events = JSON.parse((await storage(env).get("ultra_events")) || "[]"); } catch {}
    const lines = events.slice(-20).reverse().map((event) =>
      "• " + new Date(event.at).toLocaleString("fa-IR", { timeZone: "Asia/Tehran" }) + "\n  " + String(event.text || event.type || "فعالیت").slice(0, 180)
    );
    await answerCallback(env, query.id, "گزارش فعالیت‌ها");
    await editPanelMessage(env, query, "🧾 دفتر رویدادهای ULTRA\n\n" + (lines.join("\n\n") || "هنوز رویدادی ثبت نشده است.") + "\n\nحداکثر ۱۰۰ رویداد اخیر نگهداری می‌شود.", {
      inline_keyboard: [[{ text: "🔄 تازه‌سازی", callback_data: "ultra_activity" }], [{ text: "↩️ مرکز ULTRA", callback_data: "ultra_dashboard" }]]
    });
    return;
  }

  if (data === "ultra_dashboard") {
    const listed = await listAllKeys(env, "schedule:");
    const counts = { pending: 0, done: 0, partial: 0, failed: 0, processing: 0 };
    const retryRows = [];
    for (const item of listed) {
      const raw = await storage(env).get(item.name);
      if (!raw) continue;
      try {
        const job = JSON.parse(raw);
        if (Object.prototype.hasOwnProperty.call(counts, job.status)) counts[job.status]++;
        if (["partial", "pending", "failed"].includes(job.status) && Array.isArray(job.failedDestinations) && job.failedDestinations.length) {
          retryRows.push([{ text: "🔁 تلاش مجدد " + (job.persianLabel || job.day || "انتشار") + " " + (job.hour || ""), callback_data: "ultra_retry:" + item.name.slice(9) }]);
        }
      } catch {}
    }
    const events = JSON.parse((await storage(env).get("ultra_events")) || "[]");
    const recent = events.slice(-8).reverse().map((event) => "• " + new Date(event.at).toLocaleString("fa-IR", { timeZone: "Asia/Tehran" }) + " — " + event.text).join("\n");
    const rows = [...retryRows.slice(0, 8), [{ text: "🛡 سلامت سیستم", callback_data: "ultra_health" }, { text: "🧾 دفتر رویدادها", callback_data: "ultra_activity" }], [{ text: "🔄 به‌روزرسانی گزارش", callback_data: "ultra_dashboard" }], [{ text: "↩️ بازگشت به پنل", callback_data: "panel" }]];
    await answerCallback(env, query.id, "گزارش ULTRA آماده شد.");
    await editPanelMessage(env, query,
      "🚀 مرکز فرماندهی LINKDONI X ULTRA\n\n📊 وضعیت انتشارها\n🕒 در انتظار: " + counts.pending + "\n✅ موفق: " + counts.done + "\n⚠️ ناقص: " + counts.partial + "\n❌ ناموفق: " + counts.failed + "\n⚙️ در حال پردازش: " + counts.processing + "\n\n🧾 آخرین فعالیت‌ها\n" + (recent || "هنوز فعالیتی ثبت نشده است.") + "\n\nبرای مقصدهای ناموفق، دکمه تلاش مجدد را بزن.",
      { inline_keyboard: rows });
    return;
  }

  const ultraRetryMatch = data.match(/^ultra_retry:([A-Za-z0-9-]{8,50})$/);
  if (ultraRetryMatch) {
    const key = "schedule:" + ultraRetryMatch[1];
    const raw = await storage(env).get(key);
    if (!raw) { await answerCallback(env, query.id, "زمان‌بندی پیدا نشد."); return; }
    const job = JSON.parse(raw);
    if (job.status === "processing") {
      await answerCallback(env, query.id, "این انتشار در حال پردازش است؛ کمی بعد دوباره تلاش کن.");
      return;
    }
    const failed = Array.isArray(job.failedDestinations) ? job.failedDestinations : [];
    const all = Array.isArray(job.destinations) ? job.destinations : [{ index: 1, channel: job.destination }];
    const retryTargets = all.filter((destination) => failed.includes(destination.index));
    if (!retryTargets.length) { await answerCallback(env, query.id, "مقصد ناموفقی برای تلاش مجدد ثبت نشده است."); return; }
    // Keep the full destination list and retry only failed destinations.
    job.retryTargets = retryTargets.map((destination) => destination.index);
    job.status = "pending";
    job.dueAt = Date.now();
    job.processingAt = null;
    job.attempts = 0;
    job.lastError = null;
    job.retryRequestedAt = Date.now();
    job.retryCount = Number(job.retryCount || 0) + 1;
    await storage(env).put(key, JSON.stringify(job));
    await recordUltraEvent(env, { type: "retry", actor: String(id), text: "درخواست تلاش مجدد برای " + retryTargets.length + " مقصد" });
    await answerCallback(env, query.id, "تلاش مجدد برای مقصدهای ناموفق در صف قرار گرفت.");
    await sendText(env, id, "🔁 تلاش مجدد ثبت شد. اجرای آن در نوبت بعدی Cron انجام می‌شود.");
    return;
  }

  if (data === "schedule_noop") {
    await answerCallback(env, query.id, "");
    return;
  }

  if (data === "batch_start") {
    if (query.message.chat.type !== "private") {
      await answerCallback(env, query.id, "این بخش فقط در گفت‌وگوی خصوصی با ربات فعال است.");
      return;
    }
    await storage(env).put("batch_collection:" + id, JSON.stringify({ batchId: crypto.randomUUID(), items: [], collecting: true }));
    await answerCallback(env, query.id, "حالت انتخاب چند پست فعال شد.");
    await sendText(env, id,
      "🗂 حالت زمان‌بندی چند پست فعال شد.\nپست‌ها را یکی‌یکی برای ربات بفرست. وقتی تمام شد، /batchdone را بفرست.",
      { reply_markup: adminStyledKeyboard({ inline_keyboard: [[{ text: "✅ پایان انتخاب پست‌ها", callback_data: "batch_finish" }], [{ text: "❌ لغو", callback_data: "batch_cancel" }]] }) }
    );
    return;
  }

  if (data === "batch_cancel") {
    await storage(env).delete("batch_collection:" + id);
    await answerCallback(env, query.id, "انتخاب پست‌ها لغو شد.");
    await editScheduleMessage(env, query, "❌ فرایند انتخاب پست‌ها لغو شد.", { inline_keyboard: [] });
    return;
  }

  if (data === "batch_finish") {
    const raw = await storage(env).get("batch_collection:" + id);
    if (!raw) { await answerCallback(env, query.id, "فهرست پست‌ها پیدا نشد."); return; }
    const batch = JSON.parse(raw);
    if (!batch.items?.length) { await answerCallback(env, query.id, "هنوز پستی دریافت نشده است."); return; }
    batch.collecting = false;
    batch.batchId = batch.batchId || crypto.randomUUID();
    await storage(env).put("batch_collection:" + id, JSON.stringify(batch));
    const rows = batch.items.map((item, index) => [{
      text: item.scheduled ? "✅ پست " + (index + 1) + " زمان‌بندی شد" : "🕒 تنظیم زمان پست " + (index + 1),
      callback_data: "batch_item:" + index
    }]);
    rows.push([{ text: "❌ لغو کل فهرست", callback_data: "batch_cancel" }]);
    await answerCallback(env, query.id, "فهرست پست‌ها آماده است.");
    await editScheduleMessage(env, query, "📋 " + batch.items.length + " پست دریافت شد. برای هرکدام زمان جداگانه تعیین کن:", { inline_keyboard: rows });
    return;
  }

  const batchItemMatch = data.match(/^batch_item:(\d+)$/);
  if (batchItemMatch) {
    const raw = await storage(env).get("batch_collection:" + id);
    if (!raw) { await answerCallback(env, query.id, "فهرست پست‌ها پیدا نشد؛ دوباره شروع کن."); return; }
    const batch = JSON.parse(raw);
    const item = batch.items?.[Number(batchItemMatch[1])];
    if (!item) { await answerCallback(env, query.id, "این پست در فهرست وجود ندارد."); return; }
    if (item.scheduled || item.scheduling) {
      await answerCallback(env, query.id, item.scheduled ? "این پست قبلاً زمان‌بندی شده است." : "زمان‌بندی این پست در حال انجام است.");
      return;
    }
    batch.batchId = batch.batchId || crypto.randomUUID();
    await storage(env).put("batch_collection:" + id, JSON.stringify(batch));
    const channels = await getChannels(env);
    if (!channels.length) { await answerCallback(env, query.id, "ابتدا لینکدونی مقصد را تنظیم کن."); return; }
    const draft = {
      jobId: crypto.randomUUID(),
      sourceChat: item.sourceChat, sourceMessage: item.sourceMessage,
      batchIndex: Number(batchItemMatch[1]),
      batchId: batch.batchId,
      linkKeyboard: groupLinkKeyboard(item.linkSourceMessage, (await storage(env).get("link_button_style")) || "primary", "💠𝐉𝐎𝐈𝐍💠عضویت💠"),
      linkSourceMessage: item.linkSourceMessage
    };
    await storage(env).put("schedule_draft:" + id, JSON.stringify(draft));
    await answerCallback(env, query.id, "پست انتخاب شد؛ مقصد را تعیین کن.");
    await sendText(env, id, "📌 مقصد انتشار پست " + (Number(batchItemMatch[1]) + 1) + " را انتخاب کن:", { reply_markup: scheduleDestinationKeyboard(channels) });
    return;
  }

  if (data === "schedules") {
    const listedKeys = await listAllKeys(env, "schedule:");
    const active = [];
    for (const item of listedKeys) {
      const value = await storage(env).get(item.name);
      if (!value) continue;
      try {
        const job = JSON.parse(value);
        if (job.status === "pending") active.push({ id: item.name.slice(9), job });
      } catch {}
    }
    await answerCallback(env, query.id, "فهرست زمان‌بندی‌ها");
    if (!active.length) {
      await editPanelMessage(env, query, "🕒 هیچ انتشار زمان‌بندی‌شده‌ای وجود ندارد.", {
        inline_keyboard: [[{ text: "↩️ بازگشت به پنل", callback_data: "panel" }]]
      });
    } else {
      const rows = active.slice(0, 20).map((entry) => [{
        text: "❌ لغو " + entry.job.day + " " + entry.job.hour + ":" + entry.job.minute,
        callback_data: "schedule_cancel_job:" + entry.id
      }]);
      rows.push([{ text: "↩️ بازگشت به پنل", callback_data: "panel" }]);
      await editPanelMessage(env, query,
        "🕒 زمان‌بندی‌های فعال (به وقت ایران):\n\n" +
        active.slice(0, 20).map((entry) => {
          const destinations = Array.isArray(entry.job.destinations) && entry.job.destinations.length
            ? entry.job.destinations.map((destination) => "لینکدونی " + destination.index).join("، ")
            : "لینکدونی " + (entry.job.destinationIndex || 1);
          return "• " + entry.job.persianLabel + " ساعت " + entry.job.hour + ":" + entry.job.minute + " — " + destinations;
        }).join("\n"),
        { inline_keyboard: rows });
    }
    return;
  }

  const scheduleStart = data.match(/^schedule:(-?\d+):(\d+)$/);
  if (scheduleStart) {
    if (query.message.chat.type !== "private") {
      await answerCallback(env, query.id, "زمان‌بندی فقط در گفت‌وگوی خصوصی با ربات انجام می‌شود.");
      return;
    }
    const configuredChannels = await getChannels(env);
    if (!configuredChannels.length) {
      await answerCallback(env, query.id, "ابتدا حداقل یک لینکدونی تنظیم کن.");
      return;
    }
    const sourcePreview = query.message;
    const draft = {
      jobId: crypto.randomUUID(),
      sourceChat: scheduleStart[1],
      sourceMessage: Number(scheduleStart[2]),
      linkKeyboard: groupLinkKeyboard(sourcePreview, (await storage(env).get("link_button_style")) || "primary", "💠𝐉𝐎𝐈𝐍💠عضویت💠"),
      linkSourceMessage: {
        text: sourcePreview.text || "",
        entities: sourcePreview.entities || [],
        caption: sourcePreview.caption || "",
        caption_entities: sourcePreview.caption_entities || []
      }
    };
    await storage(env).put("schedule_draft:" + id, JSON.stringify(draft));
    await safeAnswerCallback(env, query.id, "منوی انتخاب مقصد باز شد.");
    // Start the scheduling wizard in a dedicated text message.
    // The source suggestion may contain a photo/video, whose caption editing
    // can fail or behave inconsistently across Telegram clients and stages.
    await sendText(env, id, "📌 ابتدا لینکدونی مقصد را برای انتشار انتخاب کن:", {
      reply_markup: scheduleDestinationKeyboard(configuredChannels)
    });
    return;
  }

  if (data.startsWith("schedule_")) {
    // Acknowledge immediately so Telegram does not leave the button spinning
    // while KV reads/writes or message edits are being processed.
    await safeAnswerCallback(env, query.id, "در حال پردازش زمان‌بندی...");
    const draftKey = "schedule_draft:" + id;
    const draftRaw = await storage(env).get(draftKey);
    const cancelJobMatch = data.match(/^schedule_cancel_job:([a-z0-9-]+)$/i);
    if (cancelJobMatch) {
      const key = "schedule:" + cancelJobMatch[1];
      const rawJob = await storage(env).get(key);
      if (rawJob) {
        const job = JSON.parse(rawJob);
        if (job.status === "pending") {
          job.status = "cancelled";
          await storage(env).put(key, JSON.stringify(job));
        }
      }
      await safeAnswerCallback(env, query.id, "زمان‌بندی لغو شد.");
      await editScheduleMessage(env, query, "❌ زمان‌بندی لغو شد.", { inline_keyboard: [] });
      return;
    }
    if (!draftRaw) {
      await safeAnswerCallback(env, query.id, "پیش‌نویس زمان‌بندی پیدا نشد؛ دوباره شروع کن.");
      return;
    }
    const draft = JSON.parse(draftRaw);
    const destinationMatch = data.match(/^schedule_dest:(all|[1-5])$/);
    if (destinationMatch) {
      const configured = await getChannels(env);
      const selected = destinationMatch[1] === "all"
        ? configured
        : configured.filter((item) => item.index === Number(destinationMatch[1]));
      if (!selected.length) {
        await safeAnswerCallback(env, query.id, "این لینکدونی تنظیم نشده است.");
        return;
      }
      draft.destinations = selected;
      await storage(env).put(draftKey, JSON.stringify(draft));
      const label = selected.length === 1 ? "لینکدونی " + selected[0].index : "همه لینکدونی‌ها";
      await safeAnswerCallback(env, query.id, "مقصد انتخاب شد: " + label);
      if (draft.dueAt) {
        await editScheduleMessage(env, query,
          "📋 تأیید زمان‌بندی\n\n📅 " + draft.persianLabel +
          "\n⏰ " + draft.hour + ":" + draft.minute + " به وقت ایران" +
          "\n📌 مقصد: " + label + "\n\nانتشار را تأیید می‌کنی؟",
          { inline_keyboard: [
            [{ text: "✅ تأیید و ثبت زمان‌بندی", callback_data: "schedule_confirm" }],
            [{ text: "↩️ تغییر ساعت", callback_data: "schedule_back_hours" }],
            [{ text: "📆 تغییر تاریخ", callback_data: "schedule_back_calendar" }],
            [{ text: "📌 تغییر مقصد", callback_data: "schedule_back_destination" }],
            [{ text: "❌ انصراف", callback_data: "schedule_cancel" }]
          ] });
      } else {
        const today = new Date(Date.now() + IRAN_OFFSET_MS);
        const currentJalaliYear = jalaliDateParts(today).year;
        await editScheduleMessage(env, query, "📆 مقصد: " + label + "\nحالا سال انتشار را انتخاب کن:", scheduleYearKeyboard(currentJalaliYear));
      }
      return;
    }

    const monthMatch = data.match(/^schedule_month:(\d{4}-\d{2}-\d{2})$/);
    const weekMatch = data.match(/^schedule_week:(\d{4}-\d{2}-\d{2})$/);
    const yearsMatch = data.match(/^schedule_years:(\d{1,4})$/);
    const yearMatch = data.match(/^schedule_year:(\d{1,4})$/);
    const monthsMatch = data.match(/^schedule_months:(\d{1,4})$/);
    const monthPickMatch = data.match(/^schedule_month_pick:(\d{1,4}):(\d{1,2})$/);
    const dayMatch = data.match(/^schedule_day:(\d{4}-\d{2}-\d{2})$/);
    const hourMatch = data.match(/^schedule_hour:(\d{2})$/);
    const minuteMatch = data.match(/^schedule_minute:(\d{2})$/);

    if (yearsMatch) {
      await safeAnswerCallback(env, query.id, "انتخاب سال");
      await editScheduleMessage(env, query, "سال موردنظر را انتخاب کن:", scheduleYearKeyboard(Number(yearsMatch[1])));
      return;
    }
    if (yearMatch) {
      await safeAnswerCallback(env, query.id, "سال انتخاب شد.");
      await editScheduleMessage(env, query, "ماه موردنظر را انتخاب کن:", scheduleMonthKeyboard(Number(yearMatch[1])));
      return;
    }
    if (monthsMatch) {
      await safeAnswerCallback(env, query.id, "انتخاب ماه");
      await editScheduleMessage(env, query, "ماه موردنظر را انتخاب کن:", scheduleMonthKeyboard(Number(monthsMatch[1])));
      return;
    }
    if (monthPickMatch) {
      const year = Number(monthPickMatch[1]);
      const month = Number(monthPickMatch[2]);
      if (month < 1 || month > 12) {
        await safeAnswerCallback(env, query.id, "ماه نامعتبر است.");
        return;
      }
      const date = gregorianIso(new Date(gregorianDayForJalali(year, month, 1)));
      await safeAnswerCallback(env, query.id, "ماه انتخاب شد.");
      await editScheduleMessage(env, query, "🗓 سال و ماه انتخاب شد؛ حالا روز دقیق انتشار را انتخاب کن:", persianCalendarKeyboard(date));
      return;
    }
    if (weekMatch) {
      await safeAnswerCallback(env, query.id, "نمایش هفته");
      await editScheduleMessage(env, query, "🗓 روز موردنظر این هفته را انتخاب کن:", persianWeekKeyboard(weekMatch[1]));
      return;
    }

    if (monthMatch) {
      await safeAnswerCallback(env, query.id, "ماه انتخاب شد.");
      await editScheduleMessage(env, query, "🗓 روز انتشار را انتخاب کن:", persianCalendarKeyboard(monthMatch[1]));
      return;
    }
    if (dayMatch) {
      const p = jalaliDateParts(new Date(dayMatch[1] + "T12:00:00Z"));
      draft.day = dayMatch[1];
      draft.persianLabel = new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
        timeZone: IRAN_TIMEZONE, dateStyle: "long"
      }).format(new Date(dayMatch[1] + "T12:00:00Z"));
      await storage(env).put(draftKey, JSON.stringify(draft));
      await safeAnswerCallback(env, query.id, "روز انتخاب شد.");
      await editScheduleMessage(env, query, "⏰ ساعت انتشار در " + draft.persianLabel + " را انتخاب کن:", scheduleHourKeyboard());
      return;
    }
    if (hourMatch) {
      draft.hour = hourMatch[1];
      await storage(env).put(draftKey, JSON.stringify(draft));
      await safeAnswerCallback(env, query.id, "ساعت انتخاب شد.");
      await editScheduleMessage(env, query, "دقیقه انتشار را انتخاب کن:", scheduleMinuteKeyboard(draft.hour));
      return;
    }
    if (minuteMatch) {
      draft.minute = minuteMatch[1];
      draft.dueAt = scheduledEpoch(draft.day, draft.hour, draft.minute);
      if (draft.dueAt <= Date.now() + 60000) {
        await safeAnswerCallback(env, query.id, "این زمان گذشته یا خیلی نزدیک است.");
        await editScheduleMessage(env, query, "زمان دیگری انتخاب کن:", scheduleHourKeyboard());
        return;
      }
      await storage(env).put(draftKey, JSON.stringify(draft));
      const selected = draft.destinations || [];
      const label = selected.length === 1 ? "لینکدونی " + selected[0].index : "همه لینکدونی‌ها";
      await safeAnswerCallback(env, query.id, "زمان انتخاب شد.");
      await editScheduleMessage(env, query,
        "📋 تأیید زمان‌بندی\n\n📅 " + draft.persianLabel +
        "\n⏰ " + draft.hour + ":" + draft.minute + " به وقت ایران" +
        "\n📌 مقصد: " + label + "\n\nانتشار را تأیید می‌کنی؟",
        { inline_keyboard: [
          [{ text: "✅ تأیید و ثبت زمان‌بندی", callback_data: "schedule_confirm" }],
          [{ text: "↩️ تغییر ساعت", callback_data: "schedule_back_hours" }],
          [{ text: "📆 تغییر تاریخ", callback_data: "schedule_back_calendar" }],
          [{ text: "📌 تغییر مقصد", callback_data: "schedule_back_destination" }],
          [{ text: "❌ انصراف", callback_data: "schedule_cancel" }]
        ] });
      return;
    }
    if (data === "schedule_back_destination") {
      const channels = await getChannels(env);
      await safeAnswerCallback(env, query.id, "انتخاب دوباره مقصد");
      await editScheduleMessage(env, query, "📌 مقصد انتشار را انتخاب کن:", scheduleDestinationKeyboard(channels));
      return;
    }
    if (data === "schedule_back_hours") {
      await safeAnswerCallback(env, query.id, "انتخاب ساعت");
      await editScheduleMessage(env, query, "ساعت انتشار را انتخاب کن:", scheduleHourKeyboard());
      return;
    }
    if (data === "schedule_back_calendar") {
      await safeAnswerCallback(env, query.id, "تقویم شمسی");
      const anchor = draft.day || gregorianIso(new Date(Date.now() + IRAN_OFFSET_MS));
      await editScheduleMessage(env, query, "🗓 تقویم شمسی؛ سال، ماه و روز را خودت انتخاب کن:", persianCalendarKeyboard(anchor));
      return;
    }
    if (data === "schedule_cancel") {
      await storage(env).delete(draftKey);
      await safeAnswerCallback(env, query.id, "زمان‌بندی لغو شد.");
      await sendText(env, id, "❌ زمان‌بندی لغو شد.");
      return;
    }
    if (data === "schedule_confirm") {
      const configured = await getChannels(env);
      const selectedDestinations = (draft.destinations || []).filter((item) =>
        configured.some((current) => current.index === item.index && current.channel === item.channel)
      );
      if (!selectedDestinations.length) {
        await safeAnswerCallback(env, query.id, "لینکدونی انتخاب‌شده دیگر تنظیم نیست؛ دوباره مقصد را انتخاب کن.");
        await editScheduleMessage(env, query, "📌 مقصد انتشار را انتخاب کن:", scheduleDestinationKeyboard(configured));
        return;
      }
      const jobId = draft.batchId && Number.isInteger(draft.batchIndex)
        ? "batch-" + draft.batchId + "-" + draft.batchIndex
        : (draft.jobId || crypto.randomUUID());
      const jobKey = "schedule:" + jobId;
      const existingJob = await storage(env).get(jobKey);
      if (existingJob) {
        await markBatchItemScheduled(env, id, draft, jobId);
        await safeAnswerCallback(env, query.id, "این پست قبلاً زمان‌بندی شده است.");
        await storage(env).delete(draftKey);
        return;
      }
      const job = {
        batchId: draft.batchId || null,
        batchIndex: Number.isInteger(draft.batchIndex) ? draft.batchIndex : null,
        sourceChat: draft.sourceChat,
        sourceMessage: draft.sourceMessage,
        destinations: selectedDestinations,
        destination: selectedDestinations[0].channel,
        linkKeyboard: draft.linkKeyboard,
        linkSourceMessage: draft.linkSourceMessage,
        day: draft.day,
        persianLabel: draft.persianLabel,
        hour: draft.hour,
        minute: draft.minute,
        dueAt: draft.dueAt,
        status: "pending"
      };
      await storage(env).put(jobKey, JSON.stringify(job));
      await markBatchItemScheduled(env, id, draft, jobId);
      await storage(env).delete(draftKey);
      await safeAnswerCallback(env, query.id, "زمان‌بندی ثبت شد.");
      await editScheduleMessage(env, query,
        "╭━━━━━━━━━━━━━━━━━━╮\n" +
        "       🗓️ زمان‌بندی ثبت شد\n" +
        "   SCHEDULE CONFIRMED\n" +
        "╰━━━━━━━━━━━━━━━━━━╯\n\n" +
        "📅 تاریخ انتشار | DATE\n" +
        "   " + job.persianLabel + "\n\n" +
        "⏰ ساعت انتشار | TIME\n" +
        "   " + job.hour + ":" + job.minute + "  ·  وقت تهران\n\n" +
        "📌 مقصد انتشار | DESTINATION\n" +
        "   " + (selectedDestinations.length === 1
          ? "لینکدونی " + selectedDestinations[0].index + " | Linkdoni " + selectedDestinations[0].index
          : "همه لینکدونی‌ها | All Linkdonis") + "\n\n" +
        "━━━━━━━━━━━━━━━━━━\n" +
        "✅ برنامه در تقویم انتشار ذخیره شد.\n" +
        "Your post is now on the publishing calendar.",
        { inline_keyboard: [] });
      return;
    }
  }


  if (data === "help") {
    await answerCallback(env, query.id, "راهنمای کامل ارسال شد.");
    await editPanelMessage(env, query, adminHelpText(), {
      inline_keyboard: [[{ text: "↩️ بازگشت به پنل", callback_data: "panel" }]]
    });
    return;
  }

  if (data === "linkstyle") {
    const current = (await storage(env).get("link_button_style")) || "primary";
    const labels = { primary: "آبی", success: "سبز", danger: "قرمز" };
    await answerCallback(env, query.id, "انتخاب رنگ دکمه‌ها");
    await editPanelMessage(env, query,
      `🎨 تنظیم رنگ دکمه‌های لینک\n\nرنگ فعلی: ${labels[current] || "آبی"}\n\nرنگ موردنظرت را انتخاب کن:`,
      { inline_keyboard: [
        [{ text: "🔵 آبی", callback_data: "setstyle:primary" }],
        [{ text: "🟢 سبز", callback_data: "setstyle:success" }],
        [{ text: "🔴 قرمز", callback_data: "setstyle:danger" }],
        [{ text: "↩️ بازگشت به پنل", callback_data: "panel" }],
      ] }
    );
    return;
  }

  const styleMatch = data.match(/^setstyle:(primary|success|danger)$/);
  if (styleMatch) {
    const style = styleMatch[1];
    await storage(env).put("link_button_style", style);
    const labels = { primary: "آبی", success: "سبز", danger: "قرمز" };
    await answerCallback(env, query.id, `رنگ ${labels[style]} ذخیره شد.`);
    await editPanelMessage(env, query,
      `✅ رنگ دکمه‌های لینک روی ${labels[style]} تنظیم شد.\nاین رنگ برای لینک‌های پست‌های جدید استفاده می‌شود.`,
      { inline_keyboard: [
        [{ text: "🎨 انتخاب رنگ دیگر", callback_data: "linkstyle" }],
        [{ text: "↩️ بازگشت به پنل", callback_data: "panel" }]
      ] }
    );
    return;
  }

  if (data === "panel") {
    await answerCallback(env, query.id, "پنل اصلی");
    await storage(env).put("admin_panel_message:" + id, String(query.message.message_id));
    await showAdminPanel(env, id, "⚙️ پنل مدیریت لینکدونی\\n\\nیک بخش را انتخاب کن.", panelKeyboard("root", env.WEBAPP_URL));
    return;
  }

  if (data === "status") {
    const channels = await getChannels(env);
    const listedKeys = await listAllKeys(env, "allowed:");
    const channelLines = Array.from({ length: 5 }, (_, i) => {
      const found = channels.find((x) => x.index === i + 1);
      return `${i + 1}. ${found ? found.channel : "تنظیم نشده"}`;
    });
    await answerCallback(env, query.id, "گزارش آماده شد.");
    await editPanelMessage(env, query,
      "📊 گزارش وضعیت ربات\n\n🗂 لینکدونی‌ها:\n" + channelLines.join("\n") +
      `\n\n👑 تعداد مدیران: ${adminIds(env).length}\n👥 کاربران مجاز: ${listedKeys.length}`,
      { inline_keyboard: [[{ text: "↩️ بازگشت به پنل", callback_data: "panel" }]] }
    );
    return;
  }

  if (data === "channels") {
    const channels = await getChannels(env);
    const lines = Array.from({ length: 5 }, (_, i) => {
      const found = channels.find((x) => x.index === i + 1);
      return `${i + 1}. ${found ? found.channel : "تنظیم نشده"}`;
    });
    await answerCallback(env, query.id, "بخش لینکدونی‌ها");
    await editPanelMessage(env, query,
      "🗂 مدیریت لینکدونی‌ها\n\n" + lines.join("\n") +
      "\n\nبرای تنظیم یا تغییر مقصد از دستورهای زیر استفاده کن:\n/setchannel 1 @Channel\n/setchannel 2 @Channel\n/setchannel 3 @Channel\n/setchannel 4 @Channel\n/setchannel 5 @Channel\n\nنکته: ربات باید در هر کانال ادمین و دارای اجازه ارسال پیام باشد.",
      { inline_keyboard: [[{ text: "↩️ بازگشت به پنل", callback_data: "panel" }]] }
    );
    return;
  }

  if (data === "users") {
    const listedKeys = await listAllKeys(env, "allowed:");
    const ids = listedKeys.map((x) => x.name.slice(8));
    await answerCallback(env, query.id, "فهرست کاربران");
    await editPanelMessage(env, query,
      ids.length ? "👥 کاربران مجاز:\n\n" + ids.join("\n") : "👥 هنوز کاربری مجاز نشده است.",
      { inline_keyboard: [[{ text: "↩️ بازگشت به پنل", callback_data: "panel" }]] }
    );
    return;
  }

  if (data === "users_help") {
    await answerCallback(env, query.id, "دستورهای کاربران ارسال شد.");
    await sendText(env, id, "👥 مدیریت کاربران\n/allow شناسه — اجازه ارسال پست برای کاربر\n/deny شناسه — لغو اجازه\n/users — نمایش فهرست کاربران مجاز\n\nکاربران مجاز می‌توانند پست پیشنهادی بفرستند؛ انتشار آن فقط پس از تأیید مدیر انجام می‌شود.");
    return;
  }

  const rejectMatch = data.match(/^reject:(\-?\d+):(\d+)$/);
  if (rejectMatch) {
    const [, sourceChat] = rejectMatch;
    await answerCallback(env, query.id, "پیشنهاد لغو شد.");
    try { await sendText(env, sourceChat, "❌ پیشنهاد توسط مدیر لغو شد."); } catch {}
    try { await tg(env, "editMessageReplyMarkup", { chat_id: query.message.chat.id, message_id: query.message.message_id, reply_markup: { inline_keyboard: [] } }); } catch {}
    return;
  }

  const publishMatch = data.match(/^publish:(both|[1-5]):(\-?\d+):(\d+)$/);
  const legacyMatch = data.match(/^approve:(\-?\d+):(\d+)$/);
  if (!publishMatch && !legacyMatch) {
    await answerCallback(env, query.id, "این دکمه معتبر نیست.");
    return;
  }

  const sourceChat = publishMatch ? publishMatch[2] : legacyMatch[1];
  const sourceMessage = publishMatch ? publishMatch[3] : legacyMatch[2];
  const configured = await getChannels(env);
  const selected = publishMatch
    ? (publishMatch[1] === "both"
      ? configured.filter((x) => x.index === 1 || x.index === 2)
      : configured.filter((x) => x.index === Number(publishMatch[1])))
    : configured.filter((x) => x.index === 1);
  const uniqueSelected = [...new Map(selected.map((x) => [x.channel, x])).values()];

  if (!uniqueSelected.length || (publishMatch?.[1] === "both" && uniqueSelected.length !== 2)) {
    await answerCallback(env, query.id, "لینکدونی مقصد تنظیم نشده است.");
    return;
  }

  const buttonStyle = (await storage(env).get("link_button_style")) || "primary";
  const linkKeyboard = groupLinkKeyboard(query.message, buttonStyle);
  const publishedDestinations = [];
  let retryAfterSeconds = 0;
  for (const destination of uniqueSelected) {
    try {
      await copyMessageWithLinkButtons(env, {
        chat_id: destination.channel,
        from_chat_id: sourceChat,
        message_id: Number(sourceMessage),
      }, query.message, linkKeyboard);
      publishedDestinations.push(destination.index);
    } catch (error) {
      retryAfterSeconds = Math.max(retryAfterSeconds, Number(error?.retryAfter || 0));
      console.error("Publish failed for destination", destination.index, error);
    }
    if (uniqueSelected.length > 1 && destination !== uniqueSelected[uniqueSelected.length - 1]) await wait(1500);
  }
  const failedDestinations = uniqueSelected.filter((destination) => !publishedDestinations.includes(destination.index));
  let recoveryJobId = null;
  if (failedDestinations.length) {
    recoveryJobId = "instant-" + crypto.randomUUID();
    const recoveryJob = {
      sourceChat,
      sourceMessage: Number(sourceMessage),
      destinations: uniqueSelected,
      destination: uniqueSelected[0].channel,
      linkKeyboard,
      linkSourceMessage: {
        text: query.message.text || "",
        entities: query.message.entities || [],
        caption: query.message.caption || "",
        caption_entities: query.message.caption_entities || []
      },
      persianLabel: "انتشار فوری",
      hour: "--",
      minute: "--",
      dueAt: Date.now() + (retryAfterSeconds ? retryAfterSeconds * 1000 + 1000 : 0),
      status: retryAfterSeconds ? "pending" : "partial",
      attempts: 0,
      lastError: retryAfterSeconds ? "Telegram 429; retry_after=" + retryAfterSeconds + "s" : null,
      retryTargets: retryAfterSeconds ? failedDestinations.map((destination) => destination.index) : undefined,
      publishedDestinations,
      failedDestinations: failedDestinations.map((destination) => destination.index),
      createdAt: Date.now(),
      createdBy: String(id)
    };
    await storage(env).put("schedule:" + recoveryJobId, JSON.stringify(recoveryJob));
  }
  await recordUltraEvent(env, {
    type: failedDestinations.length ? "publish_partial" : "publish",
    actor: String(id),
    text: "انتشار فوری: " + publishedDestinations.length + " از " + uniqueSelected.length + " مقصد" +
      (recoveryJobId ? "؛ امکان تلاش مجدد از ULTRA" : "")
  });
  await answerCallback(env, query.id, failedDestinations.length
    ? "⚠️ انتشار ناقص بود؛ مقصدهای ناموفق برای تلاش مجدد در ULTRA ذخیره شدند."
    : "✅ انتشار با موفقیت انجام شد.");
  try {
    await sendText(env, sourceChat,
      "نتیجه انتشار: " + publishedDestinations.length + " از " + uniqueSelected.length + " لینکدونی." +
      (recoveryJobId ? "\n🔁 مقصدهای ناموفق در مرکز ULTRA برای تلاش مجدد ذخیره شدند." : ""));
  } catch {}
  try { await tg(env, "editMessageReplyMarkup", { chat_id: query.message.chat.id, message_id: query.message.message_id, reply_markup: { inline_keyboard: [] } }); } catch {}
}

async function handleMessage(env, message) {
  if (!message || !message.from || message.from.is_bot) return;
  const userId = String(message.from.id);
  const chatId = message.chat.id;
  const text = (message.text || "").trim();
  const admin = isAdmin(userId, env);

  // Non-admin users are recipients only; ignore every private/group message and command.
  if (!admin) return;

  if (text.startsWith("/start") || text === "🚀 استارت") {
    if (admin) {
      if (message.chat?.type === "private") await setAdminMenuButton(env, chatId);
      await showAdminPanel(env, chatId, "⚙️ پنل مدیریت لینکدونی\\n\\nاز این پنل بخش موردنظر را انتخاب کن.", panelKeyboard("root", env.WEBAPP_URL));
    } else if (await isAllowed(env, userId)) {
      await sendText(env, chatId, "سلام! 🌟\\nپیام یا محتوای پیشنهادی‌ات را بفرست تا برای بررسی مدیران ارسال شود.", { reply_markup: mainMenuKeyboard() });
    } else {
      await sendText(env, chatId, "سلام! در حال حاضر اجازه استفاده از این ربات را نداری.\\nبرای مشاهده راهنما از دکمه پایین استفاده کن.", { reply_markup: mainMenuKeyboard() });
    }
    return;
  }

  if (text.startsWith("/panel") && admin) {
    if (message.chat?.type === "private") await setAdminMenuButton(env, chatId);
    await showAdminPanel(env, chatId, "⚙️ پنل مدیریت لینکدونی\\n\\nاز این پنل بخش موردنظر را انتخاب کن.", panelKeyboard("root", env.WEBAPP_URL));
    return;
  }

  if (text === "/help" || text.startsWith("/help@") || text === "📚 راهنما") {
    if (admin) {
      await showAdminPanel(env, chatId, adminHelpText(), { inline_keyboard: [[{ text: "↩️ بازگشت به پنل", callback_data: "panel" }]] });
    } else {
      await sendText(env, chatId, userHelpText(), { reply_markup: mainMenuKeyboard() });
    }
    return;
  }

  if (text === "/myid" || text.startsWith("/myid@")) {
    await sendText(env, chatId, `🪪 شناسه عددی تلگرام تو:\n\n${userId}`);
    return;
  }

  if (admin && (text === "/status" || text.startsWith("/status@"))) {
    const channels = await getChannels(env);
    const listedKeys = await listAllKeys(env, "allowed:");
    const channelLines = Array.from({ length: 5 }, (_, i) => {
      const found = channels.find((x) => x.index === i + 1);
      return `${i + 1}. ${found ? found.channel : "تنظیم نشده"}`;
    });
    await sendText(env, chatId,
      "📊 وضعیت ربات\\n\\n🟢 ربات در حال اجراست\\n\\n🗂 مقصدها:\\n" + channelLines.join("\\n") +
      `\\n\\n👑 مدیران: ${adminIds(env).length}\\n👥 کاربران مجاز: ${listedKeys.length}`,
      { reply_markup: { inline_keyboard: [[{ text: "⚙️ بازگشت به پنل", callback_data: "panel" }]] } }
    );
    return;
  }

  if (admin && text.startsWith("/setchannel")) {
    const parts = text.split(/\s+/);
    const index = parts.length === 3 ? Number(parts[1]) : 1;
    const channel = parts.length === 3 ? parts[2] : parts[1];
    if (!Number.isInteger(index) || index < 1 || index > 5 || !channel || !/^(@[A-Za-z0-9_]{5,}|-100\d+)$/.test(channel)) {
      await sendText(env, chatId, "فرمت درست:\n/setchannel 1 @Channel1\n/setchannel 2 @Channel2\n(شماره لینکدونی باید بین 1 تا 5 باشد.)");
      return;
    }
    await setChannel(env, index, channel);
    await sendText(env, chatId, `✅ لینکدونی شماره ${index} تنظیم شد: ${channel}\nمطمئن شو ربات در این کانال ادمین است و اجازه ارسال پیام دارد.`);
    return;
  }

  if (admin && text === "/channels") {
    const channels = await getChannels(env);
    await sendText(env, chatId, channels.length
      ? "📚 لینکدونی‌های تنظیم‌شده:\n" + channels.map((x) => `${x.index}. ${x.channel}`).join("\n")
      : "هنوز لینکدونی‌ای تنظیم نشده است.");
    return;
  }

  if (admin && (text.startsWith("/allow") || text.startsWith("/deny"))) {
    const [command, target] = text.split(/\s+/);
    if (!target || !/^\d+$/.test(target)) {
      await sendText(env, chatId, "شناسه عددی کاربر را وارد کن. مثال: /allow 123456789");
      return;
    }
    const allow = command === "/allow";
    await setAllowed(env, target, allow);
    await sendText(env, chatId, allow ? `✅ کاربر ${target} مجاز شد.` : `🚫 دسترسی کاربر ${target} لغو شد.`);
    try { await sendText(env, target, allow ? "✅ مدیر به تو اجازه ارسال پیشنهاد در ربات را داد." : "🚫 دسترسی تو به ربات لغو شد."); } catch {}
    return;
  }

  if (admin && text === "/users") {
    const listedKeys = await listAllKeys(env, "allowed:");
    const ids = listedKeys.map((x) => x.name.slice(8));
    await sendText(env, chatId, ids.length ? "👥 کاربران مجاز:\n" + ids.join("\n") : "هنوز کاربری مجاز نشده است.");
    return;
  }

  if (admin && chatId === message.from.id) {
    const batchKey = "batch_collection:" + userId;
    const batchRaw = await storage(env).get(batchKey);
    if (text === "/batchdone" || text.startsWith("/batchdone@")) {
      if (!batchRaw) { await sendText(env, chatId, "ابتدا از پنل، «زمان‌بندی چند پست» را فعال کن."); return; }
      const batch = JSON.parse(batchRaw);
      if (!batch.items?.length) { await sendText(env, chatId, "هنوز پستی دریافت نشده است."); return; }
      batch.collecting = false;
      batch.batchId = batch.batchId || crypto.randomUUID();
      await storage(env).put(batchKey, JSON.stringify(batch));
      const rows = batch.items.map((item, index) => [{
        text: item.scheduled ? "✅ پست " + (index + 1) + " زمان‌بندی شد" : "🕒 تنظیم زمان پست " + (index + 1),
        callback_data: "batch_item:" + index
      }]);
      rows.push([{ text: "❌ لغو کل فهرست", callback_data: "batch_cancel" }]);
      await sendText(env, chatId, "📋 " + batch.items.length + " پست دریافت شد. برای هرکدام زمان جداگانه تعیین کن:", { reply_markup: adminStyledKeyboard({ inline_keyboard: rows }) });
      return;
    }
    if (batchRaw) {
      const batch = JSON.parse(batchRaw);
      if (batch.collecting) {
        if (text.startsWith("/")) { await sendText(env, chatId, "برای پایان دریافت پست‌ها از /batchdone استفاده کن."); return; }
        if (batch.items.length >= 20) { await sendText(env, chatId, "حداکثر ۲۰ پست در هر نوبت پذیرفته می‌شود. /batchdone را بفرست."); return; }
        const content = String(message.text || message.caption || "").trim();
        if (!content) {
          await sendText(env, chatId, "⚠️ برای هشتگ‌سازی هر پست، متن یا توضیح همراه رسانه لازم است. این پست به فهرست اضافه نشد.");
          return;
        }
        const hashtagProgress = await sendText(env, chatId, "🤖 در حال ساخت هشتگ اختصاصی برای پست " + (batch.items.length + 1) + "...");
        let hashtags;
        try {
          hashtags = await generateSEOHashtags(env, content);
        } catch (hashtagError) {
          console.error("Batch post hashtag generation failed:", hashtagError);
          await tg(env, "editMessageText", {
            chat_id: chatId,
            message_id: hashtagProgress.message_id,
            text: "⚠️ ساخت هشتگ این پست ناموفق بود؛ پست به فهرست اضافه نشد. دوباره ارسالش کن."
          });
          return;
        }
        let preview;
        try {
          preview = await tg(env, "copyMessage", {
            chat_id: chatId,
            from_chat_id: chatId,
            message_id: message.message_id
          });
          const source = {
            text: message.text || "",
            entities: message.entities || [],
            caption: message.caption || "",
            caption_entities: message.caption_entities || []
          };
          if (message.text) {
            const prepared = appendSEOHashtagsWithEntities(message.text, message.entities || [], hashtags, 4096);
            source.text = prepared.text;
            source.entities = prepared.entities;
            await tg(env, "editMessageText", {
              chat_id: chatId,
              message_id: preview.message_id,
              text: prepared.text,
              entities: prepared.entities,
              disable_web_page_preview: true
            });
          } else {
            const prepared = appendSEOHashtagsWithEntities(message.caption, message.caption_entities || [], hashtags, 1024);
            source.caption = prepared.text;
            source.caption_entities = prepared.entities;
            await tg(env, "editMessageCaption", {
              chat_id: chatId,
              message_id: preview.message_id,
              caption: prepared.text,
              caption_entities: prepared.entities
            });
          }
          batch.items.push({
            sourceChat: String(chatId),
            sourceMessage: preview.message_id,
            linkSourceMessage: source,
            hashtags,
            hashtagsReady: true
          });
          await storage(env).put(batchKey, JSON.stringify(batch));
          try {
            await tg(env, "editMessageText", {
              chat_id: chatId,
              message_id: hashtagProgress.message_id,
              text: "✅ پست " + batch.items.length + " همراه با ۵ هشتگ اختصاصی آماده شد."
            });
          } catch {}
        } catch (previewError) {
          console.error("Batch post preview preparation failed:", previewError);
          if (preview?.message_id) {
            try { await tg(env, "deleteMessage", { chat_id: chatId, message_id: preview.message_id }); } catch {}
          }
          try {
            await tg(env, "editMessageText", {
              chat_id: chatId,
              message_id: hashtagProgress.message_id,
              text: "⚠️ آماده‌سازی پیش‌نمایش پست ناموفق بود؛ این پست به فهرست اضافه نشد."
            });
          } catch {}
        }
        return;
      }
    }
  }

  if (admin && chatId === message.from.id && text && !text.startsWith("/") &&
      (await storage(env).get("admin_ai_mode:" + userId)) === "1") {
    try {
      const mode = (await storage(env).get("admin_ai_task:" + userId)) || "chat";
      const historyKey = "admin_ai_history:" + userId;
      const memoryKey = "admin_ai_memory:" + userId;
      const history = JSON.parse((await storage(env).get(historyKey)) || "[]");
      const memory = JSON.parse((await storage(env).get(memoryKey)) || "[]");
      const progressMessage = await sendText(env, chatId, "🤖 در حال آماده‌سازی پاسخ...");
      try {
        const answer = await askAdminAI(env, text, mode, history, memory);
        const cleanAnswer = String(answer).slice(0, 3900);
        history.push({ role: "user", content: text }, { role: "assistant", content: cleanAnswer });
        const safeMemory = [...memory, { role: "user", content: text.slice(0, 900) }, { role: "assistant", content: cleanAnswer.slice(0, 900) }].slice(-24);
        await storage(env).put(historyKey, JSON.stringify(history.slice(-8)), { expirationTtl: 86400 });
        await storage(env).put(memoryKey, JSON.stringify(safeMemory), { expirationTtl: 60 * 60 * 24 * 30 });
        await tg(env, "editMessageText", {
          chat_id: chatId,
          message_id: progressMessage.message_id,
          text: cleanAnswer,
          reply_markup: adminStyledKeyboard({ inline_keyboard: [[{ text: "🤖 بازگشت به پنل هوش مصنوعی", callback_data: "admin_ai_home" }], [{ text: "⏹ خاموش کردن دستیار", callback_data: "admin_ai_stop", style: "danger" }]] })
        });
      } catch (error) {
        console.error("Admin AI failed:", error);
        await tg(env, "editMessageText", {
          chat_id: chatId,
          message_id: progressMessage.message_id,
          text: "⚠️ پاسخ‌گویی هوش مصنوعی ناموفق بود. لاگ Worker را بررسی کن.",
          reply_markup: adminStyledKeyboard({ inline_keyboard: [[{ text: "🤖 بازگشت به پنل هوش مصنوعی", callback_data: "admin_ai_home" }], [{ text: "↩️ پنل اصلی ربات", callback_data: "admin_ai_admin_panel" }]] })
        });
      }
    } catch (error) {
      console.error("Admin AI setup failed:", error);
      await sendText(env, chatId, "⚠️ اجرای دستیار ناموفق بود. دوباره تلاش کن.");
    }
    return;
  }

  const channel = await getChannel(env);
  if (admin) {
    // Admin publishing is opt-in and one-post-at-a-time: only the private
    // publish button may arm this path. Admin messages elsewhere never publish.
    if (message.chat?.type !== "private") return;
    const publishMode = await storage(env).get("admin_publish_mode:" + userId);
    if (publishMode !== "1") {
      await sendText(env, chatId, "🔒 حالت انتشار غیرفعال است. برای ارسال پست، ابتدا از پنل مدیریت دکمه «📤 انتشار پست» و سپس «✍️ انتشار پست جدید» را بزن.");
      return;
    }
    if (!channel) {
      await sendText(env, chatId, "⚠️ ابتدا کانال مقصد را تنظیم کن:\n/setchannel @ChannelUsername");
      return;
    }
    const channels = await getChannels(env);
    if (!channels.length) {
      await sendText(env, chatId, "⚠️ ابتدا حداقل یک لینکدونی تنظیم کن؛ مثال: /setchannel 1 @ChannelUsername");
      return;
    }
    const content = message.text || message.caption || "";
    if (!content.trim()) {
      await sendText(env, chatId, "برای هشتگ‌گذاری هوشمند، همراه عکس یا ویدئو یک توضیح کوتاه هم بفرست تا موضوع پست را تشخیص بدهم.");
      return;
    }
    const seoProgress = await sendText(env, chatId, "🤖 در حال ساخت ۵ هشتگ مرتبط...");
    let hashtags;
    try {
      hashtags = await generateSEOHashtags(env, content);
    } catch (error) {
      console.error("Automatic SEO hashtag generation failed:", error);
      await tg(env, "editMessageText", {
        chat_id: chatId,
        message_id: seoProgress.message_id,
        text: "⚠️ ساخت هشتگ ناموفق بود؛ پست وارد مرحله انتشار نشد. دوباره تلاش کن."
      });
      return;
    }
    const preview = await tg(env, "copyMessage", {
      chat_id: chatId,
      from_chat_id: chatId,
      message_id: message.message_id
    });
    const keyboard = publishKeyboard(chatId, preview.message_id, channels);
    if (message.text) {
      const prepared = appendSEOHashtagsWithEntities(message.text, message.entities || [], hashtags, 4096);
      await tg(env, "editMessageText", {
        chat_id: chatId,
        message_id: preview.message_id,
        text: prepared.text,
        entities: prepared.entities,
        disable_web_page_preview: true,
        reply_markup: keyboard
      });
    } else {
      const prepared = appendSEOHashtagsWithEntities(message.caption, message.caption_entities || [], hashtags, 1024);
      await tg(env, "editMessageCaption", {
        chat_id: chatId,
        message_id: preview.message_id,
        caption: prepared.text,
        caption_entities: prepared.entities,
        reply_markup: keyboard
      });
    }
    try { await tg(env, "deleteMessage", { chat_id: chatId, message_id: seoProgress.message_id }); } catch {}
    await storage(env).delete("admin_publish_mode:" + userId);
    return;
  }

  if (!(await isAllowed(env, userId))) {
    await sendText(env, chatId, "⛔ اجازه استفاده از ربات را نداری.");
    return;
  }

  // Public submissions are accepted only in private chats to avoid unsolicited group activity.
  if (message.chat?.type !== "private") return;

  // Layered anti-spam protection for public submissions.
  // KV read/write limits are practical safeguards, not atomic locks under concurrent updates.
  if (!admin) {
    const now = Date.now();
    const rateKey = "submit_rate:" + userId;
    const day = new Date(now).toISOString().slice(0, 10);
    let rate = {};
    try { rate = JSON.parse((await storage(env).get(rateKey)) || "{}"); } catch {}
    if (rate.day !== day) rate = { day, count: 0, lastAt: 0 };

    const elapsed = now - Number(rate.lastAt || 0);
    if (elapsed < 30000) {
      await sendText(env, chatId, "⏳ محافظ ضد هرزنامه فعاله؛ برای ارسال پیشنهاد بعدی ۳۰ ثانیه صبر کن.");
      return;
    }
    if (Number(rate.count || 0) >= 10) {
      await sendText(env, chatId, "🛡️ سقف مجاز ارسال امروزت تکمیل شده است. برای جلوگیری از هرزنامه، فردا دوباره امتحان کن.");
      return;
    }

    // Detect identical text/caption/media submissions from the same user for 10 minutes.
    const media = message.photo?.at(-1)?.file_unique_id ||
      message.video?.file_unique_id || message.document?.file_unique_id ||
      message.animation?.file_unique_id || message.audio?.file_unique_id ||
      message.voice?.file_unique_id || "";
    const fingerprintSource = [message.text || "", message.caption || "", media]
      .map((part) => normalizePersianForMatch(part)).join("|");
    let fingerprint = 2166136261;
    for (let i = 0; i < fingerprintSource.length; i++) {
      fingerprint ^= fingerprintSource.charCodeAt(i);
      fingerprint = Math.imul(fingerprint, 16777619);
    }
    const duplicateKey = "submit_duplicate:" + userId + ":" + (fingerprint >>> 0).toString(36);
    if (fingerprintSource && await storage(env).get(duplicateKey)) {
      await sendText(env, chatId, "🚫 این محتوا قبلاً ارسال شده؛ برای جلوگیری از ارسال تکراری، نسخه یکسان تا ۱۰ دقیقه دوباره پذیرفته نمی‌شود.");
      return;
    }

    rate.lastAt = now;
    rate.count = Number(rate.count || 0) + 1;
    await storage(env).put(rateKey, JSON.stringify(rate), { expirationTtl: 60 * 60 * 48 });
    if (fingerprintSource) {
      await storage(env).put(duplicateKey, String(now), { expirationTtl: 600 });
    }
  }

  const channels = await getChannels(env);
  if (!channels.length) {
    await sendText(env, chatId, "⚠️ هنوز لینکدونی مقصد تنظیم نشده است.");
    return;
  }
  const keyboard = publishKeyboard(chatId, message.message_id, channels);
  const who = [message.from.first_name, message.from.last_name].filter(Boolean).join(" ");
  for (const adminId of adminIds(env)) {
    try {
      await sendText(env, adminId, `📥 پیشنهاد جدید\nفرستنده: ${who || "بدون نام"}\nشناسه: ${userId}`);
      await tg(env, "copyMessage", {
        chat_id: adminId,
        from_chat_id: chatId,
        message_id: message.message_id,
        reply_markup: keyboard,
      });
    } catch (e) {
      console.error("Could not forward suggestion to admin", e);
    }
  }
  await sendText(env, chatId, "📨 پیشنهادت برای بررسی مدیران ارسال شد.");
}

export default {
  async scheduled(controller, env, ctx) {
    try {
      await storage(env).put("ultra_cron_heartbeat", String(Date.now()), { expirationTtl: 60 * 60 * 24 * 7 });
    } catch (error) {
      console.error("ULTRA heartbeat failed", error);
      await reportGuardianIncident(env, "cron_heartbeat", error);
    }
    try {
      await cleanupExpiredPrivateMessages(env);
    } catch (cleanupError) {
      console.error("Private message cleanup scan failed", cleanupError);
      await reportGuardianIncident(env, "private_message_cleanup", cleanupError);
    }
    let listedKeys;
    try {
      listedKeys = await listAllKeys(env, "schedule:");
    } catch (error) {
      console.error("ULTRA GUARDIAN could not scan scheduled jobs", error);
      await reportGuardianIncident(env, "cron_kv_scan", error);
      return;
    }
    for (const item of listedKeys) {
      const key = item.name;
      const raw = await storage(env).get(key);
      if (!raw) continue;
      let job;
      try { job = JSON.parse(raw); } catch { continue; }
      const now = Date.now();
      if (job.status === "processing" && Number(job.processingAt || 0) < now - 10 * 60 * 1000) {
        job.status = "pending";
        job.processingAt = null;
        job.recoveredAt = now;
        await notifyAdmins(env, "⚠️ یک زمان‌بندی بیش از ۱۰ دقیقه در وضعیت پردازش مانده بود و برای تلاش مجدد آزاد شد. شناسه: " + key.slice(9) + "\nتوجه: اگر انتشار قبلی انجام شده ولی ثبت وضعیت کامل نشده باشد، احتمال ارسال تکراری وجود دارد.");
      }
      if (job.status !== "pending" || Number(job.dueAt) > now) continue;
      job.status = "processing";
      job.processingAt = now;
      job.attempts = Number(job.attempts || 0) + 1;
      await storage(env).put(key, JSON.stringify(job));
      try {
        const allDestinations = Array.isArray(job.destinations) && job.destinations.length
          ? job.destinations
          : [{ index: 1, channel: job.destination }];
        const retryTargets = Array.isArray(job.retryTargets) && job.retryTargets.length
          ? new Set(job.retryTargets)
          : null;
        const destinations = retryTargets
          ? allDestinations.filter((destination) => retryTargets.has(destination.index))
          : allDestinations;
        const results = [];
        let retryAfterSeconds = 0;
        for (const destination of destinations) {
          try {
            await copyMessageWithLinkButtons(env, {
              chat_id: destination.channel,
              from_chat_id: job.sourceChat,
              message_id: job.sourceMessage,
            }, job.linkSourceMessage, job.linkKeyboard);
            results.push(destination.index);
          } catch (publishError) {
            retryAfterSeconds = Math.max(retryAfterSeconds, Number(publishError?.retryAfter || 0));
            console.error("Scheduled publish failed for destination", destination.index, publishError);
          }
          if (destinations.length > 1 && destination !== destinations[destinations.length - 1]) await wait(1500);
        }
        if (!results.length) {
          const failed = new Error("Scheduled publish failed for all selected destinations");
          failed.retryAfter = retryAfterSeconds;
          throw failed;
        }
        const previouslyPublished = Array.isArray(job.publishedDestinations) ? job.publishedDestinations : [];
        const publishedDestinations = [...new Set([...previouslyPublished, ...results])];
        const failedDestinations = allDestinations.filter((destination) => !publishedDestinations.includes(destination.index));
        const rateLimited = retryAfterSeconds > 0 && failedDestinations.length > 0;
        job.status = failedDestinations.length ? (rateLimited ? "pending" : "partial") : "done";
        job.publishedAt = Date.now();
        job.processingAt = null;
        job.publishedDestinations = publishedDestinations;
        job.failedDestinations = failedDestinations.map((destination) => destination.index);
        if (rateLimited) {
          job.retryTargets = job.failedDestinations;
          job.dueAt = Date.now() + retryAfterSeconds * 1000 + 1000;
          job.lastError = "Telegram 429; retry_after=" + retryAfterSeconds + "s";
        } else {
          delete job.retryTargets;
        }
        await recordUltraEvent(env, { type: job.status === "done" ? "scheduled_publish" : "scheduled_partial", text: "انتشار زمان‌بندی‌شده: " + publishedDestinations.length + " از " + allDestinations.length + " مقصد" });
        const timeLabel = job.persianLabel + " ساعت " + job.hour + ":" + job.minute;
        const successText = publishedDestinations.length ? "✅ موفق: لینکدونی‌های " + publishedDestinations.join("، ") : "✅ انتشار موفقی ثبت نشد.";
        const failureText = failedDestinations.length ? "\n❌ ناموفق: لینکدونی‌های " + failedDestinations.map((destination) => destination.index).join("، ") : "";
        await notifyAdmins(env, successText + failureText + "\n" + timeLabel);
      } catch (error) {
        console.error("Scheduled publish failed", key, error);
        await reportGuardianIncident(env, "scheduled_publish", error, { jobId: key.slice(9), attempt: job.attempts });
        job.processingAt = null;
        job.lastError = String(error && error.message || error).slice(0, 300);
        const allDestinations = Array.isArray(job.destinations) ? job.destinations : [{ index: 1, channel: job.destination }];
        const retryTargets = Array.isArray(job.retryTargets) && job.retryTargets.length
          ? new Set(job.retryTargets)
          : null;
        const attemptedDestinations = retryTargets
          ? allDestinations.filter((destination) => retryTargets.has(destination.index))
          : allDestinations;
        const previouslyPublished = Array.isArray(job.publishedDestinations) ? job.publishedDestinations : [];
        job.failedDestinations = attemptedDestinations
          .map((destination) => destination.index)
          .filter((index) => !previouslyPublished.includes(index));
        const maxAttempts = 5;
        if (Number(job.attempts || 0) >= maxAttempts) {
          job.status = "failed";
          delete job.retryTargets;
          await notifyAdmins(env, "❌ انتشار زمان‌بندی‌شده پس از " + maxAttempts + " تلاش ناموفق ماند. شناسه: " + key.slice(9) + "\nخطا: " + job.lastError.slice(0, 180) + "\nاز مرکز ULTRA می‌توانی تلاش مجدد دستی انجام بدهی.");
        } else {
          job.status = "pending";
          const fallbackDelayMs = Math.min(60 * 60 * 1000, 60 * 1000 * Math.pow(2, Math.max(0, Number(job.attempts || 1) - 1)));
          const delayMs = retryDelayMs(error, fallbackDelayMs);
          job.dueAt = Date.now() + delayMs;
          if (Number(error?.retryAfter || 0) > 0) {
            job.lastError = "Telegram 429; retry_after=" + error.retryAfter + "s";
          }
          await notifyAdmins(env, "⚠️ انتشار زمان‌بندی‌شده ناموفق بود؛ تلاش خودکار بعدی حدود " + Math.ceil(delayMs / 60000) + " دقیقه دیگر انجام می‌شود. تلاش " + job.attempts + " از " + maxAttempts + ".");
        }
        await recordUltraEvent(env, { type: "scheduled_error", text: "خطا در انتشار زمان‌بندی‌شده: " + job.lastError.slice(0, 120) });
      }
      await storage(env).put(key, JSON.stringify(job));
    }
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    const appEnv = { ...env, WEBAPP_URL: env.WEBAPP_URL || (url.origin + "/admin") };
    if (request.method === "GET" && url.pathname === "/admin") return new Response(ADMIN_APP_HTML, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    if (request.method === "POST" && ["/api/admin/overview", "/api/admin/action"].includes(url.pathname)) {
      try {
        const body = await request.json();
        const user = await verifyTelegramInitData(String(body?.initData || ""), env.BOT_TOKEN, adminIds(env));
        if (!user) return json({ ok: false, error: "هویت مدیر تأیید نشد." }, 401);
        const action = url.pathname.endsWith("/overview") ? "overview" : String(body.action || "");
        let health = action === "ultra_health" ? await runUltraHealthCheck(env) : null;
        if (!health && (action === "overview" || action === "ultra_health")) {
          try {
            const savedHealth = await storage(env).get("ultra:last_health");
            health = savedHealth ? JSON.parse(savedHealth) : null;
          } catch (healthReadError) {
            console.error("Could not load saved ULTRA health report", healthReadError);
            health = null;
          }
        }
        if (action === "set_channel") {
          const index = Number(body.index);
          const channel = String(body.channel || "").trim();
          if (!Number.isInteger(index) || index < 1 || index > 5 || !/^(@[A-Za-z0-9_]{5,}|-100\\d+)$/.test(channel)) {
            return json({ ok: false, error: "شماره لینکدونی یا شناسه مقصد معتبر نیست." }, 400);
          }
          await setChannel(env, index, channel);
          await recordUltraEvent(env, { type: "admin_channel_set", text: "مدیر مقصد لینکدونی " + index + " را تغییر داد." });
        } else if (action === "publish_text") {
          const index = Number(body.index);
          const postText = String(body.text || "").trim();
          if (!Number.isInteger(index) || index < 1 || index > 5 || !postText || postText.length > 7000) {
            return json({ ok: false, error: "متن یا شماره لینکدونی معتبر نیست." }, 400);
          }
          const channel = await getChannel(env, index);
          if (!channel) return json({ ok: false, error: "این لینکدونی تنظیم نشده است." }, 404);
          const hashtags = await generateSEOHashtags(env, postText);
          const prepared = appendSEOHashtagsWithEntities(postText, [], hashtags, 4096);
          await tg(env, "sendMessage", {
            chat_id: channel,
            text: prepared.text,
            entities: prepared.entities,
            disable_web_page_preview: true
          });
          await recordUltraEvent(env, { type: "admin_site_publish", text: "انتشار مستقیم متن از پنل سایت در لینکدونی " + index + " انجام شد." });
        } else if (action === "clear_channel") {
          const index = Number(body.index);
          if (!Number.isInteger(index) || index < 1 || index > 5) return json({ ok: false, error: "شماره لینکدونی معتبر نیست." }, 400);
          await storage(env).delete(index === 1 ? "target_channel" : "target_channel:" + index);
          await recordUltraEvent(env, { type: "admin_channel_clear", text: "مدیر مقصد لینکدونی " + index + " را حذف کرد." });
        } else if (action === "allow_user" || action === "deny_user") {
          const userId = String(body.userId || "").trim();
          if (!/^\\d{5,20}$/.test(userId) || adminIds(env).includes(userId)) return json({ ok: false, error: "شناسه کاربر معتبر نیست یا متعلق به مدیر است." }, 400);
          await setAllowed(env, userId, action === "allow_user");
          await recordUltraEvent(env, { type: action, text: "دسترسی کاربر " + userId + (action === "allow_user" ? " فعال شد." : " لغو شد.") });
        } else if (action === "update_schedule") {
          const id = String(body.id || "");
          const day = String(body.day || "");
          const hour = String(body.hour || "");
          const minute = String(body.minute || "");
          if (!/^[a-z0-9-]{8,50}$/i.test(id) || /^\d{4}-\d{2}-\d{2}$/.test(day) === false ||
              /^(?:[01]\d|2[0-3])$/.test(hour) === false || /^[0-5]\d$/.test(minute) === false) {
            return json({ ok: false, error: "تاریخ یا ساعت واردشده معتبر نیست." }, 400);
          }
          const key = "schedule:" + id;
          const raw = await storage(env).get(key);
          if (!raw) return json({ ok: false, error: "زمان‌بندی پیدا نشد." }, 404);
          const job = JSON.parse(raw);
          if (job.status !== "pending") return json({ ok: false, error: "فقط زمان‌بندی در انتظار قابل ویرایش است." }, 409);
          const date = new Date(day + "T12:00:00Z");
          if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) {
            return json({ ok: false, error: "تاریخ انتخاب‌شده معتبر نیست." }, 400);
          }
          const dueAt = scheduledEpoch(day, hour, minute);
          if (!Number.isFinite(dueAt) || dueAt <= Date.now() + 60000) {
            return json({ ok: false, error: "زمان جدید باید حداقل یک دقیقه در آینده باشد." }, 400);
          }
          job.day = day;
          job.hour = hour;
          job.minute = minute;
          job.dueAt = dueAt;
          job.persianLabel = new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
            timeZone: IRAN_TIMEZONE, dateStyle: "long"
          }).format(date);
          job.updatedAt = Date.now();
          await storage(env).put(key, JSON.stringify(job));
          await recordUltraEvent(env, { type: "schedule_updated", text: "مدیر زمان یک انتشار زمان‌بندی‌شده را از پنل تغییر داد." });
        } else if (action === "cancel_schedule") {
          const id = String(body.id || "");
          if (!/^[a-z0-9-]{8,50}$/i.test(id)) return json({ ok: false, error: "شناسه زمان‌بندی معتبر نیست." }, 400);
          const key = "schedule:" + id;
          const raw = await storage(env).get(key);
          if (!raw) return json({ ok: false, error: "زمان‌بندی پیدا نشد." }, 404);
          const job = JSON.parse(raw);
          if (job.status !== "pending") return json({ ok: false, error: "فقط زمان‌بندی در انتظار قابل لغو است." }, 409);
          job.status = "cancelled";
          job.cancelledAt = Date.now();
          await storage(env).put(key, JSON.stringify(job));
          await recordUltraEvent(env, { type: "schedule_cancelled", text: "مدیر یک زمان‌بندی را از پنل سایت لغو کرد." });
        } else if (action !== "overview" && action !== "ultra_health") {
          return json({ ok: false, error: "عملیات ناشناخته است." }, 400);
        }
        const channels = await getChannels(env);
        const scheduleKeys = await listAllKeys(env, "schedule:");
        const schedules = [];
        for (const item of scheduleKeys.slice(-100)) {
          const raw = await storage(env).get(item.name);
          if (!raw) continue;
          try {
            const job = JSON.parse(raw);
            schedules.push({
              id: item.name.slice(9),
              status: String(job.status || "unknown"),
              label: String(job.persianLabel || job.day || "زمان‌بندی"),
              day: String(job.day || ""),
              dueAt: Number(job.dueAt || 0),
              hour: String(job.hour || ""),
              minute: String(job.minute || ""),
              destinations: (Array.isArray(job.destinations) ? job.destinations.map(x => "لینکدونی " + x.index).join("، ") : "لینکدونی " + (job.destinationIndex || 1))
            });
          } catch {}
        }
        schedules.sort((a,b) => a.id.localeCompare(b.id));
        const incidentsRaw = await readStoredArray(env, "guardian:incidents");
        const incidents = incidentsRaw.slice(-30).map(x => ({
          at: Number(x.at || 0), category: String(x.category || ""), error: String(x.error || "")
        }));
        const users = (await listAllKeys(env, "allowed:")).map(x => x.name.slice(8)).slice(0, 200);
        const eventsRaw = await readStoredArray(env, "ultra_events");
        const events = eventsRaw.slice(-100).reverse().map(x => ({
          at: Number(x.at || 0), type: String(x.type || ""), text: String(x.text || "")
        }));
        const heartbeat = Number(await storage(env).get("ultra_cron_heartbeat") || 0);
        return json({
          ok: true,
          user: { id: user.id, first_name: user.first_name || "" },
          channels, schedules, incidents, events, users,
          analytics: buildAdminAnalytics(events),
          health,
          heartbeat: heartbeat ? new Date(heartbeat).toLocaleString("fa-IR", { timeZone: "Asia/Tehran" }) : null
        });
      } catch (error) {
        console.error("Admin mini app operation failed", error);
        return json({ ok: false, error: "اجرای عملیات پنل ناموفق بود؛ گزارش Worker را بررسی کن." }, 500);
      }
    }
    if (request.method === "GET" && url.pathname === "/") return new Response("LINKDONI BOT is running.");
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

    if (env.WEBHOOK_SECRET) {
      const received = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
      if (received !== env.WEBHOOK_SECRET) return new Response("Unauthorized", { status: 401 });
    }

    try {
      const update = await request.json();
      if (update.callback_query) {
        await handleCallback(appEnv, update.callback_query);
      } else if (update.message) {
        const message = update.message;
        const privateChat = message.chat?.type === "private";
        const senderId = String(message.from?.id || "");
        const admin = isAdmin(senderId, appEnv);
        const commandText = String(message.text || "").trim();
        let preserveOriginal = false;
        if (privateChat && admin && !commandText.startsWith("/") && commandText !== "🚀 استارت") {
          try {
            preserveOriginal = (await storage(appEnv).get("admin_publish_mode:" + senderId)) === "1";
          } catch (cleanupCheckError) {
            console.error("Could not check admin publish mode before cleanup", cleanupCheckError);
            preserveOriginal = true;
          }
        }
        await handleMessage(appEnv, message);
        if (privateChat && !preserveOriginal) {
          try {
            await schedulePrivateMessageCleanup(appEnv, message.chat.id, message.message_id);
          } catch (cleanupError) {
            console.error("Could not schedule incoming private message cleanup", cleanupError);
          }
        }
      }
      return json({ ok: true });
    } catch (error) {
      console.error("Update failed:", error);
      try { await reportGuardianIncident(env, "telegram_webhook", error, { method: request.method }); }
      catch (guardianError) { console.error("ULTRA GUARDIAN reporting failed", guardianError); }
      return json({ ok: false }, 200);
    }
  },
};
