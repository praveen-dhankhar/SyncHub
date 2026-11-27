import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import type { Response } from "express";
import { generateAccessToken, generateRefreshToken } from "../jwt.js";
import { clearAuthCookies, setAuthCookies } from "../cookies.js";

process.env.ACCESS_TOKEN_SECRET = "test-access-secret";
process.env.REFRESH_TOKEN_SECRET = "test-refresh-secret";

// Two sign-ins in the same second (register then login, double submit, OTP)
// used to mint byte-identical JWTs; the unique tokenHash insert then failed
// and login answered 409 "Email or username is already in use".
test("tokens minted for the same user in the same second are unique", () => {
  const first = generateRefreshToken("user-1");
  const second = generateRefreshToken("user-1");
  assert.notEqual(first, second);
  assert.notEqual(generateAccessToken("user-1"), generateAccessToken("user-1"));
  assert.equal((jwt.verify(first, "test-refresh-secret") as { userId: string }).userId, "user-1");
});

function fakeResponse(secure: boolean) {
  const set: Record<string, Record<string, unknown>> = {};
  const cleared: Record<string, Record<string, unknown>> = {};
  const res = {
    req: { secure },
    cookie: (name: string, _value: string, options: Record<string, unknown>) => { set[name] = options; },
    clearCookie: (name: string, options: Record<string, unknown>) => { cleared[name] = options; },
  };
  return { res: res as unknown as Response, set, cleared };
}

// Secure used to be inferred from CLIENT_URL being https, so plain-http dev
// (Safari on localhost, any LAN IP) silently dropped both cookies.
test("auth cookies are Secure exactly when the request arrived over HTTPS", () => {
  for (const secure of [false, true]) {
    const { res, set, cleared } = fakeResponse(secure);
    setAuthCookies(res, "access", "refresh");
    clearAuthCookies(res);
    for (const name of ["accessToken", "refreshToken"]) {
      assert.equal(set[name].secure, secure, `${name} secure when https=${secure}`);
      assert.equal(set[name].httpOnly, true);
      assert.equal(set[name].sameSite, "lax");
      assert.equal(cleared[name].secure, secure, `${name} cleared with matching attributes`);
      assert.equal(cleared[name].path, "/");
    }
  }
});
