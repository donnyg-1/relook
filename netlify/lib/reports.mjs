import { getStore } from "@netlify/blobs";

// How long a shared report and its photos are kept. If you change this, also
// change keepDays at the top of assess/index.html, which is what homeowners read.
export const KEEP_DAYS = 90;
// Once Relook adds finished work to a report, it is kept this long from the latest change.
// Homeowners read "one year" in assess/index.html.
export const KEEP_DONE_DAYS = 365;

export const reportStore = () => getStore({ name: "reports", consistency: "strong" });

// A report's expiry day is the first part of its id, so checking it needs no lookup.
const DAY = 86400000;
export const newExpiry = () => Math.floor(Date.now() / DAY) + KEEP_DAYS;
export const expiryOf = id => new Date(parseInt(id.split("-")[0], 36) * DAY);
const isExpired = id => !(expiryOf(id) > new Date());

// Finished work moves the expiry later. That date is saved next to the report.
const keptUntil = async (store, id) => { const k = await store.get(`${id}/kept`, { type: "json" }); return k ? new Date(k.until) : null; };
export const keepLonger = (store, id) => store.setJSON(`${id}/kept`, { until: new Date(Date.now() + KEEP_DONE_DAYS * DAY).toISOString() });
export const hasWork = async (store, id) => Boolean(await keptUntil(store, id));
export const expires = async (store, id) => { const k = await keptUntil(store, id), e = expiryOf(id); return k > e ? k : e; };
export const isGone = async (store, id) => isExpired(id) && !((await keptUntil(store, id)) > new Date());

export const deleteReport = async (store, id) => {
  const { blobs } = await store.list({ prefix: `${id}/` });
  await Promise.all(blobs.map(b => store.delete(b.key)));
};
