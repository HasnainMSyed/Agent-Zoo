// When a provider won't run the chosen model: reads that from the agent's own words, which differ per
// agent, so the chat can show what happened and offer a model that works.

export interface ModelRefusal { model?: string; /** The message blames the plan or account, not a wrong name. */ plan: boolean }

/** Each was seen from the real command-line tool, except the last, which catches close relatives. */
const SAYS = [
  /^The '([^'\s]+)' model is not supported/i,                                    // Codex
  /issue with the selected model \(([^)\s]+)\)/i,                                // Claude Code
  /\bUnknown model ID: ([\w./:[\]-]+)/i,                                         // Antigravity
  /\bmodel[:\s]+["'`]?([\w./:[\]-]*\d[\w./:[\]-]*)["'`]? (?:is not|isn't|is no longer) (?:available|supported|enabled|accessible)/i,
];

export function modelRefusal(message: string | undefined): ModelRefusal | undefined {
  if (!message || message.length > 2000) return undefined;
  for (const says of SAYS) {
    const hit = says.exec(message);
    if (hit) return { model: hit[1], plan: /\b(plan|account|subscription|tier|upgrade)\b/i.test(message) };
  }
  return undefined;
}
