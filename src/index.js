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

async function tg(env, method, payload) {
  if (!env.BOT_TOKEN) throw new Error("BOT_TOKEN is not configured");
  const response = await fetch(`${API}/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!data.ok) throw new Error(data.description || "Telegram API error");
  return data.result;
}

async function sendText(env, chatId, text, extra = {}) {
  return tg(env, "sendMessage", {
    chat_id: chatId,
    text,
    ...extra,
  });
}

async function getChannel(env, index = 1) {
  return env.LINKDONI_KV.get(index === 1 ? "target_channel" : `target_channel:${index}`);
}

async function setChannel(env, index, channel) {
  return env.LINKDONI_KV.put(index === 1 ? "target_channel" : `target_channel:${index}`, channel);
}

async function getChannels(env) {
  const channels = [];
  for (let i = 1; i <= 5; i++) {
    const channel = await getChannel(env, i);
    if (channel) channels.push({ index: i, channel });
  }
  return channels;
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
  rows.push([{ text: "❌ لغو انتشار", callback_data: `reject:${chatId}:${messageId}` }]);
  return { inline_keyboard: rows };
}

async function isAllowed(env, id) {
  return (await env.LINKDONI_KV.get(`allowed:${id}`)) === "1";
}

async function setAllowed(env, id, allowed) {
  if (allowed) await env.LINKDONI_KV.put(`allowed:${id}`, "1");
  else await env.LINKDONI_KV.delete(`allowed:${id}`);
}

async function notifyAdmins(env, text, extra = {}) {
  for (const id of adminIds(env)) {
    try { await sendText(env, id, text, extra); } catch (e) { console.error("Admin notification failed", e); }
  }
}

function mainMenuKeyboard() {
  return {
    keyboard: [[{ text: "🚀 استارت" }, { text: "📚 راهنما" }]],
    resize_keyboard: true,
    is_persistent: true,
  };
}

function panelKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: "📊 وضعیت ربات", callback_data: "status" },
        { text: "🗂 لینکدونی‌ها", callback_data: "channels" },
      ],
      [
        { text: "🎨 رنگ دکمه‌ها", callback_data: "linkstyle" },
        { text: "👥 کاربران مجاز", callback_data: "users" },
      ],
      [{ text: "📚 راهنمای کامل ربات", callback_data: "help" }],
    ],
  };
}

function adminHelpText() {
  return [
    "📚 راهنمای کامل مدیریت ربات",
    "",
    "⚙️ دستورات اصلی",
    "/panel — باز کردن پنل مدیریت",
    "/help — نمایش همین راهنما",
    "/status — مشاهده وضعیت و تنظیمات ربات",
    "/channels — مشاهده لینکدونی‌های تنظیم‌شده",
    "",
    "🗂 تنظیم لینکدونی‌ها",
    "/setchannel 1 @ChannelUsername",
    "/setchannel 2 @ChannelUsername",
    "/setchannel 3 @ChannelUsername",
    "/setchannel 4 @ChannelUsername",
    "/setchannel 5 @ChannelUsername",
    "",
    "برای تغییر مقصد، همان دستور را با نام کانال جدید تکرار کن. ربات باید در کانال ادمین و دارای اجازه ارسال پیام باشد. برای کانال خصوصی می‌توانی شناسه عددی کانال را وارد کنی.",
    "",
    "👥 مدیریت کاربران",
    "/allow 123456789 — دادن اجازه ارسال پیشنهاد به کاربر",
    "/deny 123456789 — لغو دسترسی کاربر",
    "/users — نمایش فهرست کاربران مجاز",
    "/myid — نمایش شناسه عددی خودت",
    "",
    "🎨 تنظیم ظاهر دکمه‌ها",
    "از پنل مدیریت وارد «رنگ دکمه‌ها» شو و یکی از رنگ‌های آبی، سبز یا قرمز را انتخاب کن. این رنگ برای دکمه‌های لینک پست‌های بعدی استفاده می‌شود.",
    "",
    "🚀 روش انتشار پست",
    "1) متن، عکس، ویدئو یا محتوای موردنظر را برای ربات بفرست.",
    "2) ربات یک پیش‌نمایش همراه دکمه‌های تأیید می‌سازد.",
    "3) مقصد موردنظر را انتخاب کن: لینکدونی مشخص یا «ثبت در هر دو لینکدونی».",
    "4) برای منصرف‌شدن، «لغو انتشار» را بزن.",
    "",
    "🔗 دکمه‌های لینک",
    "اگر پست شامل لینک باشد، ربات لینک‌ها را به دکمه تبدیل می‌کند. حداکثر ۱۰ لینک یکتا از هر پست استخراج می‌شود.",
    "",
    "🔒 نکات مهم",
    "• انتشار فقط با فشردن دکمه تأیید انجام می‌شود.",
    "• برای ثبت در هر دو، لینکدونی شماره ۱ و ۲ باید تنظیم شده باشند.",
    "• اگر انتشار ناموفق بود، دسترسی ربات و مجوز ارسال در کانال را بررسی کن.",
    "• شناسه عددی کاربران را بدون @ وارد کن."
  ].join("\n");
}

function userHelpText() {
  return [
    "📚 راهنمای استفاده از ربات",
    "",
    "اگر دسترسی داشته باشی، می‌توانی متن، عکس، ویدئو یا محتوای پیشنهادی را برای ربات بفرستی.",
    "پیشنهادت برای بررسی به مدیران ارسال می‌شود و فقط مدیر می‌تواند آن را تأیید و در لینکدونی منتشر کند.",
    "",
    "برای دریافت دسترسی یا پیگیری پیشنهادت با یکی از مدیران ربات تماس بگیر.",
    "",
    "دستورها:",
    "/start — شروع کار با ربات",
    "/help — نمایش راهنما",
    "/myid — نمایش شناسه عددی خودت"
  ].join("\n");
}



function removeVisibleUrls(value) {
  return (value || "")
    .replace(/https?:\/\/[^\s<>"']+|www\.[^\s<>"']+/gi, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .trim();
}

async function copyMessageWithLinkButtons(env, payload, sourceMessage, linkKeyboard) {
  const copied = await tg(env, "copyMessage", {
    ...payload,
    ...(linkKeyboard ? { reply_markup: linkKeyboard } : {}),
  });

  if (linkKeyboard && sourceMessage?.text) {
    await tg(env, "editMessageText", {
      chat_id: payload.chat_id,
      message_id: copied.message_id,
      text: removeVisibleUrls(sourceMessage.text) || " ",
      disable_web_page_preview: true,
      reply_markup: linkKeyboard,
    });
  } else if (linkKeyboard && sourceMessage?.caption) {
    await tg(env, "editMessageCaption", {
      chat_id: payload.chat_id,
      message_id: copied.message_id,
      caption: removeVisibleUrls(sourceMessage.caption) || " ",
      reply_markup: linkKeyboard,
    });
  }
  return copied;
}

function groupLinkKeyboard(message, buttonStyle = "primary") {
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
        ? "ورود به گروه"
        : "ورود به لینک",
      style: buttonStyle,
      url,
    }]),
  };
}

async function answerCallback(env, callbackId, text) {
  return tg(env, "answerCallbackQuery", { callback_query_id: callbackId, text });
}

async function editPanelMessage(env, query, text, keyboard = panelKeyboard()) {
  if (!query.message) throw new Error("Panel message is unavailable");
  return tg(env, "editMessageText", {
    chat_id: query.message.chat.id,
    message_id: query.message.message_id,
    text,
    reply_markup: keyboard,
    disable_web_page_preview: true,
  });
}

async function handleCallback(env, query) {
  const id = query.from.id;
  if (!isAdmin(id, env)) {
    await answerCallback(env, query.id, "⛔ دسترسی مدیریت نداری.");
    return;
  }

  const data = query.data || "";
  if (data === "help") {
    await answerCallback(env, query.id, "راهنمای کامل ارسال شد.");
    await editPanelMessage(env, query, adminHelpText(), {
      inline_keyboard: [[{ text: "↩️ بازگشت به پنل", callback_data: "panel" }]]
    });
    return;
  }

  if (data === "linkstyle") {
    const current = (await env.LINKDONI_KV.get("link_button_style")) || "primary";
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
    await env.LINKDONI_KV.put("link_button_style", style);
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
    await editPanelMessage(env, query, "✨ مرکز فرماندهی لینکدونی\n\nاز این پنل برای کنترل مقصدها، کاربران، ظاهر دکمه‌ها و وضعیت ربات استفاده کن.\nبرای دیدن آموزش کامل، «راهنمای کامل ربات» را بزن.");
    return;
  }

  if (data === "status") {
    const channels = await getChannels(env);
    const listed = await env.LINKDONI_KV.list({ prefix: "allowed:", limit: 1000 });
    const channelLines = Array.from({ length: 5 }, (_, i) => {
      const found = channels.find((x) => x.index === i + 1);
      return `${i + 1}. ${found ? found.channel : "تنظیم نشده"}`;
    });
    await answerCallback(env, query.id, "گزارش آماده شد.");
    await editPanelMessage(env, query,
      "📊 گزارش وضعیت ربات\n\n🗂 لینکدونی‌ها:\n" + channelLines.join("\n") +
      `\n\n👑 تعداد مدیران: ${adminIds(env).length}\n👥 کاربران مجاز: ${listed.keys.length}`,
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
    const listed = await env.LINKDONI_KV.list({ prefix: "allowed:", limit: 1000 });
    const ids = listed.keys.map((x) => x.name.slice(8));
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

  const buttonStyle = (await env.LINKDONI_KV.get("link_button_style")) || "primary";
  const linkKeyboard = groupLinkKeyboard(query.message, buttonStyle);
  let published = 0;
  for (const destination of uniqueSelected) {
    try {
      await copyMessageWithLinkButtons(env, {
        chat_id: destination.channel,
        from_chat_id: sourceChat,
        message_id: Number(sourceMessage),
      }, query.message, linkKeyboard);
      published++;
    } catch (error) {
      console.error("Publish failed for destination", destination.index, error);
    }
  }
  await answerCallback(env, query.id, published === uniqueSelected.length
    ? "✅ انتشار با موفقیت انجام شد."
    : `⚠️ در ${published} مقصد از ${uniqueSelected.length} مقصد منتشر شد.`);
  try { await sendText(env, sourceChat, `نتیجه انتشار: ${published} از ${uniqueSelected.length} لینکدونی.`); } catch {}
  try { await tg(env, "editMessageReplyMarkup", { chat_id: query.message.chat.id, message_id: query.message.message_id, reply_markup: { inline_keyboard: [] } }); } catch {}
}

async function handleMessage(env, message) {
  if (!message || !message.from || message.from.is_bot) return;
  const userId = String(message.from.id);
  const chatId = message.chat.id;
  const text = (message.text || "").trim();
  const admin = isAdmin(userId, env);

  if (text.startsWith("/start") || text === "🚀 استارت") {
    if (admin) {
      await sendText(env, chatId, "⚙️ سلام مدیر عزیز 👋\\nاز دکمه‌های پایین برای دسترسی سریع به استارت و راهنما استفاده کن.", { reply_markup: mainMenuKeyboard() });
      await sendText(env, chatId, "⚙️ پنل مدیریت لینکدونی\\n\\nاز این بخش می‌تونی ربات رو مدیریت کنی.", { reply_markup: panelKeyboard() });
    } else if (await isAllowed(env, userId)) {
      await sendText(env, chatId, "سلام! 🌟\\nپیام یا محتوای پیشنهادی‌ات را بفرست تا برای بررسی مدیران ارسال شود.", { reply_markup: mainMenuKeyboard() });
    } else {
      await sendText(env, chatId, "سلام! در حال حاضر اجازه استفاده از این ربات را نداری.\\nبرای مشاهده راهنما از دکمه پایین استفاده کن.", { reply_markup: mainMenuKeyboard() });
    }
    return;
  }

  if (text.startsWith("/panel") && admin) {
    await sendText(env, chatId, "⚙️ پنل مدیریت لینکدونی\n\nاز دکمه‌های زیر برای مدیریت ربات استفاده کن.", { reply_markup: panelKeyboard() });
    return;
  }

  if (text === "/help" || text.startsWith("/help@") || text === "📚 راهنما") {
    await sendText(env, chatId, admin ? adminHelpText() : userHelpText(), { reply_markup: mainMenuKeyboard() });
    return;
  }

  if (text === "/myid" || text.startsWith("/myid@")) {
    await sendText(env, chatId, `🪪 شناسه عددی تلگرام تو:\n\n${userId}`);
    return;
  }

  if (admin && (text === "/status" || text.startsWith("/status@"))) {
    const channels = await getChannels(env);
    const listed = await env.LINKDONI_KV.list({ prefix: "allowed:", limit: 1000 });
    const channelLines = Array.from({ length: 5 }, (_, i) => {
      const found = channels.find((x) => x.index === i + 1);
      return `${i + 1}. ${found ? found.channel : "تنظیم نشده"}`;
    });
    await sendText(env, chatId,
      "📊 وضعیت ربات\\n\\n🟢 ربات در حال اجراست\\n\\n🗂 مقصدها:\\n" + channelLines.join("\\n") +
      `\\n\\n👑 مدیران: ${adminIds(env).length}\\n👥 کاربران مجاز: ${listed.keys.length}`,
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
    const listed = await env.LINKDONI_KV.list({ prefix: "allowed:", limit: 100 });
    const ids = listed.keys.map((x) => x.name.slice(8));
    await sendText(env, chatId, ids.length ? "👥 کاربران مجاز:\n" + ids.join("\n") : "هنوز کاربری مجاز نشده است.");
    return;
  }

  const channel = await getChannel(env);
  if (admin) {
    if (!channel) {
      await sendText(env, chatId, "⚠️ ابتدا کانال مقصد را تنظیم کن:\n/setchannel @ChannelUsername");
      return;
    }
    const channels = await getChannels(env);
    if (!channels.length) {
      await sendText(env, chatId, "⚠️ ابتدا حداقل یک لینکدونی تنظیم کن؛ مثال: /setchannel 1 @ChannelUsername");
      return;
    }
    const keyboard = publishKeyboard(chatId, message.message_id, channels);
    await tg(env, "copyMessage", {
      chat_id: chatId,
      from_chat_id: chatId,
      message_id: message.message_id,
      reply_markup: keyboard,
    });
    await sendText(env, chatId, "📝 پیش‌نمایش پست آماده است. برای ثبت در لینکدونی، دکمه تأیید زیر پیش‌نمایش را بزن.");
    return;
  }

  if (!(await isAllowed(env, userId))) {
    await sendText(env, chatId, "⛔ اجازه استفاده از ربات را نداری.");
    return;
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
  async fetch(request, env) {
    if (request.method === "GET") return new Response("LINKDONI BOT is running.");
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

    if (env.WEBHOOK_SECRET) {
      const received = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
      if (received !== env.WEBHOOK_SECRET) return new Response("Unauthorized", { status: 401 });
    }

    try {
      const update = await request.json();
      if (update.callback_query) await handleCallback(env, update.callback_query);
      else if (update.message) await handleMessage(env, update.message);
      return json({ ok: true });
    } catch (error) {
      console.error("Update failed:", error);
      return json({ ok: false }, 200);
    }
  },
};
