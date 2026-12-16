// Cloudflare Pages Function: the goat cam picture, served from our own domain.
//
//   GET  /camera/latest.jpg  - newest published picture
//   GET  /camera/meta.json   - { "taken": "<ISO time>" } of that picture
//   POST /camera/upload      - the Pi sends a new picture (body: JPEG bytes,
//                              header X-Taken: ISO time, header X-Cam-Key: upload key)
//
// The Pi only uploads pictures that passed its person check, so this never sees anything else.
// Storage: D1 database "goat-cam" bound as CAM_DB, one row in table `frame` (id = 1).
// Auth: env var CAM_UPLOAD_KEY_SHA256 holds the SHA-256 (hex) of the key in /etc/goat-cam-upload.key
// on the Pi; the key itself is never stored on Cloudflare.

const MAX_BYTES = 1.5 * 1024 * 1024; // D1 rows are limited to 2 MB
const TAKEN_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z)$/;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

function reply(status, body, headers = {}) {
  return new Response(body, {
    status,
    headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-cache", ...headers },
  });
}

async function keyOk(request, env) {
  const key = request.headers.get("X-Cam-Key") || "";
  const want = (env.CAM_UPLOAD_KEY_SHA256 || "").toLowerCase();
  if (!key || want.length !== 64) return false;
  const got = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}

export async function onRequestGet({ params, env }) {
  if (params.file === "meta.json") {
    const row = await env.CAM_DB.prepare("SELECT taken FROM frame WHERE id = 1").first();
    if (!row) return reply(404, "No picture yet");
    return reply(200, JSON.stringify({ taken: row.taken }), { "Content-Type": "application/json" });
  }
  if (params.file === "latest.jpg") {
    const row = await env.CAM_DB.prepare("SELECT jpg FROM frame WHERE id = 1").first();
    if (!row) return reply(404, "No picture yet");
    return reply(200, new Uint8Array(row.jpg), { "Content-Type": "image/jpeg" });
  }
  return reply(404, "Not found");
}

export async function onRequestPost({ params, request, env }) {
  if (params.file !== "upload") return reply(404, "Not found");
  if (!(await keyOk(request, env))) return reply(403, "Forbidden");

  const taken = request.headers.get("X-Taken") || "";
  if (!TAKEN_PATTERN.test(taken)) return reply(400, "Bad X-Taken");
  const jpg = new Uint8Array(await request.arrayBuffer());
  if (jpg.length < 1000 || jpg.length > MAX_BYTES) return reply(400, "Bad size");
  if (jpg[0] !== 0xff || jpg[1] !== 0xd8) return reply(400, "Not a JPEG");

  await env.CAM_DB.prepare(
    "INSERT INTO frame (id, taken, jpg, uploaded) VALUES (1, ?1, ?2, ?3) " +
      "ON CONFLICT(id) DO UPDATE SET taken = excluded.taken, jpg = excluded.jpg, uploaded = excluded.uploaded"
  )
    .bind(taken, jpg, new Date().toISOString())
    .run();
  return reply(200, "ok");
}
