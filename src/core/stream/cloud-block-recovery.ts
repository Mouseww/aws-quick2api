/**
 * Pure predicates & env-flag helpers for auto-recovering from a `403 cloud_tool_blocked`
 * `GatewayError` (see `cloud-tool-guard.ts`) instead of leaking it straight to the client.
 *
 * Kept side-effect-free so `turn-failover.ts` can compose these with its own retry/replay
 * machinery (Stage 3b plain-chat retry / Stage 3 hijack retry) without duplicating logic here.
 */
import type { CloudToolBlockedError, CloudToolBlockReasonKind } from "./cloud-tool-guard.js";

/** True for a `GatewayError`-shaped value with `status === 403` and `code === "cloud_tool_blocked"`. */
export function isCloudToolBlockedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { status?: unknown; code?: unknown };
  return e.status === 403 && e.code === "cloud_tool_blocked";
}

/**
 * `reasonKind`s that are fail-closed security boundaries and must NEVER be auto-retried, no matter
 * how `isAutoRecoverableCloudBlock` is reached:
 * - `path_violation`: explicit directory traversal / SSRF / `file://` payloads (real attack shapes).
 * - `cross_session`: foreign-tenant session/outpost ownership mismatch.
 * - `protocol_violation`: duplicate / mismatched / ambiguous (unnamed) cloud tool frames.
 *
 * Every other `reasonKind` -- including `out_of_scope_path` (a benign out-of-scope path/no-path
 * case with no attack indicator) -- is auto-recoverable by default.
 */
const FAIL_CLOSED_REASON_KINDS = new Set<CloudToolBlockReasonKind>([
  "path_violation",
  "cross_session",
  "protocol_violation",
]);

/**
 * True when `reasonKind` is one of the `FAIL_CLOSED_REASON_KINDS` security boundaries above
 * (`path_violation` / `cross_session` / `protocol_violation`) and must therefore never be treated
 * as auto-retryable or client-plain-chat-retryable, regardless of which call site is classifying
 * the block (e.g. `isAutoRecoverableCloudBlock` below, or `cloud-tool-event-handler.ts` deciding
 * `CloudToolBlockedError.retryablePlainChat`). `undefined`/no reasonKind is never fail-closed.
 * Single source of truth for the fail-closed set -- do not duplicate `FAIL_CLOSED_REASON_KINDS`
 * elsewhere; import this helper instead.
 */
export function isFailClosedReasonKind(reasonKind: CloudToolBlockReasonKind | undefined): boolean {
  return Boolean(reasonKind) && FAIL_CLOSED_REASON_KINDS.has(reasonKind as CloudToolBlockReasonKind);
}

/**
 * True when a blocked-cloud-tool error is safe to auto-retry: the error is `cloud_tool_blocked`
 * AND its `reasonKind` is not one of the `FAIL_CLOSED_REASON_KINDS` security boundaries above.
 */
export function isAutoRecoverableCloudBlock(err: unknown): boolean {
  if (!isCloudToolBlockedError(err)) return false;
  const reasonKind = (err as CloudToolBlockedError).reasonKind;
  return !isFailClosedReasonKind(reasonKind);
}

/** Case-insensitive "does this requested model belong to the opus family" check (e.g. `quick-opus55`). */
export function isOpusFamilyModel(model: string | undefined): boolean {
  if (!model) return false;
  return model.toLowerCase().includes("opus");
}

/** Resolves the cheap "FreeHand" compaction model: `CLOUD_BLOCK_FREEHAND_MODEL` (trimmed, non-empty) or `quick-fast`. */
export function resolveFreeHandModel(env: NodeJS.ProcessEnv = process.env): string {
  const trimmed = env.CLOUD_BLOCK_FREEHAND_MODEL?.trim();
  return trimmed ? trimmed : "quick-fast";
}

/** `CLOUD_BLOCK_AUTO_RETRY` opt-out flag for the cloud-tool-blocked auto-retry (default: enabled). */
export function isCloudBlockAutoRetryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.CLOUD_BLOCK_AUTO_RETRY ?? "").trim().toLowerCase() !== "false";
}

/** `CLOUD_BLOCK_FREEHAND` opt-out flag for the Haiku-class transcript-compaction fallback (default: enabled). */
export function isCloudBlockFreeHandEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.CLOUD_BLOCK_FREEHAND ?? "").trim().toLowerCase() !== "false";
}
