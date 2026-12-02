import { runDunning } from "./_lib/dunning.mts";
import type { Config } from "@netlify/functions";

// Every 6 hours: retry failed session charges on the dunning schedule, send
// reminders, and place/release billing holds. Safe to run repeatedly.
export default async () => {
  const r = await runDunning();
  return new Response(JSON.stringify(r), { status: 200, headers: { "content-type": "application/json" } });
};
export const config: Config = { schedule: "0 */6 * * *" };
