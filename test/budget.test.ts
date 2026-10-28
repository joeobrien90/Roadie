import { test } from "node:test";
import assert from "node:assert/strict";
import { overBudget, recordSpend, spentToday } from "../src/budget.ts";

const at = (iso: string) => new Date(iso);

test("chat pauses once the day's spend reaches the cap, and comes back the next UTC day", () => {
  recordSpend(1.5, at("2026-10-28T09:00:00Z"));
  assert.equal(overBudget(2, at("2026-10-28T09:05:00Z")), null);
  recordSpend(0.6, at("2026-10-28T10:00:00Z"));
  assert.match(overBudget(2, at("2026-10-28T10:01:00Z")) ?? "", /\$2\.00\) is used up/);
  assert.equal(spentToday(at("2026-10-29T00:01:00Z")), 0);
  assert.equal(overBudget(2, at("2026-10-29T00:01:00Z")), null);
});

test("no cap set means never over", () => {
  recordSpend(1000, at("2026-10-30T12:00:00Z"));
  assert.equal(overBudget(null, at("2026-10-30T12:00:00Z")), null);
});
