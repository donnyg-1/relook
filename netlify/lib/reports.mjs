import { getStore } from "@netlify/blobs";

// How long a shared report and its photos are kept. If you change this, also
// change keepDays at the top of assess/index.html, which is what homeowners read.
export const KEEP_DAYS = 90;

export const reportStore = () => getStore({ name: "reports", consistency: "strong" });

// A report's expiry day is the first part of its id, so checking it needs no lookup.
const DAY = 86400000;
export const newExpiry = () => Math.floor(Date.now() / DAY) + KEEP_DAYS;
export const expiryOf = id => new Date(parseInt(id.split("-")[0], 36) * DAY);
export const isExpired = id => !(expiryOf(id) > new Date());

export const deleteReport = async (store, id) => {
  const { blobs } = await store.list({ prefix: `${id}/` });
  await Promise.all(blobs.map(b => store.delete(b.key)));
};
