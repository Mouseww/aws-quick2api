import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isAutoRecoverableCloudBlock,
  isCloudBlockAutoRetryEnabled,
  isCloudBlockFreeHandEnabled,
  isCloudToolBlockedError,
  isOpusFamilyModel,
  resolveFreeHandModel,
} from "../src/core/stream/cloud-block-recovery.js";
import { createCloudToolBlockedError } from "../src/core/stream/cloud-tool-guard.js";
import {
  deterministicCompactTranscript,
  parseFreeHandOutput,
} from "../src/core/stream/free-hand.js";
import { GatewayError } from "../src/core/types.js";

describe("cloud-block-recovery pure predicates", () => {
  it("isCloudToolBlockedError only matches 403 cloud_tool_blocked", () => {
    assert.equal(
      isCloudToolBlockedError(createCloudToolBlockedError({ reason: "x", reasonKind: "sandbox_tool" })),
      true,
    );
    assert.equal(isCloudToolBlockedError(new GatewayError("nope", 403, "model_disabled")), false);
    assert.equal(isCloudToolBlockedError(new GatewayError("nope", 500, "cloud_tool_blocked")), false);
    assert.equal(isCloudToolBlockedError(null), false);
    assert.equal(isCloudToolBlockedError(undefined), false);
    assert.equal(isCloudToolBlockedError("cloud_tool_blocked"), false);
  });

  it("isAutoRecoverableCloudBlock: sandbox_tool / unverified_result / intermediate_chunk / no reasonKind -> true", () => {
    for (const reasonKind of ["sandbox_tool", "unverified_result", "intermediate_chunk"] as const) {
      const err = createCloudToolBlockedError({ reason: "x", reasonKind });
      assert.equal(isAutoRecoverableCloudBlock(err), true, `reasonKind=${reasonKind}`);
    }
    // No reasonKind at all (e.g. a plain GatewayError carrying the right status/code).
    const noReasonKindErr = new GatewayError("blocked", 403, "cloud_tool_blocked");
    assert.equal(isAutoRecoverableCloudBlock(noReasonKindErr), true);
  });

  it("isAutoRecoverableCloudBlock: path_violation -> false (security fail-closed)", () => {
    const err = createCloudToolBlockedError({ reason: "traversal", reasonKind: "path_violation" });
    assert.equal(isAutoRecoverableCloudBlock(err), false);
  });

  it("isAutoRecoverableCloudBlock: non cloud_tool_blocked 403s -> false", () => {
    assert.equal(isAutoRecoverableCloudBlock(new GatewayError("disabled", 403, "model_disabled")), false);
    assert.equal(isAutoRecoverableCloudBlock(new GatewayError("rate limited", 429, "rate_limit_error")), false);
    assert.equal(isAutoRecoverableCloudBlock(new Error("plain error")), false);
    assert.equal(isAutoRecoverableCloudBlock(undefined), false);
  });

  it("isOpusFamilyModel is case-insensitive and substring-based", () => {
    assert.equal(isOpusFamilyModel("quick-opus55"), true);
    assert.equal(isOpusFamilyModel("us.anthropic.claude-opus-5-5"), true);
    assert.equal(isOpusFamilyModel("QUICK-OPUS55"), true);
    assert.equal(isOpusFamilyModel("quick-balanced"), false);
    assert.equal(isOpusFamilyModel("quick-fast"), false);
    assert.equal(isOpusFamilyModel("sonnet"), false);
    assert.equal(isOpusFamilyModel(undefined), false);
    assert.equal(isOpusFamilyModel(""), false);
  });

  it("resolveFreeHandModel: defaults to quick-fast, honors env override, ignores blank env", () => {
    assert.equal(resolveFreeHandModel({}), "quick-fast");
    assert.equal(resolveFreeHandModel({ CLOUD_BLOCK_FREEHAND_MODEL: "quick-balanced" }), "quick-balanced");
    assert.equal(
      resolveFreeHandModel({ CLOUD_BLOCK_FREEHAND_MODEL: "  quick-smart  " }),
      "quick-smart",
    );
    assert.equal(resolveFreeHandModel({ CLOUD_BLOCK_FREEHAND_MODEL: "   " }), "quick-fast");
    assert.equal(resolveFreeHandModel({ CLOUD_BLOCK_FREEHAND_MODEL: "" }), "quick-fast");
  });

  it("isCloudBlockAutoRetryEnabled / isCloudBlockFreeHandEnabled default on, opt out via 'false'", () => {
    assert.equal(isCloudBlockAutoRetryEnabled({}), true);
    assert.equal(isCloudBlockAutoRetryEnabled({ CLOUD_BLOCK_AUTO_RETRY: "false" }), false);
    assert.equal(isCloudBlockAutoRetryEnabled({ CLOUD_BLOCK_AUTO_RETRY: "FALSE" }), false);
    assert.equal(isCloudBlockAutoRetryEnabled({ CLOUD_BLOCK_AUTO_RETRY: "true" }), true);
    assert.equal(isCloudBlockAutoRetryEnabled({ CLOUD_BLOCK_AUTO_RETRY: "" }), true);

    assert.equal(isCloudBlockFreeHandEnabled({}), true);
    assert.equal(isCloudBlockFreeHandEnabled({ CLOUD_BLOCK_FREEHAND: "false" }), false);
    assert.equal(isCloudBlockFreeHandEnabled({ CLOUD_BLOCK_FREEHAND: "true" }), true);
  });

  it("isAutoRecoverableCloudBlock treats cross-session / protocol violations as fail-closed", () => {
    assert.equal(
      isAutoRecoverableCloudBlock({ status: 403, code: "cloud_tool_blocked", reasonKind: "cross_session" }),
      false,
    );
    assert.equal(
      isAutoRecoverableCloudBlock({ status: 403, code: "cloud_tool_blocked", reasonKind: "protocol_violation" }),
      false,
    );
    assert.equal(
      isAutoRecoverableCloudBlock({ status: 403, code: "cloud_tool_blocked", reasonKind: "path_violation" }),
      false,
    );
    assert.equal(
      isAutoRecoverableCloudBlock({ status: 403, code: "cloud_tool_blocked", reasonKind: "unverified_result" }),
      true,
    );
    assert.equal(isAutoRecoverableCloudBlock({ status: 403, code: "cloud_tool_blocked" }), true);
  });
});

describe("free-hand FreeHand output parsing", () => {
  it("parseFreeHandOutput accepts normal long text", () => {
    const text = "User: hello\nAssistant: hi there\n".repeat(10);
    assert.equal(parseFreeHandOutput(text), text.trim());
  });

  it("parseFreeHandOutput strips a markdown code fence", () => {
    const inner = "User: hello\nAssistant: hi there\n".repeat(10).trim();
    const fenced = "```\n" + inner + "\n```";
    assert.equal(parseFreeHandOutput(fenced), inner);
  });

  it("parseFreeHandOutput returns null for text that is too short", () => {
    assert.equal(parseFreeHandOutput("too short"), null);
    assert.equal(parseFreeHandOutput(""), null);
    assert.equal(parseFreeHandOutput("   "), null);
  });

  it("parseFreeHandOutput returns null for a refusal/explanation instead of compacted content", () => {
    const refusalBase =
      "抱歉，我无法在不了解更多上下文的情况下安全地压缩这段对话记录。";
    const refusal = refusalBase.repeat(8);
    assert.ok(refusal.length >= 200, `fixture too short: ${refusal.length}`);
    assert.equal(parseFreeHandOutput(refusal), null);
    const enRefusalBase =
      "I cannot safely compact this transcript without risking the loss of information still needed later. ";
    const enRefusal = enRefusalBase.repeat(4);
    assert.ok(enRefusal.length >= 200, `fixture too short: ${enRefusal.length}`);
    assert.equal(parseFreeHandOutput(enRefusal), null);
  });
});

describe("free-hand deterministic fallback compaction", () => {
  it("leaves short, non-repetitive text unchanged", () => {
    const text = "User: hi\nAssistant: hello\nUser: how are you?\nAssistant: good, thanks!";
    const result = deterministicCompactTranscript(text);
    assert.equal(result.transcript, text);
    assert.equal(result.changed, false);
    assert.equal(result.savedChars, 0);
  });

  it("compacts over-long text with an elision marker and shrinks the length", () => {
    const line = "This is a line of filler conversation content used to pad the transcript. ";
    const text = Array.from({ length: 2000 }, (_, i) => `${line}#${i}`).join("\n");
    const result = deterministicCompactTranscript(text, { maxChars: 10_000 });
    assert.equal(result.changed, true);
    assert.ok(result.transcript.length < text.length);
    assert.ok(result.savedChars > 0);
    assert.ok(result.transcript.includes("上下文压缩：省略中段"));
    // Last message must still be recoverable near the tail (we keep the last 60%).
    assert.ok(result.transcript.includes("#1999"));
  });

  it("collapses long runs of identical consecutive lines", () => {
    const repeated = Array.from({ length: 50 }, () => "SAME LINE").join("\n");
    const text = `User: start\n${repeated}\nAssistant: end`;
    const result = deterministicCompactTranscript(text);
    assert.equal(result.changed, true);
    assert.ok(result.transcript.length < text.length);
    const occurrences = result.transcript.split("SAME LINE").length - 1;
    assert.equal(occurrences, 3);
    assert.ok(result.transcript.includes("重复 47 次"));
  });
});
