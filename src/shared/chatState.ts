import type { ChatMessage } from "./types";

export const PENDING_REPLY_STALE_MS = 90_000;

export type PendingReplyStatus = "none" | "replying_other_device" | "stalled";

export function normalizeUtcTimestamp(ts: string): string {
  const trimmed = ts.trim();
  if (!trimmed) return ts;

  // Legacy SQLite datetime('now') format: "YYYY-MM-DD HH:MM:SS" or "YYYY-MM-DD HH:MM:SS.SSS"
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(trimmed)) {
    return `${trimmed.replace(" ", "T")}Z`;
  }

  // Space-separated timestamp that already has an explicit timezone
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    return trimmed.replace(" ", "T");
  }

  // ISO-8601 with T separator
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
      return trimmed;
    }
    return `${trimmed}Z`;
  }

  return trimmed;
}

export function parseUtcTimestampMs(ts: string): number {
  return Date.parse(normalizeUtcTimestamp(ts));
}

export function getPendingReplyStatus(
  messages: ReadonlyArray<Pick<ChatMessage, "role" | "created_at">>,
  sending: boolean,
  nowMs: number = Date.now(),
  staleMs: number = PENDING_REPLY_STALE_MS,
  hasPendingAction = false
): PendingReplyStatus {
  if (sending || hasPendingAction || messages.length === 0) {
    return "none";
  }

  const last = messages[messages.length - 1];
  if (last.role !== "user") {
    return "none";
  }

  const createdMs = parseUtcTimestampMs(last.created_at);
  if (!Number.isFinite(createdMs) || nowMs - createdMs >= staleMs) {
    return "stalled";
  }

  return "replying_other_device";
}
