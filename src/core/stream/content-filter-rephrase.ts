/**
 * Pure functions & env-flag helpers for the "rephrase-then-retry" recovery path on AWS Quick's
 * generic probabilistic `BUILT_IN` automated content-filter check
 * (`[upstream: BUILT_IN | That content did not pass our automated check. Try asking again - a
 * small rephrase usually helps.]`, see `isRetryableBuiltInContentFilterError` in
 * `failover-policy.ts`).
 *
 * Today `turn-failover.ts` retries a retryable `BUILT_IN` hit verbatim (same wording, same slot or
 * a different account) — which just re-rolls the same probabilistic check. This module lets the
 * gateway ask a cheap model to rephrase the user's last message (same intent, more neutral/terse
 * wording, every technical constraint preserved) ONCE before that retry, so the retry actually has
 * a different shot at passing instead of repeating the exact input that got flagged.
 *
 * Kept side-effect-free (no network calls, no mutation of inputs) so `turn-failover.ts` can compose
 * these with its own retry/replay machinery, mirroring the style of `cloud-block-recovery.ts` and
 * `free-hand.ts` in this directory.
 */

const MIN_USABLE_LENGTH = 4;
const MAX_ABSOLUTE_LENGTH = 4_000;
const MAX_LENGTH_MULTIPLIER = 3;

const DEFAULT_MAX_RETRIES = 2;
const MIN_MAX_RETRIES = 0;
const MAX_MAX_RETRIES = 3;

const REFUSAL_OR_PREAMBLE_PREFIXES = [
  "抱歉",
  "对不起",
  "很抱歉",
  "无法",
  "不能",
  "sorry",
  "i cannot",
  "i can't",
  "i am unable",
  "i'm unable",
  "i'm sorry",
  "as an ai",
  "here is",
  "here's",
  "here are",
];

/** `AUTO_REPHRASE_ON_CONTENT_FILTER` opt-out flag for the rephrase-then-retry recovery (default: enabled). */
export function isAutoRephraseEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.AUTO_REPHRASE_ON_CONTENT_FILTER ?? "").trim().toLowerCase() !== "false";
}

/** Resolves the cheap rephrase model: `CONTENT_FILTER_REPHRASE_MODEL` (trimmed, non-empty) or `quick-fast`. */
export function resolveRephraseModel(env: NodeJS.ProcessEnv = process.env): string {
  const trimmed = env.CONTENT_FILTER_REPHRASE_MODEL?.trim();
  return trimmed ? trimmed : "quick-fast";
}

/**
 * Resolves the global hard cap on BUILT_IN content-filter recovery attempts (`CONTENT_FILTER_MAX_RETRIES`),
 * clamped to `0..3`. Defaults to `2` when unset, blank, or not a finite number.
 *
 * Note on out-of-range negative input (e.g. `"-1"`): clamped to the `0` floor rather than falling
 * back to the default, since it parsed as a valid (if out-of-range) number — only a value that
 * fails to parse at all (e.g. `"abc"`) falls back to the default.
 */
export function resolveContentFilterMaxRetries(env: NodeJS.ProcessEnv = process.env): number {
  const trimmed = env.CONTENT_FILTER_MAX_RETRIES?.trim();
  if (!trimmed) return DEFAULT_MAX_RETRIES;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return DEFAULT_MAX_RETRIES;
  return Math.min(MAX_MAX_RETRIES, Math.max(MIN_MAX_RETRIES, Math.trunc(parsed)));
}

/**
 * Builds the Chinese rephrase instruction sent to the rephrase model, with the original user
 * request embedded. Asks for a same-intent, more neutral/terse rewrite that preserves every
 * technical constraint (language, format, length, code, paths, verbatim error text) and returns
 * only the rewritten request itself.
 */
export function buildRephraseInstruction(userText: string, extraPrompt?: string): string {
  const extra = extraPrompt?.trim();
  return [
    "请把下面这个用户请求改写成同样意图、但更中性、更简短、尽量少逐字复述敏感字面的版本。",
    "",
    "必须保留：",
    "- 和原文完全相同的意图与目标",
    "- 所有技术约束：语言、输出格式、长度要求、代码片段、文件路径、原样的报错信息",
    "",
    "不要：",
    "- 不要解释你做了什么改动",
    "- 不要添加免责声明或安全提示",
    "- 不要使用 markdown 代码围栏",
    ...(extra ? ["", "额外要求：", extra] : []),
    "",
    "输出要求：只返回改写后的请求本身，不要任何其他文字。",
    "",
    "=== 原始用户请求开始 ===",
    userText,
    "=== 原始用户请求结束 ===",
  ].join("\n");
}

/**
 * Parses the rephrase model's raw text output. Returns `null` (caller must fall back to retrying
 * with the original, unrephrased text) when the output is empty, fenced-only, too short (<4 chars),
 * too long (more than 3x the original request AND more than 4000 chars), or looks like a refusal
 * or an explanatory preamble rather than a direct rewrite.
 */
export function parseRephraseOutput(raw: string, originalUserText: string): string | null {
  if (typeof raw !== "string") return null;
  let text = raw.trim();
  if (!text) return null;

  const fenceMatch = /^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n?```$/.exec(text);
  if (fenceMatch) {
    text = fenceMatch[1]?.trim() ?? "";
  }
  if (!text || text.length < MIN_USABLE_LENGTH) return null;

  const originalLength = (originalUserText || "").length;
  if (text.length > originalLength * MAX_LENGTH_MULTIPLIER && text.length > MAX_ABSOLUTE_LENGTH) {
    return null;
  }

  const lower = text.toLowerCase();
  if (REFUSAL_OR_PREAMBLE_PREFIXES.some((prefix) => lower.startsWith(prefix.toLowerCase()))) {
    return null;
  }

  return text;
}
