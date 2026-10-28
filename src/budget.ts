// A daily cap on model spend for the live demo (DAILY_BUDGET_USD). Every model
// call adds its cost here as it returns (Trace.llm), whatever site or route it
// came from. The count lives in memory, so a restart starts the day over; the
// hard ceiling is the spend limit on the Anthropic workspace the key belongs to.

let day = "";
let spent = 0;

const utcDay = (now: Date) => now.toISOString().slice(0, 10);

export function recordSpend(usd: number, now = new Date()) {
  if (utcDay(now) !== day) {
    day = utcDay(now);
    spent = 0;
  }
  spent += usd;
}

export function spentToday(now = new Date()): number {
  return utcDay(now) === day ? spent : 0;
}

/** Null while there's budget left today (UTC), otherwise what to tell the visitor. A request already running can finish past the cap. */
export function overBudget(dailyUsd: number | null, now = new Date()): string | null {
  if (!dailyUsd || spentToday(now) < dailyUsd) return null;
  return `Today's AI budget for this demo ($${dailyUsd.toFixed(2)}) is used up, so chat and web lookups are off until midnight UTC. The songbook, gigs, jam mode and the drummer still work.`;
}
