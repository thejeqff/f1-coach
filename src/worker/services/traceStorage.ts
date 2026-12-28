import type { FullLapTrace60Hz, LapTraceBundle } from "../../shared/types";

export function fullLapTraceKey(sessionId: string, lapNumber: number): string {
  return `traces/${sessionId}/hz60/lap-${lapNumber}.json.gz`;
}

async function decodePossiblyGzippedJson<T>(obj: R2ObjectBody): Promise<T> {
  const buf = await obj.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const isGzip =
    obj.httpMetadata?.contentEncoding === "gzip" ||
    (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b);

  if (isGzip) {
    const decompressedStream = new Blob([bytes])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"));
    const text = await new Response(decompressedStream).text();
    return JSON.parse(text) as T;
  }

  const text = new TextDecoder().decode(bytes);
  return JSON.parse(text) as T;
}

/**
 * Store trace bundles in R2 with gzip compression (~75-85% smaller than raw JSON).
 */
export async function putTraceBundle(
  bucket: R2Bucket,
  key: string,
  traces: LapTraceBundle[]
): Promise<void> {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(traces));
  const compressedStream = new Blob([jsonBytes])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  const compressedBuffer = await new Response(compressedStream).arrayBuffer();

  await bucket.put(key, compressedBuffer, {
    httpMetadata: {
      contentType: "application/json",
      contentEncoding: "gzip",
    },
  });
}

/**
 * Read trace bundles from R2, transparently supporting both gzipped and legacy uncompressed JSON blobs.
 */
export async function getTraceBundle(
  bucket: R2Bucket,
  key: string
): Promise<LapTraceBundle[]> {
  const obj = await bucket.get(key);
  if (!obj) return [];
  return decodePossiblyGzippedJson<LapTraceBundle[]>(obj);
}

/**
 * Store a pre-gzipped un-downsampled 60 Hz per-lap trace directly in R2
 * (zero Worker CPU/RAM decompression cost on upload).
 */
export async function putRawGzippedFullLapTrace(
  bucket: R2Bucket,
  sessionId: string,
  lapNumber: number,
  gzBuffer: ArrayBuffer
): Promise<string> {
  const key = fullLapTraceKey(sessionId, lapNumber);
  await bucket.put(key, gzBuffer, {
    httpMetadata: {
      contentType: "application/json",
      contentEncoding: "gzip",
    },
  });
  return key;
}

/**
 * Read and decompress a single un-downsampled 60 Hz lap trace from R2 on demand.
 */
export async function getFullLapTrace60Hz(
  bucket: R2Bucket,
  sessionId: string,
  lapNumber: number
): Promise<FullLapTrace60Hz | null> {
  const key = fullLapTraceKey(sessionId, lapNumber);
  const obj = await bucket.get(key);
  if (!obj) return null;
  return decodePossiblyGzippedJson<FullLapTrace60Hz>(obj);
}

/**
 * Delete all paginated per-lap 60 Hz objects for a session.
 */
export async function deleteFullLapTraces60Hz(
  bucket: R2Bucket,
  sessionId: string
): Promise<void> {
  if (typeof bucket.list !== "function" || typeof bucket.delete !== "function") {
    return;
  }
  const prefix = `traces/${sessionId}/`;
  const allKeys: string[] = [];
  let cursor: string | undefined;
  while (true) {
    const listed = await bucket.list(cursor ? { prefix, cursor } : { prefix });
    for (const obj of listed.objects) {
      allKeys.push(obj.key);
    }
    if (!listed.truncated || !listed.cursor) break;
    cursor = listed.cursor;
  }
  for (let i = 0; i < allKeys.length; i += 1000) {
    await bucket.delete(allKeys.slice(i, i + 1000));
  }
}

/**
 * Delete the legacy/chart trace bundle and all paginated per-lap 60 Hz objects for a session.
 */
export async function deleteAllSessionTraces(
  bucket: R2Bucket,
  sessionId: string,
  legacyKey?: string
): Promise<void> {
  if (legacyKey && typeof bucket.delete === "function") {
    await bucket.delete(legacyKey);
  }
  await deleteFullLapTraces60Hz(bucket, sessionId);
}
