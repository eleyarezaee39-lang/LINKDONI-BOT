const enc = new TextEncoder();

async function hmac(key, data) {
  const cryptoKey = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, data));
}
function hex(bytes) { return [...bytes].map(x => x.toString(16).padStart(2,"0")).join(""); }
function safeEqual(a,b) {
  if (a.length !== b.length) return false;
  let diff = 0; for (let i=0;i<a.length;i++) diff |= a.charCodeAt(i)^b.charCodeAt(i);
  return diff === 0;
}
export async function verifyTelegramInitData(initData, botToken, admins) {
  if (!initData || !botToken || initData.length > 8192) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) return null;
  params.delete("hash");
  const check = [...params.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => k+"="+v).join("\n");
  const secret = await hmac(enc.encode("WebAppData"), enc.encode(botToken));
  const calculated = hex(await hmac(secret, enc.encode(check)));
  if (!safeEqual(calculated, hash.toLowerCase())) return null;
  const authDate = Number(params.get("auth_date") || 0);
  if (!authDate || Math.abs(Date.now()/1000-authDate) > 3600) return null;
  let user; try { user = JSON.parse(params.get("user") || "null"); } catch { return null; }
  if (!user?.id || !admins.includes(String(user.id))) return null;
  return user;
}
export const ADMIN_APP_HTML = String.raw`<!doctype html>
<html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#090909"><title>LINKDONI X | Admin</title>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<style>
:root{color-scheme:dark;--bg:#0b0b0a;--panel:#171614;--line:#4a3b25;--gold:#d6b16a;--muted:#b3aa9a;--blue:#2479d8}*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:76px}body{margin:0;background:radial-gradient(ellipse at 50% -18%,#66502a38,transparent 48%),linear-gradient(180deg,#10100e,#090909 65%);color:#f5efe2;font-family:Tahoma,Arial,sans-serif;padding:16px 14px calc(36px + env(safe-area-inset-bottom))}.wrap{max-width:820px;margin:auto}.brand{display:flex;align-items:center;gap:13px;margin:8px 0 18px;padding:4px 2px 14px;border-bottom:1px solid #5b482b}.logo{width:48px;height:48px;border:1px solid #a8874d;border-radius:9px;display:grid;place-items:center;color:#e7c77f;font-weight:900;font-size:21px;flex:0 0 auto;background:linear-gradient(145deg,#282116,#0e0d0b);box-shadow:inset 0 0 14px #000}.brand b{font-family:Georgia,serif;letter-spacing:1px}.brand{gap:10px}.brand-copy{min-width:0;flex:1}.lang-toggle{min-width:48px;padding:8px 11px;min-height:36px}.hero,.section{padding:14px;margin-bottom:10px}.hero{padding:17px}.section h2{margin-bottom:10px;padding-bottom:8px}.quick-nav{padding:7px 3px;margin-bottom:10px}.quick-nav a{padding:7px 10px}.grid{gap:8px;margin-bottom:10px}.stat{padding:11px}.stat strong{font-size:22px}button,a{-webkit-tap-highlight-color:transparent}body{padding-top:10px}.brand small{display:block;color:var(--muted);margin-top:5px;letter-spacing:1.4px}.hero,.card,.section{background:linear-gradient(145deg,#1b1915,#121210);border:1px solid var(--line);border-radius:10px;padding:18px;margin-bottom:14px;scroll-margin-top:76px;box-shadow:0 8px 22px #0005}.hero{background:linear-gradient(125deg,#2b2418,#15130f 70%);padding:22px;border-color:#78603a}.eyebrow{color:var(--gold);font-size:10px;letter-spacing:2px}.hero h1{font-family:Georgia,serif;font-size:23px;letter-spacing:.2px;margin:10px 0}.muted{color:var(--muted);font-size:12px;line-height:1.9}.quick-nav{position:sticky;top:0;z-index:5;display:flex;gap:7px;overflow-x:auto;white-space:nowrap;padding:10px 3px;margin:0 -1px 14px;background:#0c0c0bf2;border-bottom:1px solid #4a3b25;backdrop-filter:blur(12px);scrollbar-width:none}.quick-nav::-webkit-scrollbar{display:none}.quick-nav a{flex:0 0 auto;text-decoration:none;color:#e1d2b1;background:#211c13;border:1px solid #66502e;border-radius:7px;padding:9px 13px;font-size:11px}.quick-nav a:active{background:#3a2c18;color:#ffe0a0}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:11px;margin-bottom:16px}.stat{background:linear-gradient(145deg,#211e18,#121210);border:1px solid #514027;border-radius:9px;padding:15px;min-width:0}.stat span{font-size:11px;color:var(--muted)}.stat strong{display:block;font-size:25px;color:var(--gold);margin-top:8px;overflow-wrap:anywhere}.section{padding:17px}.section h2{font-family:Georgia,serif;font-size:16px;line-height:1.7;margin:0 0 14px;padding-bottom:11px;border-bottom:1px solid #55432a;color:#ead6ad}.row{display:flex;gap:9px;align-items:stretch;flex-wrap:wrap;margin:11px 0}.row input,.row select,textarea{min-width:0;flex:1;background:#0d0d0c;color:#fff;border:1px solid #5a482b;border-radius:7px;padding:12px;font:inherit;font-size:13px}.row input:focus,.row select:focus,textarea:focus{outline:1px solid var(--gold);border-color:var(--gold)}textarea{width:100%;min-height:125px;resize:vertical;line-height:1.9}.btn{border:1px solid #9a7941;background:linear-gradient(145deg,#302516,#1b170f);color:#e6c47e;padding:11px 14px;border-radius:7px;font-weight:bold;font-size:12px;min-height:42px;box-shadow:inset 0 1px #ffffff0c}.btn:active{transform:scale(.985)}.btn.danger{border-color:#71352e;color:#ffaaa0;background:#25110f}.btn:disabled{opacity:.5}.item{border-top:1px solid #3d3222;padding:13px 0;font-size:12px;line-height:1.9;overflow-wrap:anywhere}.item:first-child{border:0}.pill{color:var(--gold)}.health-check{display:flex;justify-content:space-between;gap:10px;align-items:flex-start}.health-status{font-weight:bold;white-space:nowrap}.health-status.ok{color:#7ed6a1}.health-status.warning{color:#e8bd62}.health-status.error{color:#ff8d82}.health-meta{font-size:10px;color:var(--muted);margin-top:4px}#notice{position:sticky;top:58px;z-index:6;background:#211a0e;border:1px solid #9a7941;border-radius:7px;padding:11px;margin-bottom:11px;font-size:12px;display:none}.small{font-size:11px;color:var(--muted)}#refresh{margin-top:3px;width:100%}.auth-line{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.auth-ok{color:#83d5a0;font-weight:bold}.auth-bad{color:#ff9187;font-weight:bold}.report-event{padding:11px 0;border-bottom:1px solid #3d3222}.report-event:last-child{border-bottom:0}.report-event time{display:block;color:#b7a88d;font-size:10px;margin-bottom:4px}@media(min-width:650px){body{padding:24px 22px 42px}.section{padding:21px}.quick-nav{border-radius:8px}.grid{grid-template-columns:repeat(4,minmax(0,1fr))}}@media(max-width:380px){body{padding-left:9px;padding-right:9px}.section,.hero{padding:14px}.row .btn{flex:1}.health-check{gap:6px}.health-status{font-size:11px}}
.hero,.section{padding:14px;margin-bottom:10px}.hero{padding:17px}.section h2{margin-bottom:10px;padding-bottom:8px}.quick-nav{padding:7px 3px;margin-bottom:10px}.quick-nav a{padding:7px 10px}.grid{gap:8px;margin-bottom:10px}.stat{padding:11px}.stat strong{font-size:22px}body{padding-top:10px}@media(min-width:650px){.section{padding:15px}}
/* Compact, touch-friendly admin refresh */
:root{--gold:#e0bd75;--line:#51412a}
body{padding:8px 10px calc(22px + env(safe-area-inset-bottom));font-size:13px}
.wrap{max-width:900px}
.brand{margin:4px 0 9px;padding:2px 1px 9px;gap:9px}
.logo{width:39px;height:39px;font-size:18px;border-radius:8px}
.brand small{font-size:9px;letter-spacing:1px;margin-top:2px}
.hero,.section{padding:11px;margin-bottom:8px;border-radius:9px;box-shadow:0 5px 16px #0004}
.hero{padding:13px}
.hero h1{font-size:19px;margin:5px 0}
.eyebrow{font-size:9px;letter-spacing:1.4px}
.muted{font-size:11px;line-height:1.65}
.quick-nav{gap:5px;padding:6px 2px;margin-bottom:8px}
.quick-nav a{padding:6px 9px;font-size:10px;border-radius:6px}
.grid{gap:7px;margin-bottom:8px}
.stat{padding:9px;border-radius:8px}
.stat span{font-size:10px;line-height:1.5}
.stat strong{font-size:20px;margin-top:4px}
.section h2{font-family:Tahoma,Arial,sans-serif;font-size:14px;margin:0 0 8px;padding-bottom:7px;line-height:1.5}
.row{gap:7px;margin:8px 0}
.row input,.row select,textarea{padding:9px 10px;font-size:12px;border-radius:7px;min-height:38px}
textarea{min-height:88px!important;line-height:1.7;margin:7px 0!important}
.btn{min-height:36px;padding:8px 11px;font-size:11px;border-radius:7px;box-shadow:inset 0 1px #ffffff12;transition:filter .15s,transform .15s,border-color .15s}
.btn:hover{filter:brightness(1.14);border-color:#d6b16a}
.btn:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--gold);outline-offset:2px}
.btn:active{transform:translateY(1px) scale(.99)}
.btn:disabled{opacity:.55;cursor:wait}
.item{padding:9px 0;font-size:11px;line-height:1.65}
#notice{top:48px;padding:8px 10px;font-size:11px}
#refresh{padding:10px!important;margin-top:4px}
.health-meta,.small{font-size:10px}
.report-event{padding:8px 0}
@media(min-width:650px){body{padding:12px 18px 28px}.section{padding:13px}.hero{padding:16px}.grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:420px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}.row .btn{flex:1 1 auto}.brand{margin-bottom:7px}.quick-nav a{padding:6px 8px}}
.calendar-toolbar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:12px 0}.calendar-toolbar strong{font-size:13px;text-align:center}.calendar-legend{display:flex;flex-wrap:wrap;gap:12px;font-size:10px;color:var(--muted);margin:8px 0}.calendar-grid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;direction:rtl}.calendar-weekday,.calendar-cell{min-width:0;text-align:center;border:1px solid #3b3020;border-radius:7px;padding:7px 1px;font-size:10px}.calendar-weekday{color:var(--gold);font-weight:700;background:#211a10}.calendar-cell{min-height:48px;background:#101010;color:#eee;cursor:pointer}.calendar-cell.empty{visibility:hidden}.calendar-cell.selected{outline:2px solid var(--gold);background:#2a2114}.calendar-cell.today{border-color:#d6b16a}.calendar-cell b{display:block;font-size:12px}.calendar-dots{display:flex;justify-content:center;gap:3px;margin-top:5px}.calendar-dots i{width:5px;height:5px;border-radius:50%;background:#d6b16a}.calendar-dots i.done{background:#65b98a}.calendar-dots i.failed{background:#df7777}.calendar-day-title{font-size:12px;font-weight:700;margin:15px 0 5px}.schedule-card{padding:10px;margin:7px 0;border:1px solid #403321;border-radius:9px;background:#111}.schedule-card-head{display:flex;justify-content:space-between;gap:8px;align-items:center}.schedule-card .meta{font-size:10px;color:var(--muted);margin:5px 0 8px}.schedule-actions{display:flex;gap:6px;flex-wrap:wrap}.schedule-actions .btn{min-height:30px;padding:6px 10px}.schedule-state{font-size:10px;border-radius:20px;padding:3px 7px;background:#2b2418;color:#e6c987}.schedule-editor{margin-top:10px;padding:11px;border:1px solid var(--gold);border-radius:9px;background:#17130d}.schedule-editor label{display:block;font-size:11px;margin:7px 0 4px}.schedule-editor input{width:100%;padding:9px;border-radius:7px;background:#090909;color:#fff;border:1px solid #4b3a20}.schedule-editor .row{margin-top:10px}@media(max-width:360px){.calendar-cell{min-height:42px;padding:5px 0}.calendar-weekday{font-size:9px}}\n</style></head><body><main class="wrap"><header class="brand"><div class="logo">X</div><div class="brand-copy"><b>LINKDONI X</b><small>ADMIN CONTROL CENTER</small></div><button class="btn lang-toggle" id="languageToggle" type="button" aria-label="Switch language">EN</button></header><div id="notice"></div><nav class="quick-nav" aria-label="میانبرهای پنل"><a href="#dashboard">نمای کلی</a><a href="#channels">لینکدونی‌ها</a><a href="#publish">انتشار</a><a href="#schedules">زمان‌بندی</a><a href="#users">کاربران</a><a href="#health">سلامت ربات</a></nav><section class="hero"><div class="eyebrow">SECURE TELEGRAM MINI APP</div><h1>پنل عملیاتی مدیریت</h1><p class="muted auth-line" id="welcome"><span class="auth-bad">● در انتظار تأیید هویت تلگرام</span></p></section>
<div class="grid" id="dashboard"><div class="stat"><span>لینکدونی‌های فعال</span><strong id="channelsCount">—</strong></div><div class="stat"><span>زمان‌بندی‌های در انتظار</span><strong id="schedulesCount">—</strong></div><div class="stat"><span>گزارش‌های ULTRA</span><strong id="incidentsCount">—</strong></div><div class="stat"><span>وضعیت پنل</span><strong id="state" style="font-size:17px">—</strong></div><div class="stat"><span>رویدادها (۷ روز)</span><strong id="events7dCount">—</strong></div><div class="stat"><span>انتشارها (۷ روز)</span><strong id="panelPublishes7dCount">—</strong></div></div>
<section class="section" id="channels"><h2>📡 مدیریت لینکدونی‌ها</h2><div class="muted">شماره ۱ تا ۵؛ آیدی کانال مثل @ChannelName.</div><div id="channelsList" class="item">در حال دریافت…</div><div class="row"><select id="channelIndex"><option value="1">لینکدونی ۱</option><option value="2">لینکدونی ۲</option><option value="3">لینکدونی ۳</option><option value="4">لینکدونی ۴</option><option value="5">لینکدونی ۵</option></select><input id="channelValue" placeholder="@ChannelUsername"></div><div class="row"><button class="btn" id="saveChannel">ذخیره</button><button class="btn danger" id="clearChannel">حذف مقصد</button></div></section>
<section class="section" id="publish"><h2>📤 انتشار مستقیم متن</h2><div class="muted">متن با ۵ هشتگ هوشمند در مقصد انتخابی منتشر می‌شود.</div><textarea id="postText" placeholder="متن پست را بنویس…" style="width:100%;min-height:125px;background:#090909;color:#fff;border:1px solid #4b3a20;border-radius:12px;padding:12px;font:inherit;margin:10px 0"></textarea><div class="row"><select id="publishIndex"><option value="1">لینکدونی ۱</option><option value="2">لینکدونی ۲</option><option value="3">لینکدونی ۳</option><option value="4">لینکدونی ۴</option><option value="5">لینکدونی ۵</option></select><button class="btn" id="publishText">انتشار</button></div></section>
<section class="section" id="schedules"><h2>🗓 تقویم انتشار</h2><p class="muted">نمای ماهانه شمسی‌محور؛ زمان‌ها به وقت تهران. برنامه‌های در انتظار را ویرایش یا لغو کن.</p><div class="calendar-toolbar"><button class="btn" id="prevMonth" type="button">ماه قبل</button><strong id="calendarMonth">—</strong><button class="btn" id="nextMonth" type="button">ماه بعد</button></div><div class="calendar-legend"><span>● در انتظار</span><span>● انجام‌شده</span><span>● ناموفق / ناقص</span></div><div class="calendar-grid" id="calendarGrid"></div><div class="calendar-day-title" id="calendarDayTitle">انتشارهای این ماه</div><div id="scheduleList" class="schedule-cards item">در حال دریافت…</div><div id="scheduleEditor" class="schedule-editor" hidden></div></section>
<section class="section" id="users"><h2>👥 دسترسی کاربران</h2><div class="muted">شناسه عددی تلگرام را وارد کن.</div><div class="row"><input id="userId" inputmode="numeric" placeholder="شناسه عددی کاربر"><button class="btn" id="allowUser">اجازه</button><button class="btn danger" id="denyUser">لغو دسترسی</button></div><div id="usersList" class="item"></div></section>
<section class="section" id="health"><h2>🧠 سلامت ربات و هوش مصنوعی | ULTRA</h2><p class="muted">بررسی اتصال KV، تلگرام، هوش مصنوعی، Cron و صف انتشار؛ بدون انتشار پست.</p><div id="healthSummary" class="item">برای اجرای بررسی کامل، دکمه زیر را بزن.</div><div id="healthList"></div><div class="row"><button class="btn" id="runHealth" style="flex:1">بررسی سلامت</button></div><div class="small" id="healthMeta"></div></section>
<section class="section" id="incidents"><h2>🛡 گزارش‌های ULTRA</h2><div id="incidentList" class="item">در حال دریافت گزارش‌ها…</div><h3 class="muted" style="margin:16px 0 4px">رویدادهای اخیر ULTRA</h3><div id="eventList" class="item">در حال دریافت رویدادها…</div><div class="small" id="heartbeat"></div></section>
<button class="btn" id="refresh" style="width:100%;padding:14px">تازه‌سازی</button></main>
<script>
const tg=window.Telegram?.WebApp;tg?.ready();tg?.expand();const el=id=>document.getElementById(id);let busy=false;
const translations={
"نمای کلی":"Overview","لینکدونی‌ها":"Channels","انتشار":"Publish","زمان‌بندی":"Schedule","کاربران":"Users","سلامت ربات":"Bot health",
"پنل عملیاتی مدیریت":"Admin control panel","لینکدونی‌های فعال":"Active channels","زمان‌بندی‌های در انتظار":"Pending schedules","گزارش‌های ULTRA":"ULTRA reports","وضعیت پنل":"Panel status",
"مدیریت لینکدونی‌ها":"Channel management","شماره ۱ تا ۵؛ آیدی کانال مثل @ChannelName.":"Slots 1–5; use @ChannelName or a numeric channel ID.",
"ذخیره":"Save destination","حذف مقصد":"Remove selected destination","انتشار مستقیم متن":"Publish text","زمان‌بندی‌ها":"Schedules",
"مشاهده و لغو‌های در انتظار.":"View schedules and cancel pending items.",
"دسترسی کاربران":"User access","شناسه عددی تلگرام را وارد کن.":"Telegram numeric user ID; changes the bot's allowed-user list.",
"اجازه":"Allow access","لغو دسترسی":"Revoke access","سلامت ربات و هوش مصنوعی | ULTRA":"Bot & AI health | ULTRA",
"بررسی سلامت":"🩺 Run full health check","گزارش‌های ULTRA":"ULTRA reports","رویدادهای اخیر ULTRA":"Recent ULTRA events",
"تازه‌سازی":"↻ Refresh data","انتشار":"Publish now","در حال دریافت…":"Loading…","در انتظار تأیید هویت تلگرام":"Waiting for Telegram authentication",
"ذخیره":"Save destination","حذف مقصد":"Remove destination","هنوز مقصدی تنظیم نشده است.":"No destination configured yet.",
"زمان‌بندی‌ای ثبت نشده است.":"No schedules found.","کاربر مجازی ثبت نشده است.":"No allowed users found.",
"گزارش خطایی ثبت نشده است.":"No error reports.","هنوز رویدادی ثبت نشده است.":"No recent events.",
"برای اجرای بررسی کامل، دکمه زیر را بزن.":"Run the full check using the button below.",
"در حال بررسی سرویس‌ها…":"Checking services…","اجرای دوباره بررسی سلامت":"Run health check again",
"✓ هویت مدیر تأیید شد":"✓ Admin verified","متصل":"Connected","خطا":"Error",
"متن پست را بنویس…":"Write your post…","@ChannelUsername":"@ChannelUsername",
"نمای کلی":"Overview","لینکدونی ۱":"Channel 1","لینکدونی ۲":"Channel 2","لینکدونی ۳":"Channel 3","لینکدونی ۴":"Channel 4","لینکدونی ۵":"Channel 5"
};
const langKey='linkdoni_admin_language';
function applyLanguage(lang){
 const english=lang==='en';document.documentElement.lang=english?'en':'fa';document.document.documentElement.dir=english?'ltr':'rtl';
 const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);let node;
 while((node=walker.nextNode())){const raw=node.nodeValue;const trimmed=raw.trim();if(!trimmed)continue;
  if(english&&translations[trimmed])node.nodeValue=raw.replace(trimmed,translations[trimmed]);
  else if(!english){const reverse=Object.entries(translations).find(([,v])=>v===trimmed);if(reverse)node.nodeValue=raw.replace(trimmed,reverse[0]);}
 }
 document.querySelectorAll('input[placeholder],textarea[placeholder]').forEach(x=>{const value=x.getAttribute('placeholder');if(english&&translations[value])x.setAttribute('placeholder',translations[value]);else if(!english){const reverse=Object.entries(translations).find(([,v])=>v===value);if(reverse)x.setAttribute('placeholder',reverse[0]);}});
 document.querySelectorAll('select option').forEach(x=>{const value=x.textContent.trim();if(english&&translations[value])x.textContent=translations[value];else if(!english){const reverse=Object.entries(translations).find(([,v])=>v===value);if(reverse)x.textContent=reverse[0];}});
 const toggle=document.getElementById('languageToggle');if(toggle){toggle.textContent=english?'فا':'EN';toggle.setAttribute('aria-label',english?'Switch to Persian':'Switch to English');}
 localStorage.setItem(langKey,lang);
}
let savedLanguage='fa';try{savedLanguage=localStorage.getItem(langKey)==='en'?'en':'fa'}catch{}try{applyLanguage(savedLanguage)}catch(e){console.warn('Language setup skipped',e)}const languageToggle=document.getElementById('languageToggle');if(languageToggle)languageToggle.addEventListener('click',()=>{const next=document.documentElement.lang==='fa'?'en':'fa';try{applyLanguage(next)}catch(e){console.warn('Language switch failed',e)}});
function readTelegramInitData(){const sdkData=window.Telegram?.WebApp?.initData;if(typeof sdkData==='string'&&sdkData.trim())return sdkData.trim();try{const hash=location.hash.startsWith('#')?location.hash.slice(1):location.hash;const fromHash=new URLSearchParams(hash).get('tgWebAppData');if(fromHash)return fromHash;const fromQuery=new URLSearchParams(location.search).get('tgWebAppData');if(fromQuery)return fromQuery}catch{}return ''}
function notice(s){el('notice').textContent=s;el('notice').style.display='block';setTimeout(()=>el('notice').style.display='none',3500)}
async function api(action,extra={}){const initData=readTelegramInitData();if(!initData)throw new Error('اطلاعات ورود تلگرام دریافت نشد. پنل را با دکمه آبی «سایت مدیریت» در گفت‌وگوی خصوصی ربات باز کن؛ اگر باز هم خطا دیدی، ربات را به‌روزرسانی و دوباره باز کن.');const r=await fetch('/api/admin/action',{method:'POST',cache:'no-store',headers:{'content-type':'application/json'},body:JSON.stringify({initData,action,...extra})});let d;try{d=await r.json()}catch{throw new Error('پاسخ سرور قابل خواندن نیست؛ دوباره تلاش کن.')}if(!r.ok||!d.ok)throw new Error(d.error||'درخواست ناموفق بود');return d}
function item(text,button){const div=document.createElement('div');div.className='item';const span=document.createElement('span');span.textContent=text;div.append(span);if(button)div.append(button);return div}
function btn(label,fn,danger=false){const b=document.createElement('button');b.className='btn'+(danger?' danger':'');b.textContent=label;b.onclick=fn;return b}
function renderHealth(h){if(!h){el('healthSummary').textContent='هنوز گزارشی ثبت نشده؛ بررسی کامل را اجرا کن.';el('healthList').replaceChildren();el('healthMeta').textContent='';return}const labels={ok:'سالم',warning:'نیازمند توجه',error:'خطا'};el('healthSummary').textContent=(h.overall==='ok'?'✅ همه بررسی‌ها موفق بود':h.overall==='warning'?'⚠️ برخی بخش‌ها نیازمند توجه‌اند':'❌ خطا در یک یا چند بخش')+' | '+(h.checks||[]).filter(x=>x.status==='error').length+' خطا، '+(h.checks||[]).filter(x=>x.status==='warning').length+' هشدار';el('healthList').replaceChildren();for(const c of h.checks||[]){const div=document.createElement('div');div.className='item health-check';const left=document.createElement('div');const title=document.createElement('b');title.textContent=c.label;const detail=document.createElement('div');detail.className='muted';detail.textContent=c.detail||'';const meta=document.createElement('div');meta.className='health-meta';meta.textContent='زمان پاسخ: '+Number(c.durationMs||0)+' ms';left.append(title,detail,meta);const status=document.createElement('span');status.className='health-status '+c.status;status.textContent=labels[c.status]||c.status;div.append(left,status);el('healthList').append(div)}el('healthMeta').textContent='زمان بررسی: '+new Date(h.checkedAt).toLocaleString('fa-IR')+' | مدت کل: '+Number(h.durationMs||0)+' ms'}
async function runHealth(){const b=el('runHealth');b.disabled=true;b.textContent='در حال بررسی سرویس‌ها…';try{const d=await api('ultra_health');renderHealth(d.health);notice('گزارش سلامت ULTRA به‌روز شد')}catch(e){notice(e.message)}finally{b.disabled=false;b.textContent='🩺 اجرای دوباره بررسی سلامت'}}
let scheduleData = [];
let calendarAnchorMs = Date.now();
let selectedScheduleDay = null;
function tehranDateKey(ms) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
  const get = (type) => parts.find((part) => part.type === type)?.value || "00";
  return get("year") + "-" + get("month") + "-" + get("day");
}
function jalaliParts(ms) {
  const parts = new Intl.DateTimeFormat("en-US-u-ca-persian", { timeZone: "Asia/Tehran", year: "numeric", month: "numeric", day: "numeric" }).formatToParts(new Date(ms));
  const get = (type) => Number(parts.find((part) => part.type === type)?.value || 0);
  return { year: get("year"), month: get("month"), day: get("day") };
}
function jalaliMonthStart(anchor) {
  const base = new Date(anchor);
  for (let i = 0; i <= 35; i++) {
    const candidate = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() - i, 12);
    if (jalaliParts(candidate).day === 1) return candidate;
  }
  return Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), 1, 12);
}
function shiftCalendarMonth(delta) {
  const first = jalaliMonthStart(calendarAnchorMs);
  calendarAnchorMs = first + (delta < 0 ? -12 : 40) * 86400000;
  selectedScheduleDay = null;
  renderScheduleCalendar(scheduleData);
}
function scheduleStateLabel(status) {
  if (status === "pending") return "در انتظار";
  if (status === "done") return "انجام‌شده";
  if (status === "partial") return "ناقص";
  if (status === "failed") return "ناموفق";
  if (status === "cancelled") return "لغوشده";
  if (status === "processing") return "در حال اجرا";
  return status || "نامشخص";
}
async function cancelCalendarSchedule(job) {
  if (!confirm("این زمان‌بندی لغو شود؟")) return;
  try { await api("cancel_schedule", { id: job.id }); notice("زمان‌بندی لغو شد"); await load(); }
  catch (error) { notice(error.message); }
}
function renderScheduleCalendar(rows) {
  scheduleData = rows.slice().sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0));
  const firstMs = jalaliMonthStart(calendarAnchorMs);
  const firstParts = jalaliParts(firstMs);
  const monthKey = firstParts.year + "-" + String(firstParts.month).padStart(2, "0");
  const firstWeekday = (new Date(firstMs).getUTCDay() + 1) % 7;
  let daysInMonth = 0;
  for (let offset = 0; offset < 32; offset++) {
    const parts = jalaliParts(firstMs + offset * 86400000);
    if (parts.year !== firstParts.year || parts.month !== firstParts.month) break;
    daysInMonth++;
  }
  const byDay = {};
  for (const job of scheduleData) {
    if (!job.dueAt) continue;
    const key = tehranDateKey(job.dueAt);
    if (!byDay[key]) byDay[key] = [];
    byDay[key].push(job);
  }
  el("calendarMonth").textContent = new Intl.DateTimeFormat("fa-IR-u-ca-persian", { month: "long", year: "numeric", timeZone: "Asia/Tehran" }).format(new Date(firstMs));
  const grid = el("calendarGrid");
  grid.replaceChildren();
  for (const label of ["ش", "ی", "د", "س", "چ", "پ", "ج"]) {
    const heading = document.createElement("div"); heading.className = "calendar-weekday"; heading.textContent = label; grid.append(heading);
  }
  for (let i = 0; i < firstWeekday; i++) {
    const blank = document.createElement("div"); blank.className = "calendar-cell empty"; grid.append(blank);
  }
  for (let day = 1; day <= daysInMonth; day++) {
    const ms = firstMs + (day - 1) * 86400000;
    const key = tehranDateKey(ms);
    const cell = document.createElement("button"); cell.type = "button"; cell.className = "calendar-cell";
    if (key === tehranDateKey(Date.now())) cell.classList.add("today");
    if (key === selectedScheduleDay) cell.classList.add("selected");
    const number = document.createElement("b"); number.textContent = new Intl.NumberFormat("fa-IR").format(day); cell.append(number);
    const jobs = byDay[key] || [];
    if (jobs.length) {
      const dots = document.createElement("span"); dots.className = "calendar-dots";
      for (const job of jobs.slice(0, 4)) {
        const dot = document.createElement("i");
        if (job.status === "done") dot.className = "done";
        else if (job.status === "failed" || job.status === "partial") dot.className = "failed";
        dots.append(dot);
      }
      cell.append(dots);
    }
    cell.onclick = () => { selectedScheduleDay = key; renderScheduleCalendar(scheduleData); };
    grid.append(cell);
  }
  el("calendarDayTitle").textContent = selectedScheduleDay
    ? "انتشارهای " + new Intl.DateTimeFormat("fa-IR-u-ca-persian", { dateStyle: "full", timeZone: "Asia/Tehran" }).format(new Date(selectedScheduleDay + "T12:00:00Z"))
    : "انتشارهای " + el("calendarMonth").textContent;
  const list = el("scheduleList"); list.replaceChildren();
  const visible = scheduleData.filter((job) => job.dueAt && jalaliParts(job.dueAt).year === firstParts.year && jalaliParts(job.dueAt).month === firstParts.month && (!selectedScheduleDay || tehranDateKey(job.dueAt) === selectedScheduleDay));
  if (!visible.length) {
    list.textContent = selectedScheduleDay ? "برای این روز زمان‌بندی‌ای ثبت نشده است." : "در این ماه زمان‌بندی‌ای ثبت نشده است.";
    return;
  }
  for (const job of visible) {
    const card = document.createElement("div"); card.className = "schedule-card";
    const head = document.createElement("div"); head.className = "schedule-card-head";
    const titleNode = document.createElement("b"); titleNode.textContent = (job.hour || "--") + ":" + (job.minute || "--") + " | " + (job.destinations || "");
    const state = document.createElement("span"); state.className = "schedule-state"; state.textContent = scheduleStateLabel(job.status);
    head.append(titleNode, state);
    const meta = document.createElement("div"); meta.className = "meta"; meta.textContent = (job.label || "زمان‌بندی") + " · " + job.id;
    card.append(head, meta);
    if (job.status === "pending") {
      const actions = document.createElement("div"); actions.className = "schedule-actions";
      actions.append(btn("ویرایش زمان", () => openScheduleEditor(job)), btn("لغو انتشار", () => cancelCalendarSchedule(job), true));
      card.append(actions);
    }
    list.append(card);
  }
}
function openScheduleEditor(job) {
  const box = el("scheduleEditor"); box.hidden = false; box.replaceChildren();
  const heading = document.createElement("b"); heading.textContent = "ویرایش زمان انتشار";
  const dateLabel = document.createElement("label"); dateLabel.textContent = "تاریخ (انتخاب‌گر گوشی؛ میلادی)";
  const date = document.createElement("input"); date.type = "date"; date.value = tehranDateKey(job.dueAt || Date.now());
  const timeLabel = document.createElement("label"); timeLabel.textContent = "ساعت تهران";
  const time = document.createElement("input"); time.type = "time"; time.value = (job.hour || "00") + ":" + (job.minute || "00");
  const actions = document.createElement("div"); actions.className = "row";
  actions.append(btn("ذخیره زمان جدید", async () => {
    if (!date.value || !time.value) { notice("تاریخ و ساعت را کامل کن"); return; }
    const [hour, minute] = time.value.split(":");
    try { await api("update_schedule", { id: job.id, day: date.value, hour, minute }); box.hidden = true; notice("زمان انتشار به‌روزرسانی شد"); await load(); }
    catch (error) { notice(error.message); }
  }), btn("بستن", () => { box.hidden = true; }, true));
  box.append(heading, dateLabel, date, timeLabel, time, actions);
}
async function load(){if(busy)return;busy=true;try{const d=await api('overview');renderHealth(d.health);el('welcome').innerHTML='';const auth=document.createElement('span');auth.className='auth-ok';auth.textContent='✓ هویت مدیر تأیید شد';const who=document.createElement('span');who.className='muted';who.textContent=(d.user.first_name||'مدیر')+' | شناسه: '+d.user.id;el('welcome').append(auth,who);el('channelsCount').textContent=d.channels.length;el('schedulesCount').textContent=d.schedules.filter(x=>x.status==='pending').length;el('incidentsCount').textContent=d.incidents.length;el('events7dCount').textContent=Number(d.analytics?.eventsLast7Days||0);el('panelPublishes7dCount').textContent=Number(d.analytics?.panelPublishesLast7Days||0);el('state').textContent='متصل';el('channelsList').replaceChildren();for(const c of d.channels){const b=btn('انتخاب',()=>{el('channelIndex').value=String(c.index);el('channelValue').value=c.channel});el('channelsList').append(item('لینکدونی '+c.index+' — '+c.channel,b))}if(!d.channels.length)el('channelsList').textContent='هنوز مقصدی تنظیم نشده است.';renderScheduleCalendar(d.schedules||[]);el('usersList').textContent=d.users.length?d.users.join('، '):'کاربر مجازی ثبت نشده است.';el('incidentList').replaceChildren();for(const x of d.incidents.slice(-15).reverse())el('incidentList').append(item(new Date(x.at).toLocaleString('fa-IR')+' — '+(x.category||'خطا')+' — '+(x.error||'')));if(!d.incidents.length)el('incidentList').textContent='گزارش خطایی ثبت نشده است.';el('eventList').replaceChildren();for(const x of (d.events||[]).slice(0,25)){const wrap=document.createElement('div');wrap.className='report-event';const time=document.createElement('time');time.textContent=x.at?new Date(x.at).toLocaleString('fa-IR'):'زمان نامشخص';const body=document.createElement('div');body.textContent=x.text||x.type||'رویداد ULTRA';wrap.append(time,body);el('eventList').append(wrap)}if(!(d.events||[]).length)el('eventList').textContent='هنوز رویدادی ثبت نشده است.';el('heartbeat').textContent='آخرین اجرای Cron: '+(d.heartbeat||'ثبت نشده')}catch(e){el('state').textContent='خطا';el('welcome').innerHTML='';const auth=document.createElement('span');auth.className='auth-bad';auth.textContent='✕ '+(e.message||'تأیید هویت یا ارتباط ناموفق بود');el('welcome').append(auth);for(const id of ['channelsList','scheduleList','usersList','incidentList','eventList']){if(el(id)&&el(id).textContent.includes('در حال دریافت'))el(id).textContent='دریافت اطلاعات ناموفق بود؛ اتصال تلگرام و دسترسی مدیر را بررسی کن.'}notice(e.message)}finally{busy=false}}
async function run(action,extra){try{await api(action,extra);notice('عملیات با موفقیت انجام شد');await load()}catch(e){notice(e.message)}}
el('publishText').onclick=()=>{const text=el('postText').value.trim();if(!text){notice('متن پست را وارد کن');return}if(confirm('این متن همین حالا در لینکدونی انتخاب‌شده منتشر شود؟'))run('publish_text',{index:Number(el('publishIndex').value),text})};
el('saveChannel').onclick=()=>run('set_channel',{index:Number(el('channelIndex').value),channel:el('channelValue').value.trim()});
el('clearChannel').onclick=()=>{if(confirm('مقصد انتخاب‌شده حذف شود؟'))run('clear_channel',{index:Number(el('channelIndex').value)})};
el('allowUser').onclick=()=>run('allow_user',{userId:el('userId').value.trim()});
el('denyUser').onclick=()=>{if(confirm('دسترسی این کاربر لغو شود؟'))run('deny_user',{userId:el('userId').value.trim()})};
el('prevMonth').onclick=()=>shiftCalendarMonth(-1);el('nextMonth').onclick=()=>shiftCalendarMonth(1);el('runHealth').onclick=runHealth;el('refresh').onclick=load;load();
</script></body></html>`;
