import { test } from "node:test";
import assert from "node:assert/strict";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { costOf } from "../src/tracing.ts";

const usage = (u: Partial<BetaMessage["usage"]>) => ({ input_tokens: 0, output_tokens: 0, ...u }) as BetaMessage["usage"];
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test("cost uses each model's own cache-read price", () => {
  // 1M cached tokens: $0.20 on Opus 5.5 (not 10% of $4), $0.20 on Sonnet 5.5, $0.01 on Haiku 5.5.
  close(costOf("claude-opus-5-5", usage({ cache_read_input_tokens: 1_000_000 })), 0.2);
  close(costOf("claude-sonnet-5-5", usage({ cache_read_input_tokens: 1_000_000 })), 0.2);
  close(costOf("claude-haiku-5-5", usage({ cache_read_input_tokens: 1_000_000 })), 0.01);
});

test("cost counts web searches on top of tokens", () => {
  const u = usage({ input_tokens: 1000, output_tokens: 100, server_tool_use: { web_search_requests: 3, web_fetch_requests: 0 } } as Partial<BetaMessage["usage"]>);
  close(costOf("claude-haiku-5-5", u), (1000 * 0.1 + 100 * 0.5) / 1e6 + 0.03);
});
