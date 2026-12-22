import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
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

test("admin analytics counts recent events and direct panel publishes only", async () => {
  const indexSource = await readFile(new URL("../src/index.js", import.meta.url), "utf8");
  const start = indexSource.indexOf("function buildAdminAnalytics(");
  const end = indexSource.indexOf("\n\nasync function notifyAdmins", start);
  assert.ok(start >= 0 && end > start, "admin analytics helper must remain in the Worker source");
  const helper = indexSource.slice(start, end);
  const buildAdminAnalytics = new Function(helper + "\nreturn buildAdminAnalytics;")();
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


test("GPT-OSS is selected as the primary Workers AI model", async () => {
  const indexSource = await readFile(new URL("../src/index.js", import.meta.url), "utf8");
  const start = indexSource.indexOf("async function runAIWithFallback(");
  const end = indexSource.indexOf("\n\nasync function notifyAdmins", start);
  assert.ok(start >= 0 && end > start, "AI fallback helper must remain in the Worker source");
  const helper = indexSource.slice(start, end);
  const runAIWithFallback = new Function(helper + "\nreturn runAIWithFallback;")();
  const calls = [];
  const result = await runAIWithFallback({
    AI: { run: async (model) => { calls.push(model); return { response: "primary response" }; } }
  }, { messages: [{ role: "user", content: "test" }] });
  assert.equal(result.response, "primary response");
  assert.equal(result.model, "@cf/openai/gpt-oss-120b");
  assert.deepEqual(calls, ["@cf/openai/gpt-oss-120b"]);
});

test("Llama fallback is used when GPT-OSS fails", async () => {
  const indexSource = await readFile(new URL("../src/index.js", import.meta.url), "utf8");
  const start = indexSource.indexOf("async function runAIWithFallback(");
  const end = indexSource.indexOf("\n\nasync function notifyAdmins", start);
  assert.ok(start >= 0 && end > start, "AI fallback helper must remain in the Worker source");
  const helper = indexSource.slice(start, end);
  const runAIWithFallback = new Function(helper + "\nreturn runAIWithFallback;")();
  const calls = [];
  const result = await runAIWithFallback({
    AI: { run: async (model) => {
      calls.push(model);
      if (model === "@cf/openai/gpt-oss-120b") throw new Error("temporarily unavailable");
      return { response: "fallback response" };
    } }
  }, { messages: [{ role: "user", content: "test" }] });
  assert.equal(result.response, "fallback response");
  assert.equal(result.model, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
  assert.deepEqual(calls, [
    "@cf/openai/gpt-oss-120b",
    "@cf/meta/llama-3.3-70b-instruct-fp8-fast"
  ]);
});
