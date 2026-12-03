// Shared password login for /admin and /api/*.
//
// Needs a KV namespace bound to the Pages project as ADMIN_KV. Keys:
//   password        - PBKDF2 hash of the admin password. Written the first time someone
//                     logs in; after that it never changes (delete the key in the
//                     Cloudflare dashboard to reset it).
//   session:<token> - one per signed-in browser, expires after SESSION_DAYS.
//   fail:<ip>       - failed login count, for a simple lockout.

export const COOKIE = "goat_admin";
export const SESSION_DAYS = 30;
const ITERATIONS = 100000; // Workers' PBKDF2 limit
export const MAX_FAILS = 10;
export const LOCK_SECONDS = 15 * 60;

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const unhex = (s) => new Uint8Array(s.match(/../g).map((h) => parseInt(h, 16)));

export function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

async function pbkdf2(password, salt) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ITERATIONS }, key, 256);
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return JSON.stringify({ salt: hex(salt), hash: hex(await pbkdf2(password, salt)), iterations: ITERATIONS });
}

export async function checkPassword(password, stored) {
  const { salt, hash } = JSON.parse(stored);
  const got = new Uint8Array(await pbkdf2(password, unhex(salt)));
  const want = unhex(hash);
  let diff = got.length ^ want.length;
  for (let i = 0; i < want.length; i++) diff |= got[i] ^ want[i];
  return diff === 0;
}

export function readCookie(request) {
  const m = (request.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`));
  return m ? m[1] : null;
}

export async function isSignedIn(request, env) {
  const token = readCookie(request);
  return !!(token && env.ADMIN_KV && (await env.ADMIN_KV.get(`session:${token}`)));
}

export async function newSession(env) {
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.ADMIN_KV.put(`session:${token}`, "1", { expirationTtl: SESSION_DAYS * 86400 });
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}`;
}

export const clearCookie = `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
