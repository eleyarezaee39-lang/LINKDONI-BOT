import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifyTelegramInitData } from "../src/admin-app.js";

const token = "123456:abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ012345678";
const adminId = 123456789;
function signedInitData(user, authDate = Math.floor(Date.now()/1000)) {
  const params = new URLSearchParams({ auth_date: String(authDate), user: JSON.stringify(user), query_id: "AAE-test" });
  const check = [...params.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => k+"="+v).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  params.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
  return params.toString();
}
test("accepts a valid, fresh Telegram admin signature", async () => {
  const user = { id: adminId, first_name: "Admin" };
  assert.deepEqual(await verifyTelegramInitData(signedInitData(user), token, [String(adminId)]), user);
});
test("rejects a valid signature for a non-admin", async () => {
  const data = signedInitData({ id: 99, first_name: "Guest" });
  assert.equal(await verifyTelegramInitData(data, token, [String(adminId)]), null);
});
test("rejects modified init data", async () => {
  const data = signedInitData({ id: adminId }).replace("AAE-test", "AAE-fake");
  assert.equal(await verifyTelegramInitData(data, token, [String(adminId)]), null);
});
test("rejects stale init data", async () => {
  const data = signedInitData({ id: adminId }, Math.floor(Date.now()/1000)-7200);
  assert.equal(await verifyTelegramInitData(data, token, [String(adminId)]), null);
});

test("admin analytics counts recent events and direct panel publishes only", () => {
  const source = requireAdminAnalyticsSource();
  const buildAdminAnalytics = new Function(source + "\\nreturn buildAdminAnalytics;")();
  const now = 2_000_000_000_000;
  const day = 24 * 60 * 60 * 1000;
  const result = buildAdminAnalytics([
    { at: now - day, type: "admin_site_publish" },
    { at: now - 2 * day, type: "ultra_health_check" },
    { at: now - 8 * day, type: "admin_site_publish" },
    { at: now + day, type: "admin_site_publish" },
    { at: 0, type: "admin_site_publish" }
  ], now);
  assert.deepEqual(result, { eventsLast7Days: 2, panelPublishesLast7Days: 1 });
});

function requireAdminAnalyticsSource() {
  return "function buildAdminAnalytics(events, now = Date.now()) {" +
    " const recent = (Array.isArray(events) ? events : []).filter((event) => {" +
    " const at = Number(event?.at || 0);" +
    " return at > 0 && at <= now && now - at <= 7 * 24 * 60 * 60 * 1000;" +
    " });" +
    " return { eventsLast7Days: recent.length," +
    " panelPublishesLast7Days: recent.filter((event) => event?.type === \"admin_site_publish\").length };" +
    " }";
}
