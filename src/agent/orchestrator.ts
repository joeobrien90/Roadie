// The orchestrator: one agent with a small set of tools, run in a manual loop
// so every step can be traced, validated and guarded.
//
//   user message
//     -> input guardrail (free, deterministic)
//     -> agent loop: model <-> tools (one tool, plan_setlist, runs its own sub-agent)
//     -> output guardrail (lyrics)
//     -> reply + UI cards + trace id

import type { BetaMessage, BetaMessageParam, BetaToolResultBlockParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { DB } from "../db.ts";
import type { LLM } from "../llm.ts";
import { textOf, toolUsesOf } from "../llm.ts";
import { Trace } from "../tracing.ts";
import { config, type RetrieverName } from "../config.ts";
import { FLAGGED_INPUT_NOTE, screenInput } from "../guardrails/input.ts";
import { checkOutput, llmLyricsClassifier } from "../guardrails/output.ts";
import { systemPrompt } from "./prompts.ts";
import { readProfile } from "../site.ts";
import { TOOL_SCHEMAS, runTool, type Card, type SongRef, type ToolContext } from "./tools.ts";

export interface Session {
  id: string;
  /** Full API history, append-only (thinking blocks included). */
  messages: BetaMessageParam[];
  drafts: ToolContext["drafts"];
}

export function newSession(id: string): Session {
  return { id, messages: [], drafts: new Map() };
}

export interface AgentResult {
  reply: string;
  cards: Card[];
  trace_id: string;
  guard: { input: ReturnType<typeof screenInput>; output: { redactions: number; checked_runs: number } };
  stop: "end_turn" | "refusal" | "max_iterations" | "max_tokens" | "blocked";
  tools_called: string[];
}

export interface AgentOptions {
  db: DB;
  llm: LLM;
  session: Session;
  retriever?: RetrieverName;
  today?: string;
  /** Hears each step as it starts (model call, tool, validator...), for live progress in the UI. */
  onStep?: Trace["onStep"];
}

export async function runAgent(opts: AgentOptions, userMessage: string): Promise<AgentResult> {
  const { db, llm, session } = opts;
  const trace = new Trace(session.id, userMessage);
  trace.onStep = opts.onStep;
  const cards: Card[] = [];
  const toolsCalled: string[] = [];
  const allowedLyrics: string[] = [];
  const songs: SongRef[] = [];
  const finish = (reply: string, stop: AgentResult["stop"], screen: AgentResult["guard"]["input"], output = { redactions: 0, checked_runs: 0 }): AgentResult => {
    trace.save(db, reply);
    // Shortcuts to lyrics, chords and drums for the songs this answer was about, first so they sit under the reply.
    if (songs.length) cards.unshift({ type: "songs", songs: songs.slice(0, 4) });
    return { reply, cards, trace_id: trace.id, guard: { input: screen, output }, stop, tools_called: toolsCalled };
  };

  const screen = screenInput(userMessage);
  trace.note("guard", "input screen", screen);
  if (!screen.allowed) return finish(`I can't take that message: ${screen.reasons.join("; ")}.`, "blocked", screen);

  const ctx: ToolContext = { db, llm, trace, retriever: opts.retriever ?? config.retriever, cards, allowedLyrics, drafts: session.drafts, songs };
  const system = systemPrompt(readProfile(db));
  const messages = session.messages;
  messages.push({ role: "user", content: userMessage });
  // Operator-authority note, appended rather than edited into the system prompt so
  // the cached prefix stays intact.
  if (screen.flagged) messages.push({ role: "system", content: FLAGGED_INPUT_NOTE });

  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  let response: BetaMessage | undefined;
  let stop: AgentResult["stop"] = "max_iterations";

  for (let i = 0; i < config.agentMaxIterations; i++) {
    response = await trace.llm(llm, `agent turn ${i + 1}`, {
      model: config.models.agent,
      max_tokens: 16000,
      output_config: { effort: "medium" },
      // Stable prompt first with a cache breakpoint; the date goes after it so it
      // doesn't invalidate the cached tools + system prefix.
      system: [
        { type: "text", text: system, cache_control: { type: "ephemeral" } },
        { type: "text", text: `Today is ${today}.` },
      ],
      tools: TOOL_SCHEMAS,
      messages,
    });

    if (response.stop_reason === "refusal") {
      stop = "refusal";
      break;
    }
    messages.push({ role: "assistant", content: response.content });

    const toolUses = toolUsesOf(response);
    if (response.stop_reason === "max_tokens") {
      stop = "max_tokens";
      break;
    }
    if (!toolUses.length) {
      stop = "end_turn";
      break;
    }

    const results: BetaToolResultBlockParam[] = [];
    for (const use of toolUses) {
      toolsCalled.push(use.name);
      const { content, is_error } = await runTool(use.name, use.input, ctx);
      results.push({ type: "tool_result", tool_use_id: use.id, content, is_error });
    }
    // All results for one assistant turn go back in a single user message.
    messages.push({ role: "user", content: results });
  }

  let reply: string;
  if (stop === "refusal") {
    reply = "I can't help with that one. Ask me about the band's songs, setlists, shows or practice.";
    // Keep the history well-formed for the next turn (a system note must be
    // followed by an assistant turn).
    messages.push({ role: "assistant", content: reply });
  } else if (stop === "max_iterations") {
    reply = (response && textOf(response)) || "That took more steps than I'm allowed. Try breaking the request into smaller pieces.";
  } else {
    reply = (response && textOf(response)) || "(no reply)";
    if (stop === "max_tokens") reply += "\n\n(Reply cut off; ask me to continue.)";
  }

  const checked = await trace.span(
    "guard",
    "output screen: lyrics",
    () => checkOutput(reply, allowedLyrics, llmLyricsClassifier(llm, trace)),
    (r) => ({ redactions: r.redactions, checked_runs: r.checked_runs }),
  );
  return finish(checked.text, stop, screen, { redactions: checked.redactions, checked_runs: checked.checked_runs });
}
