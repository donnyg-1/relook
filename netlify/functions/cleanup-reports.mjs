// Runs once a day and deletes reports that are past their expiry date.
import { deleteReport, isExpired, reportStore } from "../lib/reports.mjs";

export default async () => {
  const store = reportStore();
  const { blobs } = await store.list();
  const expired = [...new Set(blobs.map(b => b.key.split("/")[0]))].filter(isExpired);
  for (const id of expired) await deleteReport(store, id);
  console.log(`Deleted ${expired.length} expired reports`);
};

export const config = { schedule: "@daily" };
