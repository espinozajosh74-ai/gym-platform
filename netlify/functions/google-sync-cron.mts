import { syncTrainer, gstore } from "./_lib/googleCal.mts";
import type { Config } from "@netlify/functions";

// Hourly safety net: keeps every connected trainer's Google Calendar in step with
// our gym, so changes made anywhere (admin, recurring top-ups, cancels) show up in
// Google even if the trainer never opens the portal.
export default async () => {
  const store = gstore();
  const { blobs } = await store.list();
  for (const b of blobs) {
    try {
      await syncTrainer(b.key);
    } catch {
      // one trainer failing must not stop the rest
    }
  }
};

export const config: Config = { schedule: "0 * * * *" };
