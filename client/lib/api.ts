// ─── API Client ──────────────────────────────────────────
// All API requests go through the Next.js rewrite proxy at /api/*
// which forwards to the Render backend. This makes cookies first-party
// (same domain as the frontend), avoiding third-party cookie blocking.
//
// In production:  /api/auth/me → sync-hub-olive.vercel.app/api/auth/me → <render>/auth/me
// In local dev:   /api/auth/me → localhost:3000/api/auth/me → localhost:5001/auth/me

const API_BASE = "/api";

// A 401 from these means bad input or no session at all, not an expired access token.
const NO_REFRESH = new Set([
  "/auth/login",
  "/auth/register",
  "/auth/refresh",
  "/auth/logout",
  "/auth/otp/request",
  "/auth/otp/verify",
]);

let refreshing: Promise<boolean> | null = null;

/**
 * The access token lives 15 minutes; the refresh token 7 days. On a 401 we
 * rotate once and retry. Concurrent 401s share one refresh: the server
 * deletes the old refresh token on rotation, so a second parallel refresh
 * would be rejected as revoked and log the user out.
 */
function refreshSession(): Promise<boolean> {
  refreshing ??= fetch(`${API_BASE}/auth/refresh`, { method: "POST", credentials: "include" })
    .then((res) => res.ok, () => false)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

function send(endpoint: string, data: unknown, method: "POST" | "GET") {
  return fetch(`${API_BASE}${endpoint}`, {
    method,
    headers: {
      "Content-Type": "application/json",
    },
    credentials: "include", // cookies are now first-party, but keep this for safety
    body: method === "GET" ? undefined : JSON.stringify(data),
  });
}

export async function apiRequest(
  endpoint: string,
  data?: unknown,
  method: "POST" | "GET" = "POST"
) {
  let res = await send(endpoint, data, method);

  if (res.status === 401 && !NO_REFRESH.has(endpoint) && (await refreshSession())) {
    res = await send(endpoint, data, method);
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || "Request failed");
  }

  return res.json();
}
