/**
 * Pure predicates & env-flag helpers for auto-recovering from a `403 cloud_tool_blocked`
 * `GatewayError` (see `cloud-tool-guard.ts`) instead of leaking it straight to the client.
 *
 * Kept side-effect-free so `turn-failover.ts` can compose these with its own retry/replay
 * machinery (Stage 3b plain-chat retry / Stage 3 hijack retry) without duplicating logic here.
 */
import type { CloudToolBlockedError } from "./cloud-tool-guard.js";

/** True for a `GatewayError`-shaped value with `status === 403` and `code === "cloud_tool_blocked"`. */
export function isCloudToolBlockedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { status?: unknown; code?: unknown };
  return e.status === 403 && e.code === "cloud_tool_blocked";
}

/**
 * True when a blocked-cloud-tool error is safe to auto-retry: the error is `cloud_tool_blocked`
 * AND its `reasonKind` is not one of the fail-closed security boundaries:
 * - `path_violation`: explicit directory traversal / SSRF / `file://` payloads.
 * - `cross_session`: foreign-tenant session/outpost ownership mismatch.
 * - `protocol_violation`: duplicate / mismatched / ambiguous (unnamed) cloud tool frames.
 */
export function isAutoRecoverableCloudBlock(err: unknown): boolean {
  if (!isCloudToolBlockedError(err)) return false;
  const reasonKind = (err as CloudToolBlockedError).reasonKind;
  return (
    reasonKind !== "path_violation" &&
    reasonKind !== "cross_session" &&
    reasonKind !== "protocol_violation"
  );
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
