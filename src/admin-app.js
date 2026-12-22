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
  const secret = await hmac(enc.encode(botToken), enc.encode("WebAppData"));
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
:root{color-scheme:dark;--bg:#090909;--panel:#151515;--line:#302719;--gold:#d8ad55;--muted:#aaa397}*{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse at 80% -10%,#392b1338,transparent 45%),var(--bg);color:#f7f2e8;font-family:Tahoma,Arial,sans-serif;padding:16px 13px 35px}.wrap{max-width:760px;margin:auto}.brand{display:flex;align-items:center;gap:12px;margin:10px 0 22px}.logo{width:46px;height:46px;border:1px solid #80612d;border-radius:14px;display:grid;place-items:center;color:var(--gold);font-weight:900;font-size:20px}.brand small{display:block;color:var(--muted);margin-top:5px}.hero,.card,.section{background:var(--panel);border:1px solid var(--line);border-radius:17px;padding:17px;margin-bottom:12px}.hero{background:linear-gradient(135deg,#211b11,#111)}.eyebrow{color:var(--gold);font-size:10px;letter-spacing:2px}.hero h1{font-size:21px;margin:10px 0}.muted{color:var(--muted);font-size:12px;line-height:1.8}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.stat{background:#111;border:1px solid var(--line);border-radius:14px;padding:14px}.stat span{font-size:11px;color:var(--muted)}.stat strong{display:block;font-size:24px;color:var(--gold);margin-top:8px}.section h2{font-size:15px;margin:0 0 13px}.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0}.row input,.row select{min-width:0;flex:1;background:#090909;color:#fff;border:1px solid #4b3a20;border-radius:10px;padding:12px;font:inherit;font-size:13px}.btn{border:1px solid #80612d;background:#211a0e;color:var(--gold);padding:11px 13px;border-radius:10px;font-weight:bold;font-size:12px}.btn.danger{border-color:#71352e;color:#ffaaa0;background:#25110f}.btn:disabled{opacity:.45}.item{border-top:1px solid #302719;padding:11px 0;font-size:12px;line-height:1.8}.item:first-child{border:0}.pill{color:var(--gold)}#notice{position:sticky;top:5px;background:#211a0e;border:1px solid #80612d;border-radius:10px;padding:10px;margin-bottom:10px;font-size:12px;display:none}.small{font-size:11px;color:var(--muted)}
</style></head><body><main class="wrap"><header class="brand"><div class="logo">X</div><div><b>LINKDONI X</b><small>ADMIN CONTROL CENTER</small></div></header><div id="notice"></div><section class="hero"><div class="eyebrow">SECURE TELEGRAM MINI APP</div><h1>پنل عملیاتی مدیریت</h1><p class="muted" id="welcome">در حال بررسی هویت مدیر…</p></section>
<div class="grid"><div class="stat"><span>لینکدونی‌های فعال</span><strong id="channelsCount">—</strong></div><div class="stat"><span>زمان‌بندی‌های در انتظار</span><strong id="schedulesCount">—</strong></div><div class="stat"><span>گزارش‌های ULTRA</span><strong id="incidentsCount">—</strong></div><div class="stat"><span>وضعیت پنل</span><strong id="state" style="font-size:17px">—</strong></div></div>
<section class="section"><h2>📡 مدیریت لینکدونی‌ها</h2><div class="muted">شناسه ۱ تا ۵؛ آیدی عمومی مثل @ChannelName یا شناسه عددی کانال.</div><div id="channelsList" class="item">در حال دریافت…</div><div class="row"><select id="channelIndex"><option value="1">لینکدونی ۱</option><option value="2">لینکدونی ۲</option><option value="3">لینکدونی ۳</option><option value="4">لینکدونی ۴</option><option value="5">لینکدونی ۵</option></select><input id="channelValue" placeholder="@ChannelUsername"></div><div class="row"><button class="btn" id="saveChannel">ذخیره مقصد</button><button class="btn danger" id="clearChannel">حذف مقصد انتخابی</button></div></section>
<section class="section"><h2>📤 انتشار مستقیم متن</h2><div class="muted">این بخش متن را با ۵ هشتگ سئوی تولیدشده توسط هوش مصنوعی مستقیماً در مقصد انتخابی منتشر می‌کند. برای عکس و ویدئو فعلاً از مسیر انتشار داخل ربات استفاده کن.</div><textarea id="postText" placeholder="متن پست را بنویس…" style="width:100%;min-height:125px;background:#090909;color:#fff;border:1px solid #4b3a20;border-radius:12px;padding:12px;font:inherit;margin:10px 0"></textarea><div class="row"><select id="publishIndex"><option value="1">لینکدونی ۱</option><option value="2">لینکدونی ۲</option><option value="3">لینکدونی ۳</option><option value="4">لینکدونی ۴</option><option value="5">لینکدونی ۵</option></select><button class="btn" id="publishText">انتشار همین حالا</button></div></section>
<section class="section"><h2>🕒 زمان‌بندی‌ها</h2><div class="muted">زمان‌بندی‌های موجود و امکان لغو مواردی که هنوز در انتظار انتشار هستند.</div><div id="scheduleList" class="item">در حال دریافت…</div></section>
<section class="section"><h2>👥 دسترسی کاربران</h2><div class="muted">شناسه عددی تلگرام کاربر؛ این بخش همان فهرست مجاز ربات را تغییر می‌دهد.</div><div class="row"><input id="userId" inputmode="numeric" placeholder="شناسه عددی کاربر"><button class="btn" id="allowUser">اجازه دسترسی</button><button class="btn danger" id="denyUser">لغو دسترسی</button></div><div id="usersList" class="item"></div></section>
<section class="section"><h2>🛡 گزارش‌های ULTRA</h2><div id="incidentList" class="item">در حال دریافت…</div><div class="small" id="heartbeat"></div></section>
<button class="btn" id="refresh" style="width:100%;padding:14px">↻ به‌روزرسانی اطلاعات</button></main>
<script>
const tg=window.Telegram?.WebApp;tg?.ready();tg?.expand();const el=id=>document.getElementById(id);let busy=false;
function notice(s){el('notice').textContent=s;el('notice').style.display='block';setTimeout(()=>el('notice').style.display='none',3500)}
async function api(action,extra={}){const r=await fetch('/api/admin/action',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({initData:tg?.initData||'',action,...extra})});const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.error||'درخواست ناموفق بود');return d}
function item(text,button){const div=document.createElement('div');div.className='item';const span=document.createElement('span');span.textContent=text;div.append(span);if(button)div.append(button);return div}
function btn(label,fn,danger=false){const b=document.createElement('button');b.className='btn'+(danger?' danger':'');b.textContent=label;b.onclick=fn;return b}
async function load(){if(busy)return;busy=true;try{const d=await api('overview');el('welcome').textContent='خوش آمدی '+(d.user.first_name||'مدیر')+'؛ دسترسی مدیر تأیید شد.';el('channelsCount').textContent=d.channels.length;el('schedulesCount').textContent=d.schedules.filter(x=>x.status==='pending').length;el('incidentsCount').textContent=d.incidents.length;el('state').textContent='متصل';el('channelsList').replaceChildren();for(const c of d.channels){const b=btn('انتخاب',()=>{el('channelIndex').value=String(c.index);el('channelValue').value=c.channel});el('channelsList').append(item('لینکدونی '+c.index+' — '+c.channel,b))}if(!d.channels.length)el('channelsList').textContent='هنوز مقصدی تنظیم نشده است.';el('scheduleList').replaceChildren();for(const j of d.schedules){const line=(j.label||'زمان‌بندی')+' | '+(j.hour||'--')+':'+(j.minute||'--')+' | '+j.status+' | '+(j.destinations||'');const b=j.status==='pending'?btn('لغو زمان‌بندی',async()=>{if(!confirm('این زمان‌بندی لغو شود؟'))return;try{await api('cancel_schedule',{id:j.id});notice('زمان‌بندی لغو شد');await load()}catch(e){notice(e.message)}},true):null;el('scheduleList').append(item(line,b))}if(!d.schedules.length)el('scheduleList').textContent='زمان‌بندی‌ای ثبت نشده است.';el('usersList').textContent=d.users.length?d.users.join('، '):'کاربر مجازی ثبت نشده است.';el('incidentList').replaceChildren();for(const x of d.incidents.slice(-10).reverse())el('incidentList').append(item(new Date(x.at).toLocaleString('fa-IR')+' — '+(x.category||'خطا')+' — '+(x.error||'')));if(!d.incidents.length)el('incidentList').textContent='گزارش خطایی ثبت نشده است.';el('heartbeat').textContent='آخرین اجرای Cron: '+(d.heartbeat||'ثبت نشده')}catch(e){el('state').textContent='خطا';el('welcome').textContent='احراز هویت یا ارتباط با ربات ناموفق بود.';notice(e.message)}finally{busy=false}}
async function run(action,extra){try{await api(action,extra);notice('عملیات با موفقیت انجام شد');await load()}catch(e){notice(e.message)}}
el('publishText').onclick=()=>{const text=el('postText').value.trim();if(!text){notice('متن پست را وارد کن');return}if(confirm('این متن همین حالا در لینکدونی انتخاب‌شده منتشر شود؟'))run('publish_text',{index:Number(el('publishIndex').value),text})};
el('saveChannel').onclick=()=>run('set_channel',{index:Number(el('channelIndex').value),channel:el('channelValue').value.trim()});
el('clearChannel').onclick=()=>{if(confirm('مقصد انتخاب‌شده حذف شود؟'))run('clear_channel',{index:Number(el('channelIndex').value)})};
el('allowUser').onclick=()=>run('allow_user',{userId:el('userId').value.trim()});
el('denyUser').onclick=()=>{if(confirm('دسترسی این کاربر لغو شود؟'))run('deny_user',{userId:el('userId').value.trim()})};
el('refresh').onclick=load;load();
</script></body></html>`;
