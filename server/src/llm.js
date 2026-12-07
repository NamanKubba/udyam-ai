// LLM client (official Anthropic SDK). Optional: without ANTHROPIC_API_KEY the app runs on offline heuristics.
//
// Anti-hallucination design:
//  - Every call uses structured outputs: the response must match a Zod schema (enums for closed sets),
//    so there is no free-form JSON to mis-parse.
//  - Callers validate every returned value against the user's own words and our data (see advisor.js);
//    anything that fails is dropped and the deterministic path is used instead.
//  - Refusals, truncation, timeouts and schema failures all throw -> callers fall back to heuristics/templates.
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

const MODEL = () => process.env.LLM_MODEL || 'claude-haiku-5-5';
export const llmEnabled = () => Boolean(process.env.ANTHROPIC_API_KEY);

let client;
const getClient = () => (client ??= new Anthropic({ timeout: 20_000, maxRetries: 1 }));

// Lightweight counters so you can see how often guardrails fire (exposed on /api/health).
export const llmStats = { calls: 0, failures: 0, refusals: 0, droppedFields: 0, rejectedExplanations: 0, inputTokens: 0, outputTokens: 0 };

/**
 * Call the model and get back an object that is guaranteed to match `schema`.
 * effort: 'low' for extraction (fast, cheap), 'medium' for writing.
 */
export async function llmParse({ system, user, schema, effort = 'low', maxTokens = 4000 }) {
  llmStats.calls++;
  try {
    const r = await getClient().messages.parse({
      model: MODEL(),
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: user }],
      output_config: { effort, format: zodOutputFormat(schema) },
    });
    llmStats.inputTokens += r.usage?.input_tokens || 0;
    llmStats.outputTokens += r.usage?.output_tokens || 0;
    if (r.stop_reason === 'refusal') { llmStats.refusals++; throw new Error('model declined'); }
    if (r.stop_reason === 'max_tokens') throw new Error('response truncated');
    if (!r.parsed_output) throw new Error('response did not match schema');
    return r.parsed_output;
  } catch (e) {
    llmStats.failures++;
    if (e instanceof Anthropic.RateLimitError) throw new Error('LLM rate limited');
    if (e instanceof Anthropic.AuthenticationError) throw new Error('LLM key invalid');
    if (e instanceof Anthropic.APIError) throw new Error(`LLM API error ${e.status}`);
    throw e;
  }
}
