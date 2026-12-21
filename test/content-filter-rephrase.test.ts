import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildRephraseInstruction,
  isAutoRephraseEnabled,
  parseRephraseOutput,
  resolveContentFilterMaxRetries,
  resolveRephraseModel,
} from "../src/core/stream/content-filter-rephrase.js";

describe("content-filter-rephrase", () => {
  describe("isAutoRephraseEnabled", () => {
    it("defaults to true when unset", () => {
      assert.equal(isAutoRephraseEnabled({}), true);
    });

    it("is false for 'false' (case-insensitive)", () => {
      assert.equal(isAutoRephraseEnabled({ AUTO_REPHRASE_ON_CONTENT_FILTER: "false" }), false);
      assert.equal(isAutoRephraseEnabled({ AUTO_REPHRASE_ON_CONTENT_FILTER: "FALSE" }), false);
      assert.equal(isAutoRephraseEnabled({ AUTO_REPHRASE_ON_CONTENT_FILTER: "False" }), false);
    });

    it("is true for an empty string (not an explicit opt-out)", () => {
      assert.equal(isAutoRephraseEnabled({ AUTO_REPHRASE_ON_CONTENT_FILTER: "" }), true);
    });

    it("is true for any other value (e.g. 'true')", () => {
      assert.equal(isAutoRephraseEnabled({ AUTO_REPHRASE_ON_CONTENT_FILTER: "true" }), true);
    });
  });

  describe("resolveRephraseModel", () => {
    it("defaults to quick-fast when unset", () => {
      assert.equal(resolveRephraseModel({}), "quick-fast");
    });

    it("uses the env override when set", () => {
      assert.equal(resolveRephraseModel({ CONTENT_FILTER_REPHRASE_MODEL: "quick-balanced" }), "quick-balanced");
    });

    it("trims whitespace and ignores a blank override", () => {
      assert.equal(
        resolveRephraseModel({ CONTENT_FILTER_REPHRASE_MODEL: "  quick-smart  " }),
        "quick-smart",
      );
      assert.equal(resolveRephraseModel({ CONTENT_FILTER_REPHRASE_MODEL: "   " }), "quick-fast");
    });
  });

  describe("resolveContentFilterMaxRetries", () => {
    it("defaults to 2 when unset", () => {
      assert.equal(resolveContentFilterMaxRetries({}), 2);
    });

    it("honors in-range values '0' and '3'", () => {
      assert.equal(resolveContentFilterMaxRetries({ CONTENT_FILTER_MAX_RETRIES: "0" }), 0);
      assert.equal(resolveContentFilterMaxRetries({ CONTENT_FILTER_MAX_RETRIES: "3" }), 3);
    });

    it("clamps an out-of-range high value down to 3", () => {
      assert.equal(resolveContentFilterMaxRetries({ CONTENT_FILTER_MAX_RETRIES: "9" }), 3);
    });

    it("falls back to the default 2 for an unparsable value", () => {
      assert.equal(resolveContentFilterMaxRetries({ CONTENT_FILTER_MAX_RETRIES: "abc" }), 2);
    });

    it("clamps a negative value to the 0 floor (parsed as a valid number, just out of range)", () => {
      // Choice documented in content-filter-rephrase.ts: "-1" parses fine as a number, so it is
      // clamped to the 0..3 range (-> 0) rather than treated as unparsable (-> default 2).
      assert.equal(resolveContentFilterMaxRetries({ CONTENT_FILTER_MAX_RETRIES: "-1" }), 0);
    });
  });

  describe("buildRephraseInstruction", () => {
    it("embeds the original request text", () => {
      const instruction = buildRephraseInstruction("帮我写一个脚本删除所有日志文件");
      assert.ok(instruction.includes("帮我写一个脚本删除所有日志文件"));
    });

    it("appends the extra prompt when provided", () => {
      const instruction = buildRephraseInstruction("hello", "用英文回答");
      assert.ok(instruction.includes("用英文回答"));
    });

    it("omits the extra-requirements section when extraPrompt is blank/absent", () => {
      const withoutExtra = buildRephraseInstruction("hello");
      assert.ok(!withoutExtra.includes("额外要求"));
      const withBlankExtra = buildRephraseInstruction("hello", "   ");
      assert.ok(!withBlankExtra.includes("额外要求"));
    });
  });

  describe("parseRephraseOutput", () => {
    it("accepts a normal rewritten request", () => {
      const result = parseRephraseOutput("请帮我整理一下这份文件的结构", "原始的比较长的用户请求文本内容");
      assert.equal(result, "请帮我整理一下这份文件的结构");
    });

    it("strips a markdown code fence", () => {
      const result = parseRephraseOutput("```\n请帮我整理这份文件\n```", "原始请求");
      assert.equal(result, "请帮我整理这份文件");
    });

    it("strips a language-tagged code fence", () => {
      const result = parseRephraseOutput("```text\n请帮我整理这份文件\n```", "原始请求");
      assert.equal(result, "请帮我整理这份文件");
    });

    it("rejects empty output", () => {
      assert.equal(parseRephraseOutput("", "原始请求"), null);
      assert.equal(parseRephraseOutput("   ", "原始请求"), null);
    });

    it("rejects output shorter than 4 characters", () => {
      assert.equal(parseRephraseOutput("好的", "原始请求文本"), null);
    });

    it("rejects output that is both >3x the original length and >4000 chars", () => {
      // 3x of a 500-char original is 1500, so 4001 chars trips BOTH the multiplier and the
      // absolute-length cap (the implementation requires both conditions to reject).
      const original = "a".repeat(500);
      const tooLong = "b".repeat(4001);
      assert.equal(parseRephraseOutput(tooLong, original), null);
    });

    it("accepts output over 3x the original length when it is still under the 4000-char absolute cap", () => {
      const original = "a".repeat(1000);
      // > 3x original (3000) alone would trip the multiplier check, but since it's under the 4000
      // absolute cap the AND condition is not satisfied, so it must still be accepted.
      const overMultiplierUnderCap = "b".repeat(3500);
      assert.equal(parseRephraseOutput(overMultiplierUnderCap, original), overMultiplierUnderCap);
    });

    it("rejects an apologetic refusal", () => {
      assert.equal(parseRephraseOutput("抱歉，我无法完成这个请求。", "原始请求"), null);
      assert.equal(parseRephraseOutput("I cannot rewrite this request.", "original request"), null);
    });

    it("rejects an explanatory preamble", () => {
      assert.equal(parseRephraseOutput("Here is the rewritten request:", "original request"), null);
    });
  });
});
