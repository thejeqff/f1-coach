export type DiffLineType = "same" | "add" | "remove";

export interface DiffLine {
  type: DiffLineType;
  text: string;
}

export interface DiffHunkItem {
  kind: "line" | "separator";
  type?: DiffLineType;
  text?: string;
  skippedCount?: number;
}

const MAX_DP_CELLS = 250_000;

function splitLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized) return [];
  return normalized.split("\n");
}

/**
 * Computes a line-by-line diff between two strings using LCS.
 * Falls back cleanly to a prefix/suffix trim + block replace when input exceeds MAX_DP_CELLS.
 */
export function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);

  let start = 0;
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  ) {
    start++;
  }

  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (
    oldEnd > start &&
    newEnd > start &&
    oldLines[oldEnd - 1] === newLines[newEnd - 1]
  ) {
    oldEnd--;
    newEnd--;
  }

  const prefix: DiffLine[] = oldLines.slice(0, start).map((text) => ({ type: "same", text }));
  const suffix: DiffLine[] = oldLines.slice(oldEnd).map((text) => ({ type: "same", text }));

  const a = oldLines.slice(start, oldEnd);
  const b = newLines.slice(start, newEnd);
  const m = a.length;
  const n = b.length;

  if (m === 0 && n === 0) {
    return prefix.concat(suffix);
  }
  if (m === 0) {
    return prefix.concat(
      b.map((text) => ({ type: "add" as const, text })),
      suffix
    );
  }
  if (n === 0) {
    return prefix.concat(
      a.map((text) => ({ type: "remove" as const, text })),
      suffix
    );
  }

  // Fallback for very large documents to keep browser & Worker CPU bounded
  if (m * n > MAX_DP_CELLS) {
    return prefix.concat(
      a.map((text) => ({ type: "remove" as const, text })),
      b.map((text) => ({ type: "add" as const, text })),
      suffix
    );
  }

  // Use Uint32Array for compact DP table (bottom-up LCS lengths)
  const stride = n + 1;
  const dp = new Uint32Array((m + 1) * stride);
  for (let i = m - 1; i >= 0; i--) {
    const rowOffset = i * stride;
    const nextRowOffset = (i + 1) * stride;
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
      } else {
        const down = dp[nextRowOffset + j];
        const right = dp[rowOffset + j + 1];
        dp[rowOffset + j] = down >= right ? down : right;
      }
    }
  }

  const middle: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      middle.push({ type: "same", text: a[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
      middle.push({ type: "remove", text: a[i] });
      i++;
    } else {
      middle.push({ type: "add", text: b[j] });
      j++;
    }
  }
  while (i < m) {
    middle.push({ type: "remove", text: a[i++] });
  }
  while (j < n) {
    middle.push({ type: "add", text: b[j++] });
  }

  return prefix.concat(middle, suffix);
}

/**
 * Collapses long runs of unchanged lines so approval modals stay readable.
 */
export function buildCompactDiffHunks(
  diff: readonly DiffLine[],
  contextLines = 3
): DiffHunkItem[] {
  if (diff.length === 0) return [];
  const changedIndices: number[] = [];
  for (let i = 0; i < diff.length; i++) {
    if (diff[i].type !== "same") changedIndices.push(i);
  }
  if (changedIndices.length === 0) {
    return diff.slice(0, Math.min(diff.length, contextLines * 2)).map((d) => ({
      kind: "line",
      type: d.type,
      text: d.text,
    }));
  }

  const keep = new Uint8Array(diff.length);
  for (const idx of changedIndices) {
    const lo = Math.max(0, idx - contextLines);
    const hi = Math.min(diff.length - 1, idx + contextLines);
    for (let k = lo; k <= hi; k++) keep[k] = 1;
  }

  const items: DiffHunkItem[] = [];
  let i = 0;
  while (i < diff.length) {
    if (keep[i]) {
      items.push({ kind: "line", type: diff[i].type, text: diff[i].text });
      i++;
    } else {
      let count = 0;
      while (i < diff.length && !keep[i]) {
        count++;
        i++;
      }
      items.push({ kind: "separator", skippedCount: count });
    }
  }
  return items;
}
