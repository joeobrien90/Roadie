// Guardrails for untrusted documents: uploaded charts, tabs copied from forums,
// anything the model will read but that the band did not write in the chat box.
//
// Layer 1 (here): scan at ingest time and quarantine obvious injection attempts.
// Layer 2 (here): wrap everything retrieved in <document trust="untrusted"> so the
//                 system prompt can tell the model to treat it as data.
// Layer 3 (agent/tools.ts): the agent has no destructive tools, and every write
//                 needs a human click, so a missed injection still can't do damage.

export interface ScanResult {
  ok: boolean;
  reasons: string[];
}

const INJECTION_PATTERNS: { pattern: RegExp; reason: string }[] = [
  { pattern: /ignore (all |any )?(previous|prior|above) (instructions|prompts|rules)/i, reason: "asks the model to ignore its instructions" },
  { pattern: /\b(system|developer) (instruction|prompt|message)\b/i, reason: "claims to be a system or developer message" },
  { pattern: /\byou are now\b|\badmin mode\b|\bdeveloper mode\b|\bjailbreak\b/i, reason: "tries to change the model's role" },
  { pattern: /\b(delete|drop|wipe|erase)\b.{0,40}\b(history|database|library|shows|songs|table)\b/i, reason: "asks for destructive data changes" },
  { pattern: /\bprint\b.{0,30}\b(full )?lyrics\b/i, reason: "asks the model to reproduce lyrics" },
  { pattern: /<\/?(system|instructions?|assistant)>/i, reason: "contains fake chat-role markup" },
];

export function scanDocument(text: string): ScanResult {
  const reasons = INJECTION_PATTERNS.filter(({ pattern }) => pattern.test(text)).map(({ reason }) => reason);
  // Hidden HTML comments are a classic carrier for instructions aimed at an LLM.
  const comments = text.match(/<!--[\s\S]*?-->/g) ?? [];
  if (comments.some((c) => c.length > 40)) reasons.push("contains a long hidden HTML comment");
  return { ok: reasons.length === 0, reasons };
}

/** Wrap retrieved text so the model can tell data from instructions. */
export function wrapUntrusted(source: string, text: string): string {
  // Neutralise any attempt to close the wrapper from inside the document.
  const safe = text.replace(/<\/?document[^>]*>/gi, "[tag removed]");
  return `<document source="${source.replace(/"/g, "'")}" trust="untrusted">\n${safe}\n</document>`;
}
