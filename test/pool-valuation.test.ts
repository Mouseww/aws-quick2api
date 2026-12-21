import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computePoolValuation } from "../src/services/pool-valuation.js";

const slot = (slotId: string, label: string, limitMinutes?: number, usedMinutes?: number, enabled = true) => ({
  slotId,
  label,
  enabled,
  ...(limitMinutes !== undefined
    ? { quota: { premiumApiPool: { limitMinutes, ...(usedMinutes !== undefined ? { usedMinutes } : {}) } } }
    : {}),
});

const usage = (account: string, model: string, inputTokens: number, cacheReadTokens: number, outputTokens: number) => ({
  account,
  model,
  inputTokens,
  cacheReadTokens,
  outputTokens,
});

describe("pool valuation: model-price based math", () => {
  it("derives the per-minute rate from real token cost / real used minutes", () => {
    const slots = [slot("s1", "a@x.com", 600, 60), slot("s2", "b@x.com", 600, 60)];
    const tokens = [usage("a@x.com", "sonnet", 1_000_000, 0, 0), usage("b@x.com", "sonnet", 1_000_000, 0, 0)];
    const summary = computePoolValuation(slots, tokens);

    assert.equal(summary.rateSource, "metered");
    // 2M sonnet input tokens at $3/M = $6 total, over 120 used minutes = $0.05/min.
    assert.ok(Math.abs(summary.ratePerMinuteUsd - 6 / 120) < 1e-9, `rate=${summary.ratePerMinuteUsd}`);
    // Total allowance 1200 minutes x $0.05 = $60; used = real token cost $6.
    assert.ok(Math.abs(summary.totalUsd - 60) < 1e-6, `total=${summary.totalUsd}`);
    assert.ok(Math.abs(summary.usedUsd - 6) < 1e-6, `used=${summary.usedUsd}`);
    assert.ok(Math.abs(summary.remainingUsd - 54) < 1e-6, `remaining=${summary.remainingUsd}`);
    assert.equal(summary.usedPercent, 10);
  });

  it("falls back to the plan baseline rate when no live usage sample exists", () => {
    const summary = computePoolValuation([slot("s1", "a@x.com", 600, 0)], []);
    assert.equal(summary.rateSource, "fallback");
    assert.equal(summary.ratePerMinuteUsd, 20 / 600);
    assert.ok(Math.abs(summary.totalUsd - 20) < 1e-6, `total=${summary.totalUsd}`);
    assert.equal(summary.usedUsd, 0);
    assert.equal(summary.remainingUsd, summary.totalUsd);
  });

  it("prices used amount by model tier (opus costs more than haiku for the same tokens)", () => {
    const slots = [slot("s1", "opus@x.com", 600, 600), slot("s2", "haiku@x.com", 600, 600)];
    const tokens = [
      usage("opus@x.com", "claude-opus", 100_000, 0, 0),
      usage("haiku@x.com", "claude-haiku", 100_000, 0, 0),
    ];
    const summary = computePoolValuation(slots, tokens);
    const opus = summary.accounts.find((a) => a.label === "opus@x.com")!;
    const haiku = summary.accounts.find((a) => a.label === "haiku@x.com")!;
    assert.ok(opus.tokenCostUsd > haiku.tokenCostUsd, "opus tier must price higher than haiku");
  });

  it("never lets used exceed total and keeps totals non-zero for enabled accounts", () => {
    const slots = [slot("s1", "a@x.com", 600, 600), slot("s2", "b@x.com")];
    const tokens = [usage("a@x.com", "sonnet", 50_000_000, 0, 0), usage("b@x.com", "sonnet", 50_000_000, 0, 0)];
    const summary = computePoolValuation(slots, tokens);
    assert.equal(summary.usedPercent, 100);
    assert.equal(summary.remainingUsd, 0);
    assert.ok(summary.totalUsd > 0);
    assert.ok(summary.usedUsd <= summary.totalUsd + 1e-9);
    assert.equal(summary.accountsEstimated, 1);
    assert.equal(summary.accountsLiveQuota, 1);
  });

  it("skips disabled slots and returns an empty summary when nothing is enabled", () => {
    const summary = computePoolValuation([slot("s1", "a@x.com", 600, 60, false)], []);
    assert.equal(summary.accountsCounted, 0);
    assert.equal(summary.totalUsd, 0);
    assert.equal(summary.usedPercent, 0);
  });
});
