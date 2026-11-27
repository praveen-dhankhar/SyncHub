// node --experimental-strip-types --test lib/api.test.mjs   (npm test)
import test from "node:test";
import assert from "node:assert/strict";
import { apiRequest } from "./api.ts";

const json = (status, body = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Fake backend: protected routes 401 until /auth/refresh succeeds. */
function mockBackend({ refreshStatus = 200 } = {}) {
  const calls = [];
  let refreshed = false;
  globalThis.fetch = async (url, init = {}) => {
    calls.push(`${init.method ?? "GET"} ${url}`);
    if (url.endsWith("/auth/refresh")) {
      await new Promise((resolve) => setTimeout(resolve, 10)); // let parallel 401s pile up
      refreshed = refreshStatus === 200;
      return json(refreshStatus, { message: "Token revoked" });
    }
    if (url.endsWith("/auth/login")) return json(401, { message: "Invalid credentials" });
    return refreshed ? json(200, { ok: url }) : json(401, { message: "Token expired" });
  };
  return calls;
}

test("expired access token: refreshes once, retries, succeeds", async () => {
  const calls = mockBackend();
  assert.deepEqual(await apiRequest("/auth/me", undefined, "GET"), { ok: "/api/auth/me" });
  assert.deepEqual(calls, ["GET /api/auth/me", "POST /api/auth/refresh", "GET /api/auth/me"]);
});

test("parallel 401s share one refresh (the server rotates the refresh token)", async () => {
  const calls = mockBackend();
  await Promise.all([apiRequest("/auth/me", undefined, "GET"), apiRequest("/auth/ws-token", undefined, "GET")]);
  assert.equal(calls.filter((call) => call.endsWith("/auth/refresh")).length, 1);
});

test("failed refresh surfaces the original 401", async () => {
  const calls = mockBackend({ refreshStatus: 403 });
  await assert.rejects(apiRequest("/auth/me", undefined, "GET"), /Token expired/);
  assert.deepEqual(calls, ["GET /api/auth/me", "POST /api/auth/refresh"]);
});

test("bad credentials on login never trigger a refresh", async () => {
  const calls = mockBackend();
  await assert.rejects(apiRequest("/auth/login", { email: "a@b.c", password: "x" }), /Invalid credentials/);
  assert.deepEqual(calls, ["POST /api/auth/login"]);
});
