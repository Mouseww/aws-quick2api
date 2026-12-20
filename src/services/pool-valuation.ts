import { estimateUsdCost, type TokenUsageForPricing } from "./model-pricing.js";

/**
 * "号池金额"（号池价值估算）：把 AWS Quick 月度额度（分钟）与用量账本里的 token 消耗一起换算成一个
 * 粗略的美元估算值，纯粹用于总览面板的可视化，不代表 AWS Quick 的官方账单或计费口径。
 */

export interface PoolValuationAccount {
  slotId: string;
  label: string;
  totalUsd: number;
  usedUsd: number;
  remainingUsd: number;
  hasQuota: boolean;
}

export interface PoolValuationSummary {
  /** 必须包含"估算"字样，说明方法论，用于前端 tooltip。 */
  note: string;
  ratePerMinuteUsd: number;
  totalUsd: number;
  usedUsd: number;
  remainingUsd: number;
  /** 0-100，totalUsd 为 0 时给 0。 */
  usedPercent: number;
  accountsCounted: number;
  accountsWithoutQuota: number;
  accounts: PoolValuationAccount[];
}

export interface PoolValuationSlot {
  slotId: string;
  enabled: boolean;
  label?: string;
  quota?: {
    premiumApiPool?: {
      limitMinutes?: number;
      usedMinutes?: number;
    };
  };
}

export interface PoolValuationTokenUsage {
  account: string;
  model: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
}

// 来源：按常见订阅套餐 20 美元约合 300 分钟月度额度粗略换算（20 / 300 ≈ 0.0667 美元/分钟）。
const DEFAULT_RATE_PER_MINUTE_USD = 20 / 300;
const MAX_ACCOUNTS_RETURNED = 50;

function resolveRatePerMinuteUsd(explicit?: number): number {
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit > 0) return explicit;
  const fromEnv = Number(process.env.POOL_VALUE_PER_MINUTE_USD);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
  return DEFAULT_RATE_PER_MINUTE_USD;
}

export function computePoolValuation(
  slots: PoolValuationSlot[],
  tokenUsageByAccountModel: PoolValuationTokenUsage[],
  opts?: { ratePerMinuteUsd?: number },
): PoolValuationSummary {
  const ratePerMinuteUsd = resolveRatePerMinuteUsd(opts?.ratePerMinuteUsd);

  // account 字段在用量账本里实际存的是账号 label（无 label 时回退到 maskedKey），与 keyPool
  // 槽位的 `label` 字段同源（参见 engine/turn-preparation.ts 的 `accountLabel: params.lease.label`
  // 及 core/key-pool/shared.ts 的 `toSlotStatus` 对 `label` 的赋值），因此这里按 label 做关联。
  const tokenCostByAccount = new Map<string, number>();
  for (const usage of tokenUsageByAccountModel) {
    const usdCost = estimateUsdCost(usage as TokenUsageForPricing, usage.model);
    tokenCostByAccount.set(usage.account, (tokenCostByAccount.get(usage.account) || 0) + usdCost);
  }

  let totalUsd = 0;
  let usedUsd = 0;
  let accountsCounted = 0;
  let accountsWithoutQuota = 0;
  const accounts: PoolValuationAccount[] = [];

  for (const slot of slots) {
    if (slot.enabled === false) continue;
    const joinKey = slot.label || slot.slotId;
    const tokenCost = tokenCostByAccount.get(joinKey) || 0;
    const limitMinutes = slot.quota?.premiumApiPool?.limitMinutes;
    const hasQuota = typeof limitMinutes === "number" && Number.isFinite(limitMinutes) && limitMinutes > 0;
    const slotTotalUsd = hasQuota ? (limitMinutes ?? 0) * ratePerMinuteUsd : 0;
    const slotUsedUsd = hasQuota ? Math.min(tokenCost, slotTotalUsd) : tokenCost;
    const slotRemainingUsd = Math.max(0, slotTotalUsd - slotUsedUsd);

    // 跳过完全没有 quota 数据、也没有 token 用量可归因的账号（没有任何可估算信息）。
    if (!hasQuota && tokenCost <= 0) continue;

    accountsCounted += 1;
    if (hasQuota) {
      totalUsd += slotTotalUsd;
    } else {
      accountsWithoutQuota += 1;
    }
    usedUsd += slotUsedUsd;

    accounts.push({
      slotId: slot.slotId,
      label: slot.label || slot.slotId,
      totalUsd: slotTotalUsd,
      usedUsd: slotUsedUsd,
      remainingUsd: slotRemainingUsd,
      hasQuota,
    });
  }

  const remainingUsd = Math.max(0, totalUsd - usedUsd);
  const usedPercent = totalUsd > 0 ? Math.round((usedUsd / totalUsd) * 1000) / 10 : 0;
  accounts.sort((a, b) => b.usedUsd - a.usedUsd);

  const note =
    "号池金额为估算值，非 AWS Quick 官方账单：总金额 = 账号月度额度（分钟）× 估算单价" +
    `（约 $${ratePerMinuteUsd.toFixed(4)}/分钟）；已用金额 = 按 token 消耗与公开模型定价估算的美元成本，并以总金额为上限裁剪。`;

  return {
    note,
    ratePerMinuteUsd,
    totalUsd,
    usedUsd,
    remainingUsd,
    usedPercent,
    accountsCounted,
    accountsWithoutQuota,
    accounts: accounts.slice(0, MAX_ACCOUNTS_RETURNED),
  };
}
