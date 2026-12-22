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
