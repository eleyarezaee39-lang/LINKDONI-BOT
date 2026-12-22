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
:root{color-scheme:dark;--bg:#090909;--panel:#151515;--line:#29231a;--gold:#d8ad55;--muted:#9a958b}*{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse at 80% -10%,#392b1338,transparent 45%),var(--bg);color:#f7f2e8;font-family:Tahoma,Arial,sans-serif;min-height:100vh;padding:20px 16px calc(30px + env(safe-area-inset-bottom))}.wrap{max-width:720px;margin:auto}.brand{display:flex;align-items:center;gap:12px;margin:12px 0 26px}.logo{width:48px;height:48px;border:1px solid #80612d;border-radius:15px;display:grid;place-items:center;color:var(--gold);font-weight:900;font-size:20px;box-shadow:0 0 24px #d8ad5520}.brand b{letter-spacing:1.5px;font-size:17px}.brand small{display:block;color:var(--muted);margin-top:5px}.hero{border:1px solid var(--line);border-radius:22px;padding:22px;background:linear-gradient(135deg,#1c1913,#101010 65%);margin-bottom:16px}.eyebrow{color:var(--gold);font-size:11px;letter-spacing:2px}.hero h1{font-size:23px;margin:12px 0 8px}.hero p{color:var(--muted);font-size:13px;line-height:1.9;margin:0}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:11px}.card{background:var(--panel);border:1px solid var(--line);border-radius:17px;padding:17px;min-height:105px}.card span{font-size:12px;color:var(--muted)}.card strong{display:block;font-size:26px;color:var(--gold);margin-top:12px}.section{margin:24px 0 12px;font-size:14px}.status{padding:16px;background:#111;border:1px solid var(--line);border-radius:15px;color:var(--muted);font-size:12px;line-height:1.9}.status b{color:#d8ad55}.error{color:#f3a49b}.refresh{margin-top:15px;width:100%;border:1px solid #705528;background:#211a0e;color:var(--gold);padding:14px;border-radius:13px;font-weight:bold;font-size:14px}
</style></head><body><main class="wrap"><header class="brand"><div class="logo">X</div><div><b>LINKDONI X</b><small>ADMIN CONTROL CENTER</small></div></header><section class="hero"><div class="eyebrow">SECURE TELEGRAM MINI APP</div><h1>پنل مدیریت لینکدونی</h1><p id="welcome">در حال بررسی هویت مدیر و دریافت وضعیت ربات…</p></section><div class="grid"><div class="card"><span>لینکدونی‌های فعال</span><strong id="channels">—</strong></div><div class="card"><span>زمان‌بندی‌های در انتظار</span><strong id="schedules">—</strong></div><div class="card"><span>گزارش‌های ULTRA</span><strong id="incidents">—</strong></div><div class="card"><span>وضعیت پنل</span><strong id="state" style="font-size:17px">—</strong></div></div><h2 class="section">وضعیت سیستم</h2><div class="status" id="details">اتصال امن در حال بررسی است…</div><button class="refresh" id="refresh">↻ به‌روزرسانی وضعیت</button></main>
<script>
const tg=window.Telegram?.WebApp;tg?.ready();tg?.expand();
const el=id=>document.getElementById(id);
async function load(){el('details').textContent='در حال دریافت اطلاعات امن از ربات…';try{const r=await fetch('/api/admin/overview',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({initData:tg?.initData||''})});const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.error||'احراز هویت ناموفق بود');el('welcome').textContent='خوش آمدی '+(d.user.first_name||'مدیر')+'؛ این پنل فقط برای مدیران مجاز است.';el('channels').textContent=d.channels;el('schedules').textContent=d.schedules;el('incidents').textContent=d.incidents;el('state').textContent='متصل';el('details').innerHTML='<b>اتصال ربات:</b> برقرار<br><b>دسترسی:</b> مدیر تأییدشده<br><b>آخرین ضربان Cron:</b> '+(d.heartbeat||'هنوز ثبت نشده');}catch(e){el('state').textContent='خطا';el('details').innerHTML='<span class="error"></span>';el('details').textContent=e.message;el('welcome').textContent='دسترسی امن به پنل برقرار نشد.';}}
el('refresh').addEventListener('click',load);load();
</script></body></html>`;
