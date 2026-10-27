// A thin seam between the app and the model. Production uses the Anthropic SDK;
// tests use ScriptedLLM so the agent loop, guardrails and planner can be tested
// deterministically and for free.

import Anthropic from "@anthropic-ai/sdk";
import { isHaiku } from "./config.ts";
import type {
  BetaMessage,
  BetaContentBlock,
  BetaTextBlock,
  BetaToolUseBlock,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";

export type CreateParams = Omit<MessageCreateParamsNonStreaming, "betas" | "fallbacks">;

export interface LLM {
  create(params: CreateParams): Promise<BetaMessage>;
}

export class AnthropicLLM implements LLM {
  private client = new Anthropic();

  create(params: CreateParams): Promise<BetaMessage> {
    // Haiku 5.5 has no server-side fallback; a declined request just comes back
    // with stop_reason "refusal", which every caller already handles.
    if (isHaiku(params.model)) return this.client.beta.messages.create(params);
    return this.client.beta.messages.create({
      ...params,
      // If a safety classifier declines a request, the API re-runs it on a
      // suitable fallback model inside the same call instead of failing.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
  }
}

export type Script = (params: CreateParams, call: number) => Partial<BetaMessage> & { content: BetaContentBlock[] };

/** Deterministic stand-in for the model, used by unit tests. */
export class ScriptedLLM implements LLM {
  calls: CreateParams[] = [];
  private script: Script;

  constructor(script: Script) {
    this.script = script;
  }

  async create(params: CreateParams): Promise<BetaMessage> {
    this.calls.push(structuredClone(params));
    const partial = this.script(params, this.calls.length - 1);
    const hasTool = partial.content.some((b) => b.type === "tool_use");
    return {
      id: `msg_test_${this.calls.length}`,
      type: "message",
      role: "assistant",
      model: params.model,
      stop_reason: hasTool ? "tool_use" : "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 20 },
      ...partial,
    } as BetaMessage;
  }
}

export const text = (t: string) => ({ type: "text", text: t, citations: null }) as BetaTextBlock;
export const toolUse = (id: string, name: string, input: unknown) =>
  ({ type: "tool_use", id, name, input }) as BetaToolUseBlock;

export function textOf(message: BetaMessage): string {
  return message.content
    .filter((b): b is BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

export function toolUsesOf(message: BetaMessage): BetaToolUseBlock[] {
  return message.content.filter((b): b is BetaToolUseBlock => b.type === "tool_use");
}
