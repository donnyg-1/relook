// Shared self-check reports and their photos, used by assess/index.html.
//
//   POST   /api/reports                    create a report, or update one (send its id and key)
//   GET    /api/reports/:id                read a report (anyone who has the link)
//   DELETE /api/reports/:id                delete it with its photos (key)
//   PUT    /api/reports/:id/photos/:photo  add a JPEG (key)
//   GET    /api/reports/:id/photos/:photo  view a photo (anyone who has the link)
//
// The id is long and random, and is the only thing needed to read a report. The key
// stays on the homeowner's phone and is needed to change or delete it.
// Contact details are never stored here. They only go to Netlify Forms.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { deleteReport, expiryOf, isExpired, newExpiry, reportStore } from "../lib/reports.mjs";

const MAX_REPORT = 20_000, MAX_PHOTO = 2_000_000, MAX_PHOTOS = 24;
const ID = /^[0-9a-z]{3}-[\w-]{22}$/;
const NAME = /^[A-Za-z0-9_-]{1,30}$/;

const reply = (status, body) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" } });
const hash = s => createHash("sha256").update(String(s)).digest();
const keyMatches = (key, meta) => timingSafeEqual(hash(key), Buffer.from(meta.keyHash, "hex"));
const text = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
const entries = v => (v && typeof v === "object" ? Object.entries(v) : []).filter(([k]) => NAME.test(k)).slice(0, 30);

// Keep only the fields we expect, in the shape we expect.
const clean = b => ({
  home: { street: text(b.home?.street, 120), city: text(b.home?.city, 60), zip: text(b.home?.zip, 10), insurer: text(b.home?.insurer, 60), happened: text(b.home?.happened, 60) },
  zone: ["in", "out", "error", "notfound"].includes(b.zone) ? b.zone : null,
  answers: Object.fromEntries(entries(b.answers).map(([p, a]) => [p, Object.fromEntries(entries(a).filter(([, v]) => v === "yes" || v === "no"))])),
  extras: Array.isArray(b.extras) ? b.extras.filter(x => typeof x === "string" && NAME.test(x)).slice(0, 20) : null,
  none: Array.isArray(b.none) ? b.none.filter(x => typeof x === "string" && NAME.test(x)).slice(0, 20) : [],
  info: Object.fromEntries(entries(b.info).filter(([, v]) => Number.isFinite(v?.at) && Math.abs(v.at) < 8e15 && ["ok", "far", "none", "unchecked"].includes(v.loc)).map(([k, v]) => [k, { at: v.at, loc: v.loc }])),
  prices: Object.fromEntries(entries(b.prices).filter(([, v]) => Array.isArray(v) && v.length === 2 && v.every(n => Number.isInteger(n) && n >= 0 && n < 1e6))),
  photos: [...new Set(Array.isArray(b.photos) ? b.photos : [])].filter(p => typeof p === "string" && NAME.test(p)).slice(0, MAX_PHOTOS)
});

const saveReport = async (req, store) => {
  if (!(req.headers.get("content-type") || "").startsWith("application/json")) return reply(415, { error: "Expected JSON" });
  const raw = await req.text();
  if (raw.length > MAX_REPORT) return reply(413, { error: "Too large" });
  let b; try { b = JSON.parse(raw); } catch { b = null; }
  if (!b || typeof b !== "object") return reply(400, { error: "Bad JSON" });
  const data = clean(b);
  if (!data.home.street || !data.home.city) return reply(400, { error: "Address missing" });

  let id = b.id, key = b.key, created = new Date().toISOString();
  const old = typeof id === "string" && ID.test(id) && !isExpired(id) ? await store.get(`${id}/meta`, { type: "json" }) : null;
  if (old) {
    if (!keyMatches(key, old)) return reply(403, { error: "Wrong key" });
    created = old.created;
    // Anything the homeowner has since chosen not to share is removed.
    const { blobs } = await store.list({ prefix: `${id}/photos/` });
    await Promise.all(blobs.filter(x => !data.photos.includes(x.key.split("/")[2])).map(x => store.delete(x.key)));
  } else {
    id = newExpiry().toString(36) + "-" + randomBytes(16).toString("base64url");
    key = randomBytes(24).toString("base64url");
  }
  await store.setJSON(`${id}/meta`, { ...data, created, keyHash: hash(key).toString("hex") });
  return reply(old ? 200 : 201, { id, key, expires: expiryOf(id).toISOString() });
};

export default async (req, context) => {
  const store = reportStore(), { id, photo } = context.params;
  if (!id) return req.method === "POST" ? saveReport(req, store) : reply(405, { error: "Not allowed" });

  const missing = () => reply(404, { error: "Report not found" });
  if (!ID.test(id) || isExpired(id) || (photo && !NAME.test(photo))) return missing();

  if (photo && req.method === "GET") {
    const data = await store.get(`${id}/photos/${photo}`, { type: "arrayBuffer" });
    return data ? new Response(data, { headers: { "Content-Type": "image/jpeg", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex", "Cache-Control": "private, no-store" } }) : missing();
  }

  const meta = await store.get(`${id}/meta`, { type: "json" });
  if (!meta) return missing();
  if (!photo && req.method === "GET") {
    const { blobs } = await store.list({ prefix: `${id}/photos/` });
    const { keyHash, photos, ...rest } = meta;
    return reply(200, { ...rest, expires: expiryOf(id).toISOString(), expected: photos.length, photos: blobs.map(x => x.key.split("/")[2]) });
  }

  if (!["PUT", "DELETE"].includes(req.method) || (req.method === "PUT") !== Boolean(photo)) return reply(405, { error: "Not allowed" });
  if (!keyMatches(req.headers.get("x-report-key"), meta)) return reply(403, { error: "Wrong key" });
  if (req.method === "DELETE") { await deleteReport(store, id); return reply(200, { deleted: true }); }

  if (!meta.photos.includes(photo)) return reply(400, { error: "Unexpected photo" });
  if (Number(req.headers.get("content-length")) > MAX_PHOTO) return reply(413, { error: "Too large" });
  const data = await req.arrayBuffer(), b = new Uint8Array(data);
  if (b.length > MAX_PHOTO) return reply(413, { error: "Too large" });
  if (b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return reply(415, { error: "Expected a JPEG" });
  await store.set(`${id}/photos/${photo}`, data);
  return reply(200, { saved: true });
};

export const config = {
  path: ["/api/reports", "/api/reports/:id", "/api/reports/:id/photos/:photo"],
  rateLimit: { windowLimit: 100, windowSize: 60, aggregateBy: ["ip", "domain"] }
};
