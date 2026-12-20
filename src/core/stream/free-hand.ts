/**
 * "FreeHand" transcript compaction for the cloud-tool-blocked FreeHand fallback (Stage 3c in
 * `turn-failover.ts`): asks a cheap Haiku-class model to strip/condense the conversation transcript
 * so a retry carries less context and the platform-injected system prompt is followed more reliably.
 *
 * Every export here is a pure function: no network calls, no mutation of its inputs. The caller
 * (`turn-failover.ts`) owns invoking the model and feeding its raw text output through
 * `parseFreeHandOutput`, falling back to `deterministicCompactTranscript` when that model output is
 * unusable or unavailable.
 */

export interface FreeHandResult {
  transcript: string;
  compacted: boolean;
  savedChars: number;
  usedModel?: string;
}

const REFUSAL_PREFIXES = [
  "抱歉",
  "对不起",
  "很抱歉",
  "无法",
  "i cannot",
  "i can't",
  "i am unable",
  "i'm unable",
  "i'm sorry",
  "sorry",
  "as an ai",
];

const MIN_USABLE_LENGTH = 200;
const DEFAULT_MAX_CHARS = 60_000;

/** Builds the Chinese compaction instruction sent to the FreeHand model, with the transcript embedded. */
export function buildFreeHandInstruction(transcript: string): string {
  return [
    "以下是一段完整的对话记录（按 User/Assistant/Tool 分段）。请只做「上下文压缩」，不要修改代码、不要改变任何事实。",
    "",
    "必须保留：",
    "- 所有用户原始要求",
    "- 已经确认的决定",
    "- 文件路径与关键代码标识符（函数名、变量名、类型名等）",
    "- 错误信息与失败尝试的结论",
    "",
    "可以删除：",
    "- 已经完全过期或被后续消息取代的中间输出",
    "- 重复的工具结果转述",
    "- 寒暄与过程性废话",
    "",
    "输出要求：只返回压缩后的对话正文（纯文本，保留 User/Assistant/Tool 分段标记），不要解释，不要使用 markdown 代码围栏。",
    "结尾必须原样保留最后一条用户消息，一字不改。",
    "",
    "=== 对话记录开始 ===",
    transcript,
    "=== 对话记录结束 ===",
  ].join("\n");
}

/**
 * Parses the FreeHand model's raw text output. Returns `null` (caller must fall back to the
 * deterministic compactor) when the output is empty, fenced-only, too short to be a real
 * transcript, or looks like a refusal/explanation rather than compacted content.
 */
export function parseFreeHandOutput(raw: string): string | null {
  if (typeof raw !== "string") return null;
  let text = raw.trim();
  if (!text) return null;

  const fenceMatch = /^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n?```$/.exec(text);
  if (fenceMatch) {
    text = fenceMatch[1]?.trim() ?? "";
  }
  if (!text || text.length < MIN_USABLE_LENGTH) return null;

  const lower = text.toLowerCase();
  if (REFUSAL_PREFIXES.some((prefix) => lower.startsWith(prefix.toLowerCase()))) {
    return null;
  }
  return text;
}

/** Collapses a run of >3 identical consecutive lines down to 3 copies + an elision marker line. */
function collapseRepeatedLines(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let j = i + 1;
    while (j < lines.length && lines[j] === line) j += 1;
    const runLength = j - i;
    if (runLength > 3) {
      out.push(line, line, line, `[… 上一行重复 ${runLength - 3} 次，已省略 …]`);
    } else {
      for (let k = 0; k < runLength; k += 1) out.push(line);
    }
    i = j;
  }
  return out.join("\n");
}

/**
 * Deterministic, dependency-free fallback compaction used when the FreeHand model is unavailable
 * or its output is unusable. Collapses long runs of identical consecutive lines, then — only if the
 * result still exceeds `maxChars` — keeps the first 20% and last 60% of the text with an elision
 * marker in between. Pure function: never mutates `transcript`.
 */
export function deterministicCompactTranscript(
  transcript: string,
  opts?: { maxChars?: number },
): { transcript: string; changed: boolean; savedChars: number } {
  const maxChars = opts?.maxChars ?? DEFAULT_MAX_CHARS;
  const original = transcript ?? "";

  let working = collapseRepeatedLines(original);

  if (working.length > maxChars) {
    const headLen = Math.floor(maxChars * 0.2);
    const tailLen = Math.floor(maxChars * 0.6);
    const head = working.slice(0, headLen);
    const tail = tailLen > 0 ? working.slice(working.length - tailLen) : "";
    const omittedChars = Math.max(0, working.length - head.length - tail.length);
    const marker = `\n\n[… 上下文压缩：省略中段 ${omittedChars} 字符 …]\n\n`;
    working = `${head}${marker}${tail}`;
  }

  const changed = working !== original;
  const savedChars = Math.max(0, original.length - working.length);
  return { transcript: working, changed, savedChars };
}
