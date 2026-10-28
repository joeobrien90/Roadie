// Lightweight tracing: every request records each model call, tool call,
// guardrail decision and validation step with timing, tokens and cost.
// Stored in SQLite and shown on the Traces tab. In a real deployment these
// spans would go to OpenTelemetry; the shape is the same.

import { randomUUID } from "node:crypto";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { DB } from "./db.ts";
import { PRICING, WEB_SEARCH_USD } from "./config.ts";
import type { CreateParams, LLM } from "./llm.ts";
import { recordSpend } from "./budget.ts";

export type SpanType = "llm" | "tool" | "guard" | "retrieval" | "planner" | "validator";

export interface Span {
  type: SpanType;
  name: string;
  start_ms: number;
  duration_ms: number;
  detail?: unknown;
  model?: string;
  input_tokens?: number;
  output_tokens?: number;
  cost_usd?: number;
  error?: string;
}

export function costOf(model: string, usage: BetaMessage["usage"]): number {
  const price = PRICING[model];
  if (!price) return 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const input = usage.input_tokens * price.input + cacheRead * price.cacheRead + cacheWrite * price.input * 1.25;
  const searches = usage.server_tool_use?.web_search_requests ?? 0;
  return (input + usage.output_tokens * price.output) / 1_000_000 + searches * WEB_SEARCH_USD;
}

export class Trace {
  readonly id = randomUUID();
  readonly startedAt = new Date().toISOString();
  readonly spans: Span[] = [];
  private t0 = performance.now();
  readonly sessionId: string | null;
  readonly userMessage: string;
  /** Called as each step starts, so the UI can say what's happening right now. */
  onStep?: (type: SpanType, name: string) => void;

  constructor(sessionId: string | null, userMessage: string) {
    this.sessionId = sessionId;
    this.userMessage = userMessage;
  }

  async span<T>(type: SpanType, name: string, fn: () => Promise<T> | T, detail?: (result: T) => unknown): Promise<T> {
    this.onStep?.(type, name);
    const start = performance.now();
    try {
      const result = await fn();
      this.spans.push({ type, name, start_ms: start - this.t0, duration_ms: performance.now() - start, detail: detail?.(result) });
      return result;
    } catch (err) {
      this.spans.push({ type, name, start_ms: start - this.t0, duration_ms: performance.now() - start, error: String(err) });
      throw err;
    }
  }

  note(type: SpanType, name: string, detail: unknown) {
    this.spans.push({ type, name, start_ms: performance.now() - this.t0, duration_ms: 0, detail });
  }

  /** Calls the model and records tokens, cost and stop reason. */
  async llm(llm: LLM, name: string, params: CreateParams): Promise<BetaMessage> {
    this.onStep?.("llm", name);
    const start = performance.now();
    try {
      const message = await llm.create(params);
      const cost = costOf(params.model, message.usage);
      recordSpend(cost);
      this.spans.push({
        type: "llm",
        name,
        start_ms: start - this.t0,
        duration_ms: performance.now() - start,
        model: message.model,
        input_tokens: message.usage.input_tokens + (message.usage.cache_read_input_tokens ?? 0),
        output_tokens: message.usage.output_tokens,
        cost_usd: cost,
        detail: {
          stop_reason: message.stop_reason,
          cache_read_input_tokens: message.usage.cache_read_input_tokens ?? 0,
          tool_calls: message.content.filter((b) => b.type === "tool_use").map((b) => (b.type === "tool_use" ? b.name : "")),
          // Server-side tools (web search) run inside the API call; count them too.
          server_tool_calls: message.content.filter((b) => b.type === "server_tool_use").length,
        },
      });
      return message;
    } catch (err) {
      this.spans.push({ type: "llm", name, start_ms: start - this.t0, duration_ms: performance.now() - start, model: params.model, error: String(err) });
      throw err;
    }
  }

  totals() {
    const llmSpans = this.spans.filter((s) => s.type === "llm");
    return {
      total_ms: Math.round(performance.now() - this.t0),
      cost_usd: llmSpans.reduce((sum, s) => sum + (s.cost_usd ?? 0), 0),
      input_tokens: llmSpans.reduce((sum, s) => sum + (s.input_tokens ?? 0), 0),
      output_tokens: llmSpans.reduce((sum, s) => sum + (s.output_tokens ?? 0), 0),
      llm_calls: llmSpans.length,
      tool_calls: this.spans.filter((s) => s.type === "tool").length,
    };
  }

  save(db: DB, finalText: string) {
    const totals = this.totals();
    db.prepare(
      "INSERT INTO traces (id, session_id, started_at, user_message, final_text, total_ms, total_cost, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(this.id, this.sessionId, this.startedAt, this.userMessage, finalText, totals.total_ms, totals.cost_usd, JSON.stringify({ totals, spans: this.spans }));
  }
}

export function listTraces(db: DB, limit = 50) {
  return db
    .prepare("SELECT id, session_id, started_at, user_message, total_ms, total_cost FROM traces ORDER BY started_at DESC LIMIT ?")
    .all(limit);
}

export function getTrace(db: DB, id: string) {
  const row = db.prepare("SELECT * FROM traces WHERE id = ?").get(id);
  if (!row) return undefined;
  return { ...row, body: JSON.parse(String(row.body)) };
}
