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

async function getChannel(env) {
  return env.LINKDONI_KV.get("target_channel");
}

async function setChannel(env, channel) {
  return env.LINKDONI_KV.put("target_channel", channel);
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

function panelKeyboard() {
  return {
    inline_keyboard: [
      [{ text: "📌 راهنمای ربات", callback_data: "help" }, { text: "📊 وضعیت", callback_data: "status" }],
      [{ text: "👥 راهنمای مدیریت کاربران", callback_data: "users_help" }],
    ],
  };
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

function groupLinkKeyboard(message) {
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
      style: "primary",
      url,
    }]),
  };
}

async function answerCallback(env, callbackId, text) {
  return tg(env, "answerCallbackQuery", { callback_query_id: callbackId, text });
}

async function handleCallback(env, query) {
  const id = query.from.id;
  if (!isAdmin(id, env)) {
    await answerCallback(env, query.id, "⛔ دسترسی مدیریت نداری.");
    return;
  }

  const data = query.data || "";
  if (data === "help") {
    await answerCallback(env, query.id, "راهنما برایت ارسال شد.");
    await sendText(env, id,
      "📌 راهنمای مدیریت\n\n/setchannel @Channel — تعیین کانال مقصد\n/allow 123456 — مجازکردن کاربر\n/deny 123456 — حذف دسترسی کاربر\n/users — نمایش کاربران مجاز\n\nهر پیام یا عکسی که به ربات بفرستی، در کانال مقصد منتشر می‌شود."
    );
    return;
  }

  if (data === "status") {
    const channel = await getChannel(env);
    await answerCallback(env, query.id, channel ? "کانال مقصد تنظیم شده است." : "هنوز کانال مقصد تنظیم نشده است.");
    await sendText(env, id, `📊 وضعیت ربات\nکانال مقصد: ${channel || "تنظیم نشده"}\nتعداد مدیران: ${adminIds(env).length}`);
    return;
  }

  if (data === "users_help") {
    await answerCallback(env, query.id, "دستورهای کاربران ارسال شد.");
    await sendText(env, id, "👥 مدیریت کاربران\n/allow شناسه — اجازه ارسال پست برای کاربر\n/deny شناسه — لغو اجازه\n/users — نمایش فهرست کاربران مجاز\n\nکاربران مجاز می‌توانند پست پیشنهادی بفرستند؛ انتشار آن فقط پس از تأیید مدیر انجام می‌شود.");
    return;
  }

  const match = data.match(/^(approve|reject):(\-?\d+):(\d+)$/);
  if (!match) {
    await answerCallback(env, query.id, "این دکمه معتبر نیست.");
    return;
  }

  const [, action, sourceChat, sourceMessage] = match;
  if (action === "reject") {
    await answerCallback(env, query.id, "پیشنهاد رد شد.");
    try { await sendText(env, sourceChat, "❌ پیشنهادت توسط مدیر رد شد."); } catch {}
    try { await tg(env, "editMessageReplyMarkup", { chat_id: query.message.chat.id, message_id: query.message.message_id, reply_markup: { inline_keyboard: [] } }); } catch {}
    return;
  }

  const channel = await getChannel(env);
  if (!channel) {
    await answerCallback(env, query.id, "اول کانال مقصد را با /setchannel تنظیم کن.");
    return;
  }

  const linkKeyboard = groupLinkKeyboard(query.message);
  await copyMessageWithLinkButtons(env, {
    chat_id: channel,
    from_chat_id: sourceChat,
    message_id: Number(sourceMessage),
  }, query.message, linkKeyboard);
  await answerCallback(env, query.id, "✅ پست در کانال منتشر شد.");
  try { await sendText(env, sourceChat, "✅ پیشنهادت تأیید و منتشر شد."); } catch {}
  try { await tg(env, "editMessageReplyMarkup", { chat_id: query.message.chat.id, message_id: query.message.message_id, reply_markup: { inline_keyboard: [] } }); } catch {}
}

async function handleMessage(env, message) {
  if (!message || !message.from || message.from.is_bot) return;
  const userId = String(message.from.id);
  const chatId = message.chat.id;
  const text = (message.text || "").trim();
  const admin = isAdmin(userId, env);

  if (text.startsWith("/start")) {
    if (admin) {
      await sendText(env, chatId, "سلام مدیر عزیز 👋\nپنل مدیریت لینکدونی آماده است.", { reply_markup: panelKeyboard() });
    } else if (await isAllowed(env, userId)) {
      await sendText(env, chatId, "سلام! 🌟\nپیام یا محتوای پیشنهادی‌ات را بفرست تا برای بررسی مدیران ارسال شود.");
    } else {
      await sendText(env, chatId, "سلام! در حال حاضر اجازه استفاده از این ربات را نداری.");
    }
    return;
  }

  if (text.startsWith("/help")) {
    await sendText(env, chatId, admin
      ? "دستورها:\n/setchannel @Channel\n/allow شناسه\n/deny شناسه\n/users\n\nتمام پست‌ها، حتی پست مدیران، ابتدا برای تأیید ارسال می‌شوند و فقط با زدن دکمه تأیید در لینکدونی ثبت خواهند شد."
      : "محتوای پیشنهادی‌ات را بفرست تا برای مدیران ارسال شود.");
    return;
  }

  if (admin && text.startsWith("/setchannel")) {
    const channel = text.split(/\s+/)[1];
    if (!channel || !/^(@[A-Za-z0-9_]{5,}|-100\d+)$/.test(channel)) {
      await sendText(env, chatId, "فرمت درست: /setchannel @ChannelUsername\nیا شناسه عددی کانال.");
      return;
    }
    await setChannel(env, channel);
    await sendText(env, chatId, `✅ کانال مقصد تنظیم شد: ${channel}\nمطمئن شو ربات در کانال ادمین است و اجازه ارسال پیام دارد.`);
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
    const keyboard = {
      inline_keyboard: [[
        { text: "✅ تأیید و ثبت در لینکدونی", callback_data: `approve:${chatId}:${message.message_id}` },
        { text: "❌ لغو", callback_data: `reject:${chatId}:${message.message_id}` },
      ]],
    };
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

  const keyboard = {
    inline_keyboard: [[
      { text: "✅ تأیید و انتشار", callback_data: `approve:${chatId}:${message.message_id}` },
      { text: "❌ رد پیشنهاد", callback_data: `reject:${chatId}:${message.message_id}` },
    ]],
  };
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
