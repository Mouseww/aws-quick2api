import { estimateUsdCost, type TokenUsageForPricing } from "./model-pricing.js";

/**
 * "号池金额"（号池价值估算）：把 AWS Quick 月度额度（分钟）换算成一个粗略的美元估算值，用于总览
 * 面板的可视化展示，不代表 AWS Quick 的官方账单或计费口径。
 *
 * 口径（v2，额度分钟为中心）：
 * - 总金额 / 已用金额 / 剩余金额都以"额度分钟 × 单价"为准绳，只要有启用账号，总额/剩余就不会是
 *   0——即便容器刚重启、内存里还没有任何实时额度探测结果（额度探测结果只活在内存里，重启即丢）。
 * - 账号尚未同步到实时额度（`quota.premiumApiPool.limitMinutes` 缺失或无效）时，按默认月度额度
 *   `DEFAULT_MONTHLY_LIMIT_MINUTES`（可用 `POOL_DEFAULT_LIMIT_MINUTES` 覆盖）估算面值，已用金额
 *   一律按 0 计——避免把 token 口径换算出的美元成本（往往比按分钟计的套餐面值高一个数量级）硬裁到
 *   一个没有真实额度基准的账号上，把进度条顶成 100%。
 * - token 消耗换算出的美元成本（每账号 `tokenCostUsd` / 汇总 `tokenCostUsdTotal`）只作为参考指标
 *   单独展示，不计入 usedUsd / usedPercent 的计算。
 */

export interface PoolValuationAccount {
  slotId: string;
  label: string;
  totalUsd: number;
  usedUsd: number;
  remainingUsd: number;
  /** 该账号是否已经同步到实时额度（quota.premiumApiPool.limitMinutes 有效）。 */
  hasLiveQuota: boolean;
  /** 按 token 消耗与公开模型定价估算的美元成本，仅供参考，不计入 usedUsd。 */
  tokenCostUsd: number;
  /** 实时已用分钟数；账号没有实时额度数据时省略。 */
  usedMinutes?: number;
  /** 本账号计入面值计算的月度额度分钟数（实时额度，或未同步时的默认额度）。 */
  allowanceMinutes: number;
}

export interface PoolValuationSummary {
  /** 必须包含"估算""非官方账单"字样，中文环境直接展示；英文环境由前端自行拼接独立文案，不直接显示本字段。 */
  note: string;
  ratePerMinuteUsd: number;
  /** 每分钟模型成本的来源：`metered` = 本池真实 token 成本 ÷ 真实已用分钟；`fallback` = 套餐基准单价。 */
  rateSource: "metered" | "fallback";
  /** 账号尚未同步到实时额度时使用的默认月度额度（分钟）。 */
  defaultLimitMinutes: number;
  totalUsd: number;
  usedUsd: number;
  remainingUsd: number;
  /** 0-100，保留 1 位小数；totalUsd 为 0 时给 0。 */
  usedPercent: number;
  /** 计入估算的启用账号数。 */
  accountsCounted: number;
  /** 已同步到实时额度的账号数。 */
  accountsLiveQuota: number;
  /** 使用默认额度估算（尚未同步实时额度）的账号数 = accountsCounted - accountsLiveQuota。 */
  accountsEstimated: number;
  /** 全池 token 参考成本总和，仅供参考，不参与 usedUsd。 */
  tokenCostUsdTotal: number;
  /** 是否正在后台自动同步额度（由调用方传入，见 logs-routes.ts 的 overview 处理）。 */
  syncing: boolean;
  /** 按 usedUsd 降序，最多 60 条。 */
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

// 账号尚未同步到实时额度时使用的默认月度额度估算值（分钟），可用 POOL_DEFAULT_LIMIT_MINUTES 覆盖。
const DEFAULT_MONTHLY_LIMIT_MINUTES = 600;
// 来源：按常见订阅套餐 20 美元约合 600 分钟月度额度粗略换算（20 / 600 ≈ 0.0333 美元/分钟）。
const DEFAULT_RATE_PER_MINUTE_USD = 20 / 600;
const MAX_ACCOUNTS_RETURNED = 60;

function resolveRatePerMinuteUsd(explicit?: number): number {
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit > 0) return explicit;
  const fromEnv = Number(process.env.POOL_VALUE_PER_MINUTE_USD);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
  return DEFAULT_RATE_PER_MINUTE_USD;
}

function resolveDefaultLimitMinutes(explicit?: number): number {
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit > 0 && Number.isInteger(explicit)) {
    return explicit;
  }
  const fromEnv = Number(process.env.POOL_DEFAULT_LIMIT_MINUTES);
  if (Number.isFinite(fromEnv) && fromEnv > 0 && Number.isInteger(fromEnv)) return fromEnv;
  return DEFAULT_MONTHLY_LIMIT_MINUTES;
}

export function computePoolValuation(
  slots: PoolValuationSlot[],
  tokenUsageByAccountModel: PoolValuationTokenUsage[],
  opts?: { ratePerMinuteUsd?: number; defaultLimitMinutes?: number; syncing?: boolean },
): PoolValuationSummary {
  const fallbackRatePerMinuteUsd = resolveRatePerMinuteUsd(opts?.ratePerMinuteUsd);
  const defaultLimitMinutes = resolveDefaultLimitMinutes(opts?.defaultLimitMinutes);
  const syncing = Boolean(opts?.syncing);

  // account 字段在用量账本里实际存的是账号 label（无 label 时回退到 maskedKey），与 keyPool
  // 槽位的 `label` 字段同源（参见 engine/turn-preparation.ts 的 `accountLabel: params.lease.label`
  // 及 core/key-pool/shared.ts 的 `toSlotStatus` 对 `label` 的赋值），因此这里按 label 做关联。
  const tokenCostByAccount = new Map<string, number>();
  for (const usage of tokenUsageByAccountModel) {
    const usdCost = estimateUsdCost(usage as TokenUsageForPricing, usage.model);
    tokenCostByAccount.set(usage.account, (tokenCostByAccount.get(usage.account) || 0) + usdCost);
  }

  interface StagedAccount {
    slot: PoolValuationSlot;
    joinKey: string;
    tokenCostUsd: number;
    hasLiveQuota: boolean;
    hasLiveUsed: boolean;
    liveUsedMinutes: number;
    allowanceMinutes: number;
  }

  const staged: StagedAccount[] = [];
  let accountsCounted = 0;
  let accountsLiveQuota = 0;
  let tokenCostUsdTotal = 0;
  // 先按"模型价格"把真实消耗折算成美元，再用池内实际用量反推每分钟的模型成本
  // （Σtoken 成本 ÷ Σ已用分钟），这样总额与已用金额共用同一把"模型价格尺"。
  let meteredTokenCostUsd = 0;
  let meteredUsedMinutes = 0;

  for (const slot of slots) {
    if (slot.enabled === false) continue;
    accountsCounted += 1;

    const joinKey = slot.label || slot.slotId;
    const tokenCostUsd = tokenCostByAccount.get(joinKey) || 0;
    tokenCostUsdTotal += tokenCostUsd;

    const liveLimit = slot.quota?.premiumApiPool?.limitMinutes;
    const liveUsed = slot.quota?.premiumApiPool?.usedMinutes;
    const hasLiveQuota = typeof liveLimit === "number" && Number.isFinite(liveLimit) && liveLimit > 0;
    const hasLiveUsed = typeof liveUsed === "number" && Number.isFinite(liveUsed) && liveUsed >= 0;
    const liveUsedMinutes = hasLiveUsed ? (liveUsed as number) : 0;
    if (hasLiveQuota) accountsLiveQuota += 1;
    if (hasLiveQuota && hasLiveUsed && liveUsedMinutes > 0 && tokenCostUsd > 0) {
      meteredTokenCostUsd += tokenCostUsd;
      meteredUsedMinutes += liveUsedMinutes;
    }

    staged.push({
      slot,
      joinKey,
      tokenCostUsd,
      hasLiveQuota,
      hasLiveUsed,
      liveUsedMinutes,
      allowanceMinutes: hasLiveQuota ? (liveLimit as number) : defaultLimitMinutes,
    });
  }

  // 每分钟模型成本：优先用池内"真实 token 成本 ÷ 真实已用分钟"推算；没有任何可用的用量样本时
  // 才退回套餐基准单价（$20 ≈ 600 分钟），保证总额永远有值。
  const meteredRatePerMinuteUsd = meteredUsedMinutes > 0 ? meteredTokenCostUsd / meteredUsedMinutes : 0;
  const ratePerMinuteUsd = meteredRatePerMinuteUsd > 0 ? meteredRatePerMinuteUsd : fallbackRatePerMinuteUsd;
  const rateSource: "metered" | "fallback" = meteredRatePerMinuteUsd > 0 ? "metered" : "fallback";

  let totalUsd = 0;
  let usedUsd = 0;
  const accounts: PoolValuationAccount[] = [];

  for (const item of staged) {
    const planUsd = item.allowanceMinutes * ratePerMinuteUsd;
    // 已用金额 = 该账号 token 消耗按公开模型定价折算的美元成本（真实模型价格），
    // 只用总额封顶，避免统计窗口跨月/估算误差把进度条推过 100%。
    const slotUsedUsd = Math.min(planUsd, item.tokenCostUsd);
    const slotRemainingUsd = Math.max(0, planUsd - slotUsedUsd);

    totalUsd += planUsd;
    usedUsd += slotUsedUsd;

    accounts.push({
      slotId: item.slot.slotId,
      label: item.slot.label || item.slot.slotId,
      totalUsd: planUsd,
      usedUsd: slotUsedUsd,
      remainingUsd: slotRemainingUsd,
      hasLiveQuota: item.hasLiveQuota,
      tokenCostUsd: item.tokenCostUsd,
      ...(item.hasLiveQuota && item.hasLiveUsed ? { usedMinutes: item.liveUsedMinutes } : {}),
      allowanceMinutes: item.allowanceMinutes,
    });
  }

  const remainingUsd = Math.max(0, totalUsd - usedUsd);
  const usedPercent = totalUsd > 0 ? Math.min(100, Math.max(0, Math.round((usedUsd / totalUsd) * 1000) / 10)) : 0;
  const accountsEstimated = accountsCounted - accountsLiveQuota;
  accounts.sort((a, b) => b.usedUsd - a.usedUsd);

  const note =
    "号池金额为估算值，非 AWS Quick 官方账单，全部按模型的公开定价换算：" +
    `已用金额 = 各账号 token 消耗（输入 / 缓存读 / 输出）按对应模型单价（opus / sonnet / haiku 档）折算的美元成本；` +
    `总金额 = 账号月度额度（分钟）× 池内每分钟模型成本（约 $${ratePerMinuteUsd.toFixed(4)}/分钟，` +
    (rateSource === "metered"
      ? "由本池真实 token 成本 ÷ 真实已用分钟推算）"
      : "额度数据不足时按 $20 ≈ 600 分钟套餐基准折算）") +
    `；尚未同步到实时额度的账号（${accountsEstimated} 个）按默认 ${defaultLimitMinutes} 分钟估算额度。`;

  return {
    note,
    ratePerMinuteUsd,
    rateSource,
    defaultLimitMinutes,
    totalUsd,
    usedUsd,
    remainingUsd,
    usedPercent,
    accountsCounted,
    accountsLiveQuota,
    accountsEstimated,
    tokenCostUsdTotal,
    syncing,
    accounts: accounts.slice(0, MAX_ACCOUNTS_RETURNED),
  };
}
