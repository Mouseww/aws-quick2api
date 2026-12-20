/**
 * Public-pricing-magnitude USD/1M-token cost table used ONLY for the "号池金额"（号池价值估算）
 * feature's rough visualization. These are NOT AWS Quick's internal/official billing rates — AWS
 * Quick bills by quota minutes, not by token. This module exists purely to translate observed
 * token usage into an illustrative USD figure so the dashboard can show a progress bar; do not
 * treat `estimateUsdCost` as an authoritative cost or invoice number.
 *
 * Pricing is bucketed by Claude model "family" (opus / sonnet / haiku), matched by a
 * case-insensitive substring check against the model name (ledger `routedModel` already has the
 * `us.anthropic.` prefix stripped before it reaches us).
 */

export interface TokenUsageForPricing {
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
}

interface ModelPriceRate {
  /** USD per 1,000,000 input tokens. */
  input: number;
  /** USD per 1,000,000 cache-read tokens. */
  cacheRead: number;
  /** USD per 1,000,000 output tokens. */
  output: number;
}

// Public market Claude pricing order-of-magnitude (USD / 1M tokens), roughly aligned with
// Anthropic's published Opus/Sonnet/Haiku tiers. Not meant to track AWS Quick's exact billing.
const FAMILY_RATES: Record<"opus" | "sonnet" | "haiku", ModelPriceRate> = {
  opus: { input: 15, cacheRead: 1.5, output: 75 },
  sonnet: { input: 3, cacheRead: 0.3, output: 15 },
  haiku: { input: 0.8, cacheRead: 0.08, output: 4 },
};

// Fallback for unrecognized/unknown model names: estimate at the Sonnet tier, a reasonable
// mid-range guess among the three families above.
const DEFAULT_RATE: ModelPriceRate = FAMILY_RATES.sonnet;

function resolveRateForModel(modelName: string | undefined): ModelPriceRate {
  const name = (modelName || "").toLowerCase();
  if (name.includes("opus")) return FAMILY_RATES.opus;
  if (name.includes("sonnet")) return FAMILY_RATES.sonnet;
  if (name.includes("haiku")) return FAMILY_RATES.haiku;
  return DEFAULT_RATE;
}

export function estimateUsdCost(usage: TokenUsageForPricing, modelName: string | undefined): number {
  const rate = resolveRateForModel(modelName);
  const input = Math.max(0, Number(usage.inputTokens) || 0);
  const cacheRead = Math.max(0, Number(usage.cacheReadTokens) || 0);
  const output = Math.max(0, Number(usage.outputTokens) || 0);
  return (input * rate.input + cacheRead * rate.cacheRead + output * rate.output) / 1_000_000;
}
