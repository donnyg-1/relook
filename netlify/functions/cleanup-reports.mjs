// Runs once a day and deletes reports that are past their expiry date.
import { deleteReport, isGone, reportStore } from "../lib/reports.mjs";

export default async () => {
  const store = reportStore();
  const { blobs } = await store.list();
  let n = 0;
  for (const id of new Set(blobs.map(b => b.key.split("/")[0]))) if (await isGone(store, id)) { await deleteReport(store, id); n++; }
  console.log(`Deleted ${n} expired reports`);
};

export const config = { schedule: "@daily" };
