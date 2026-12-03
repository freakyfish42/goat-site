// GET  /api/login  -> { signedIn, passwordSet }
// POST /api/login  { password } -> signs in. If no password exists yet, the one
//                  given here becomes the permanent admin password.
// DELETE /api/login -> signs out.

import {
  json, isSignedIn, hashPassword, checkPassword, newSession, readCookie, clearCookie,
  MAX_FAILS, LOCK_SECONDS,
} from "../_auth.js";

const MIN_LENGTH = 8;

export async function onRequestGet({ request, env }) {
  if (!env.ADMIN_KV) return json(500, { error: "Server is missing the ADMIN_KV binding." });
  return json(200, {
    signedIn: await isSignedIn(request, env),
    passwordSet: !!(await env.ADMIN_KV.get("password")),
  });
}

export async function onRequestPost({ request, env }) {
  if (!env.ADMIN_KV) return json(500, { error: "Server is missing the ADMIN_KV binding." });

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const failKey = `fail:${ip}`;
  const fails = parseInt((await env.ADMIN_KV.get(failKey)) || "0", 10);
  if (fails >= MAX_FAILS) return json(429, { error: "Too many wrong passwords. Try again in 15 minutes." });

  let password;
  try {
    ({ password } = await request.json());
  } catch {
    return json(400, { error: "Body must be JSON." });
  }
  if (typeof password !== "string" || !password) return json(400, { error: "Enter a password." });

  const stored = await env.ADMIN_KV.get("password");
  if (!stored) {
    if (password.length < MIN_LENGTH) {
      return json(400, { error: `Choose a password of at least ${MIN_LENGTH} characters.` });
    }
    await env.ADMIN_KV.put("password", await hashPassword(password));
  } else if (!(await checkPassword(password, stored))) {
    await env.ADMIN_KV.put(failKey, String(fails + 1), { expirationTtl: LOCK_SECONDS });
    return json(401, { error: "Wrong password." });
  }

  return json(200, { ok: true, created: !stored }, { "Set-Cookie": await newSession(env) });
}

export async function onRequestDelete({ request, env }) {
  const token = readCookie(request);
  if (token && env.ADMIN_KV) await env.ADMIN_KV.delete(`session:${token}`);
  return json(200, { ok: true }, { "Set-Cookie": clearCookie });
}
