// Shared self-check reports and their photos, used by assess/index.html.
//
//   POST   /api/reports                    create a report, or update one (send its id and key)
//   GET    /api/reports/:id                read a report (anyone who has the link)
//   DELETE /api/reports/:id                delete it with its photos (key)
//   PUT    /api/reports/:id/photos/:photo  add a JPEG (key)
//   GET    /api/reports/:id/photos/:photo  view a photo (anyone who has the link)
//   PUT    /api/reports/:id/work/:area     save finished work: photos, note, completed or not (passcode)
//   PUT    /api/reports/:id/after/:photo   add an "after" JPEG (passcode). DELETE removes it
//   GET    /api/reports/:id/after/:photo   view an "after" photo (anyone who has the link)
//
// The passcode is Relook's own, shared by the crew. Set it in Netlify as the
// environment variable RELOOK_PASSCODE (12 characters or more), then redeploy.
//
// The id is long and random, and is the only thing needed to read a report. The key
// stays on the homeowner's phone and is needed to change or delete it.
// Contact details are never stored here. They only go to Netlify Forms.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { deleteReport, expires, expiryOf, hasWork, isGone, keepLonger, newExpiry, reportStore } from "../lib/reports.mjs";

const MAX_REPORT = 20_000, MAX_PHOTO = 2_000_000, MAX_PHOTOS = 24;
const ID = /^[0-9a-z]{3}-[\w-]{22}$/;
const NAME = /^[A-Za-z0-9_-]{1,30}$/;

const reply = (status, body) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" } });
const hash = s => createHash("sha256").update(String(s)).digest();
const keyMatches = (key, meta) => timingSafeEqual(hash(key), Buffer.from(meta.keyHash, "hex"));
const passcode = () => (process.env.RELOOK_PASSCODE || "").trim();
// null when the passcode is right, otherwise the refusal to send back
const refusePasscode = req => {
  if (passcode().length < 12) return reply(503, { error: "Passcode not set up" });
  let given; try { given = decodeURIComponent(req.headers.get("x-relook-passcode") || ""); } catch { given = ""; }
  return timingSafeEqual(hash(given.trim()), hash(passcode())) ? null : reply(403, { error: "Wrong passcode" });
};
const text = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
const entries = v => (v && typeof v === "object" ? Object.entries(v) : []).filter(([k]) => NAME.test(k)).slice(0, 30);

// Keep only the fields we expect, in the shape we expect.
const clean = b => ({
  home: { street: text(b.home?.street, 120), city: text(b.home?.city, 60), zip: text(b.home?.zip, 10), insurer: text(b.home?.insurer, 60), happened: text(b.home?.happened, 60), ends: /^\d{4}-\d\d-\d\d$/.test(b.home?.ends) ? b.home.ends : "" },
  pin: b.pin && Number.isFinite(b.pin.lat) && Number.isFinite(b.pin.lng) && Math.abs(b.pin.lat) <= 90 && Math.abs(b.pin.lng) <= 180 ? { lat: b.pin.lat, lng: b.pin.lng, moved: Number.isInteger(b.pin.moved) && b.pin.moved > 0 && b.pin.moved < 1e7 ? b.pin.moved : 0 } : null,
  zone: ["in", "out", "error", "notfound"].includes(b.zone) ? b.zone : null,
  answers: Object.fromEntries(entries(b.answers).map(([p, a]) => [p, Object.fromEntries(entries(a).filter(([, v]) => v === "yes" || v === "no"))])),
  extras: Array.isArray(b.extras) ? b.extras.filter(x => typeof x === "string" && NAME.test(x)).slice(0, 20) : null,
  none: Array.isArray(b.none) ? b.none.filter(x => typeof x === "string" && NAME.test(x)).slice(0, 20) : [],
  info: photoInfo(b.info),
  prices: Object.fromEntries(entries(b.prices).filter(([, v]) => Array.isArray(v) && v.length === 2 && v.every(n => Number.isInteger(n) && n >= 0 && n < 1e6))),
  photos: [...new Set(Array.isArray(b.photos) ? b.photos : [])].filter(p => typeof p === "string" && NAME.test(p)).slice(0, MAX_PHOTOS)
});

const LOCS = ["ok", "far", "none", "unchecked"];
const photoInfo = v => Object.fromEntries(entries(v).filter(([, x]) => Number.isFinite(x?.at) && Math.abs(x.at) < 8e15 && LOCS.includes(x.loc)).map(([k, x]) => [k, { at: x.at, loc: x.loc }]));
const readJPEG = async req => {
  if (Number(req.headers.get("content-length")) > MAX_PHOTO) return { refuse: reply(413, { error: "Too large" }) };
  const data = await req.arrayBuffer(), b = new Uint8Array(data);
  if (b.length > MAX_PHOTO) return { refuse: reply(413, { error: "Too large" }) };
  return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? { data } : { refuse: reply(415, { error: "Expected a JPEG" }) };
};

// Finished work, one record for each area so two crew phones don't overwrite each other's areas.
const readWork = async (store, id) => {
  const { blobs } = await store.list({ prefix: `${id}/work/` });
  return Object.fromEntries(await Promise.all(blobs.map(async x => [x.key.split("/")[2], await store.get(x.key, { type: "json" })])));
};
const saveWork = async (req, store, id, area) => {
  const raw = await req.text(); if (raw.length > MAX_REPORT) return reply(413, { error: "Too large" });
  let b; try { b = JSON.parse(raw); } catch { b = null; }
  if (!b || typeof b !== "object") return reply(400, { error: "Bad JSON" });
  const { blobs } = await store.list({ prefix: `${id}/after/` }), stored = blobs.map(x => x.key.split("/")[2]);
  const photos = Object.fromEntries(Object.entries(photoInfo(b.photos)).filter(([k]) => k.startsWith(area + "-") && stored.includes(k)));
  if (b.done && !Object.keys(photos).length) return reply(400, { error: "Add an after photo first" });
  const old = await store.get(`${id}/work/${area}`, { type: "json" });
  const item = { done: b.done === true, note: text(b.note, 300), photos, doneAt: b.done === true ? (old?.done && old.doneAt) || new Date().toISOString() : null };
  await store.setJSON(`${id}/work/${area}`, item);
  await keepLonger(store, id);
  return reply(200, item);
};

const saveReport = async (req, store) => {
  if (!(req.headers.get("content-type") || "").startsWith("application/json")) return reply(415, { error: "Expected JSON" });
  const raw = await req.text();
  if (raw.length > MAX_REPORT) return reply(413, { error: "Too large" });
  let b; try { b = JSON.parse(raw); } catch { b = null; }
  if (!b || typeof b !== "object") return reply(400, { error: "Bad JSON" });
  const data = clean(b);
  if (!data.home.street || !data.home.city) return reply(400, { error: "Address missing" });

  let id = b.id, key = b.key, created = new Date().toISOString();
  const old = typeof id === "string" && ID.test(id) && !(await isGone(store, id)) ? await store.get(`${id}/meta`, { type: "json" }) : null;
  if (old) {
    if (!keyMatches(key, old)) return reply(403, { error: "Wrong key" });
    // Finished work was matched to these photos, so they can't change any more. The page makes a new report instead.
    if (await hasWork(store, id)) return reply(409, { error: "Work already added" });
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
  const store = reportStore(), { id, photo, after, area } = context.params;
  if (!id) return req.method === "POST" ? saveReport(req, store) : reply(405, { error: "Not allowed" });

  const missing = () => reply(404, { error: "Report not found" });
  if (!ID.test(id) || [photo, after, area].some(n => n && !NAME.test(n)) || await isGone(store, id)) return missing();

  if ((photo || after) && req.method === "GET") {
    const data = await store.get(photo ? `${id}/photos/${photo}` : `${id}/after/${after}`, { type: "arrayBuffer" });
    return data ? new Response(data, { headers: { "Content-Type": "image/jpeg", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex", "Cache-Control": "private, no-store" } }) : missing();
  }

  const meta = await store.get(`${id}/meta`, { type: "json" });
  if (!meta) return missing();

  if (after || area) {
    if (req.method !== "PUT" && !(after && req.method === "DELETE")) return reply(405, { error: "Not allowed" });
    const refused = refusePasscode(req); if (refused) return refused;
    if (area) return saveWork(req, store, id, area);
    if (req.method === "DELETE") { await store.delete(`${id}/after/${after}`); return reply(200, { deleted: true }); }
    const { data, refuse } = await readJPEG(req); if (refuse) return refuse;
    const { blobs } = await store.list({ prefix: `${id}/after/` });
    if (blobs.length >= MAX_PHOTOS && !blobs.some(x => x.key.endsWith("/" + after))) return reply(400, { error: "Too many photos" });
    await store.set(`${id}/after/${after}`, data);
    return reply(200, { saved: true });
  }

  if (!photo && req.method === "GET") {
    // Sent by a signed-in Relook phone, which also gets work that isn't marked completed yet
    const team = req.headers.has("x-relook-passcode"), refused = team && refusePasscode(req); if (refused) return refused;
    const work = Object.fromEntries(Object.entries(await readWork(store, id)).filter(([, w]) => w && (team || w.done)));
    const { blobs } = await store.list({ prefix: `${id}/photos/` });
    const { keyHash, photos, ...rest } = meta;
    return reply(200, { ...rest, team, work, expires: (await expires(store, id)).toISOString(), expected: photos.length, photos: blobs.map(x => x.key.split("/")[2]) });
  }

  if (!["PUT", "DELETE"].includes(req.method) || (req.method === "PUT") !== Boolean(photo)) return reply(405, { error: "Not allowed" });
  if (!keyMatches(req.headers.get("x-report-key"), meta)) return reply(403, { error: "Wrong key" });
  if (req.method === "DELETE") { await deleteReport(store, id); return reply(200, { deleted: true }); }

  if (!meta.photos.includes(photo)) return reply(400, { error: "Unexpected photo" });
  if (await hasWork(store, id) && await store.getMetadata(`${id}/photos/${photo}`)) return reply(409, { error: "Work already added" });
  const { data, refuse } = await readJPEG(req); if (refuse) return refuse;
  await store.set(`${id}/photos/${photo}`, data);
  return reply(200, { saved: true });
};

export const config = {
  path: ["/api/reports", "/api/reports/:id", "/api/reports/:id/photos/:photo", "/api/reports/:id/after/:after", "/api/reports/:id/work/:area"],
  rateLimit: { windowLimit: 100, windowSize: 60, aggregateBy: ["ip", "domain"] }
};
