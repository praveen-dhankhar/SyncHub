import { Response, CookieOptions } from "express";

const ACCESS_MAX_AGE = 15 * 60 * 1000;          // 15 minutes
const REFRESH_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 days

/**
 * Cookie options for auth tokens.
 *
 * With the Next.js rewrite proxy, all API calls go through the same Vercel
 * domain as the frontend. This makes cookies **first-party**, so we can use
 * `sameSite: "lax"` (more secure than "none") and don't need special
 * cross-domain cookie config.
 *
 * - `secure`            — set when the request actually arrived over HTTPS
 *                         (`req.secure`, honouring X-Forwarded-Proto via
 *                         `trust proxy`). Inferring it from config marked
 *                         cookies Secure on plain-http dev, where Safari and
 *                         LAN-IP access silently dropped them.
 * - `sameSite: "lax"`   — first-party cookies, blocks CSRF from cross-site POSTs
 * - `path: "/"`         — cookies available on all routes
 * - NO explicit `domain` — scoped to the Vercel domain automatically
 */
function cookieOptions(res: Response, maxAge?: number): CookieOptions {
  return {
    httpOnly: true,
    secure: res.req.secure,
    sameSite: "lax",
    path: "/",
    ...(maxAge !== undefined ? { maxAge } : {}),
  };
}

export const setAuthCookies = (
  res: Response,
  accessToken: string,
  refreshToken: string
) => {
  res.cookie("accessToken", accessToken, cookieOptions(res, ACCESS_MAX_AGE));
  res.cookie("refreshToken", refreshToken, cookieOptions(res, REFRESH_MAX_AGE));
};

/** clearCookie needs the same path/secure/sameSite the cookies were set with. */
export const clearAuthCookies = (res: Response) => {
  res.clearCookie("accessToken", cookieOptions(res));
  res.clearCookie("refreshToken", cookieOptions(res));
};
